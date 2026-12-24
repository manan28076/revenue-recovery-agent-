"""Local, simulation-only inference. No external payment or LLM calls."""
from contextlib import asynccontextmanager
from typing import Literal
import logging
from threading import Lock
import pandas as pd
from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from threadpoolctl import threadpool_limits
from src.config import ACTIONS, eligible_actions, FEATURE_COLUMNS
from src.select_calibrated_model import load_final_model
from src.model_metrics import positive_probability
from src.explain_model import explanation_rows, METHOD

logger=logging.getLogger(__name__)
INFERENCE_LOCK=Lock()
EXPLANATION_LOCK=Lock()
Action=Literal["retry_payment","send_nudge","nudge_with_discount","reschedule_mandate"]

class StrictModel(BaseModel):
    model_config=ConfigDict(extra="forbid",strict=True,allow_inf_nan=False)

class Context(StrictModel):
    amount_paise: int=Field(ge=1000,le=20_000_000)
    attempt_count: int=Field(ge=0,le=2)
    days_overdue: int|None=Field(default=None,ge=1,le=30)
    diagnosis_confidence: float=Field(ge=.5,le=1)
    frustration_score: float|None=Field(default=None,ge=0,le=1)
    previous_recovery_attempts: int|None=Field(default=None,ge=0)
    hour_of_day_utc: int=Field(ge=0,le=23)
    status: Literal["failed","abandoned","overdue"]
    failure_code: Literal["card_declined","insufficient_funds","checkout_abandoned","mandate_failed","invoice_overdue","fraud_suspected","network_error"]
    root_cause: Literal["card_decline","insufficient_funds","checkout_drop","mandate_failure","receivable_overdue","unrecoverable_fraud","transient_error"]
    payment_method: Literal["card","upi","netbanking","wallet","emandate"]
    checkout_stage: Literal["otp","payment_selection","review","completed_form","n/a"]
    is_subscription: bool
    customer_payment_history: Literal["high_success","low_success","new_customer"]|None=None
    day_of_week_utc: Literal["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"]

class PredictionRequest(StrictModel):
    context: Context
    actions: list[Action]=Field(min_length=1,max_length=4)
    currency: Literal["INR"]
    discount_percent: Literal[15]
    mode: Literal["simulation"]

class BatchRequest(StrictModel):
    items:list[PredictionRequest]=Field(min_length=1,max_length=64)

@asynccontextmanager
async def lifespan(app):
    app.state.model=None
    app.state.lock=None
    try:
        app.state.model,app.state.lock=load_final_model()
    except Exception:
        logger.exception("Locked model could not load; inference unavailable")
    yield
    app.state.model=None
    app.state.lock=None

app=FastAPI(title="Revenue Recovery — simulation inference",version="1.0.0",lifespan=lifespan)

@app.exception_handler(RequestValidationError)
async def validation_error(_request:Request, exc:RequestValidationError):
    # Do not echo submitted fields/values (identifiers or malformed body).
    return JSONResponse(status_code=422,content={"detail":"Invalid inference contract"})

def ready():
    if app.state.model is None or app.state.lock is None:
        raise HTTPException(status_code=503,detail="Model unavailable")
    return app.state.model,app.state.lock

def metadata(lock):
    return {"model_version":lock["model_version"],"artifact_sha256":lock["artifact_sha256"],
            "family":lock["family"],"calibration_method":lock["calibration_method"],
            "data_source":"synthetic","mode":"simulation","action_contract":ACTIONS}

@app.get("/health")
def health():
    _,lock=ready()
    return {"status":"ready",**metadata(lock)}

@app.get("/v1/model")
def model_info():
    _,lock=ready()
    return {**metadata(lock),"raw_features":list(FEATURE_COLUMNS)}

def predict_items(items):
    model,lock=ready()
    rows=[];blocks=[]
    for item in items:
        context=item.context.model_dump()
        allowed=eligible_actions(context)
        if not allowed or len(set(item.actions))!=len(item.actions) or set(item.actions)!=set(allowed):
            raise HTTPException(status_code=422,detail="Ineligible or incomplete action set")
        blocks.append(list(item.actions))
        rows.extend({**context,"recovery_action":action} for action in item.actions)
    try:
        frame=pd.DataFrame(rows,columns=FEATURE_COLUMNS)
        with INFERENCE_LOCK, threadpool_limits(limits=2):
            scores=positive_probability(model,frame)
    except Exception:
        logger.exception("Inference failed")
        raise HTTPException(status_code=503,detail="Inference unavailable")
    results=[];pos=0
    for block in blocks:
        results.append({"predictions":[{"action":a,"probability":float(scores[pos+i])}
                                        for i,a in enumerate(block)]})
        pos+=len(block)
    return {**metadata(lock),"results":results}

@app.post("/v1/predict")
def predict(item:PredictionRequest):
    return predict_items([item])

@app.post("/v1/predict-batch")
def predict_batch(batch:BatchRequest):
    return predict_items(batch.items)


@app.post("/v1/explain")
def explain(item: PredictionRequest):
    model,lock=ready()
    context=item.context.model_dump()
    allowed=eligible_actions(context)
    if not allowed or len(set(item.actions))!=len(item.actions) or set(item.actions)!=set(allowed):
        raise HTTPException(status_code=422,detail="Ineligible or incomplete action set")
    if not EXPLANATION_LOCK.acquire(blocking=False):
        raise HTTPException(status_code=429,detail="Explanation service busy")
    try:
        frame=pd.DataFrame([{**context,"recovery_action":action} for action in item.actions],columns=FEATURE_COLUMNS)
        with INFERENCE_LOCK:
            rows=explanation_rows(model,frame)
    except Exception:
        logger.exception("TreeSHAP explanation failed")
        raise HTTPException(status_code=503,detail="Explanation unavailable")
    finally:
        EXPLANATION_LOCK.release()
    return {**metadata(lock),"method":METHOD,"units":"uncalibrated_log_odds","explanations":rows}
