"""Real ASGI inference on the frozen model; no external services."""
import asyncio
import copy
import numpy as np
import pandas as pd
import pytest
import httpx
from app.main import app, lifespan
from src.config import FEATURE_COLUMNS
from src.model_metrics import positive_probability

def request():
    return {"mode":"simulation","currency":"INR","discount_percent":15,
            "actions":["retry_payment","send_nudge","nudge_with_discount"],
            "context":{"amount_paise":100000,"attempt_count":1,"diagnosis_confidence":.85,
                       "hour_of_day_utc":12,"day_of_week_utc":"Monday","status":"failed",
                       "failure_code":"card_declined","root_cause":"card_decline","payment_method":"card",
                       "checkout_stage":"n/a","is_subscription":False}}

async def call(method,path,body=None):
    async with lifespan(app):
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url="http://test") as client:
            return await client.request(method,path,json=body)

def test_real_model_inference_exact():
    async def go():
        async with lifespan(app):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url="http://test") as c:
                item=request()
                result=await c.post("/v1/predict",json=item)
                assert result.status_code==200,result.text
                b=result.json()
                assert b["model_version"]=="recovery-probability-v1.0.0"
                frame=pd.DataFrame([{**item["context"],"recovery_action":a} for a in item["actions"]],columns=FEATURE_COLUMNS)
                np.testing.assert_array_equal([r["probability"] for r in b["results"][0]["predictions"]],
                                              positive_probability(app.state.model,frame))
                assert (await c.get("/health")).json()["status"]=="ready"
                assert (await c.get("/v1/model")).json()["raw_features"]==list(FEATURE_COLUMNS)
                assert b["data_source"]=="synthetic" and b["mode"]=="simulation"
    asyncio.run(go())

@pytest.mark.parametrize("field,value",[
    ("amount_paise","1000"),("amount_paise",999),("attempt_count",3),
    ("diagnosis_confidence",.49),("failure_code","fraud_suspected"),
    ("root_cause","unrecoverable_fraud"),("is_subscription","false"),
    ("checkout_stage","unknown"),("days_overdue",31),
    ("hour_of_day_utc",24),("frustration_score",True),
    ("transaction_id","example-private-id"),("recovery_success",1),
])
def test_reject_bad_context(field,value):
    item=request();item["context"][field]=value
    r=asyncio.run(call("POST","/v1/predict",item))
    assert r.status_code==422
    assert "example-private-id" not in r.text

@pytest.mark.parametrize("field,value",[
    ("mode","live"),("currency","USD"),("discount_percent",10),
    ("actions",["retry_payment"]),("actions",["retry_payment","retry_payment","send_nudge"]),
    ("actions",["retry_payment","send_nudge","nudge_with_discount","reschedule_mandate"]),
])
def test_reject_actions_or_contract(field,value):
    item=request();item[field]=value
    assert asyncio.run(call("POST","/v1/predict",item)).status_code==422

def test_batch_and_mandate_eligibility():
    first=request();second=copy.deepcopy(first)
    second["context"].update(is_subscription=True,failure_code="mandate_failed",root_cause="mandate_failure")
    second["actions"].append("reschedule_mandate")
    r=asyncio.run(call("POST","/v1/predict-batch",{"items":[first,second]}))
    assert r.status_code==200
    assert [len(x["predictions"]) for x in r.json()["results"]]==[3,4]

def test_unavailable_artifact_fails_closed(monkeypatch):
    def fail():raise ValueError("corrupted")
    monkeypatch.setattr("app.main.load_final_model",fail)
    async def go():
        async with lifespan(app):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url="http://test") as c:
                assert (await c.get("/health")).status_code==503
                assert (await c.post("/v1/predict",json=request())).status_code==503
    asyncio.run(go())
