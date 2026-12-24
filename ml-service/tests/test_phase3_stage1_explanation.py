import asyncio
import copy
import numpy as np
import httpx
import pandas as pd
import pytest
from app.main import app, lifespan
from src.config import FEATURE_COLUMNS
from src.explain_model import explain_frame, feature_groups
from src.select_calibrated_model import load_final_model
from src.split_data import load_partition
from src.preprocess import feature_frame

@pytest.fixture(scope="module")
def frozen():
    return load_final_model()[0]

def request():
    return {"mode":"simulation","currency":"INR","discount_percent":15,
            "actions":["retry_payment","send_nudge","nudge_with_discount"],
            "context":{"amount_paise":100000,"attempt_count":1,"diagnosis_confidence":.85,
                       "hour_of_day_utc":12,"day_of_week_utc":"Monday","status":"failed",
                       "failure_code":"card_declined","root_cause":"card_decline","payment_method":"card",
                       "checkout_stage":"n/a","is_subscription":False}}

def test_grouped_additivity_and_frozen_prediction(frozen):
    frame=feature_frame(load_partition("validation").sample(128,random_state=99))
    p=frozen.predict_proba(frame)[:,1]
    result=explain_frame(frozen,frame)
    assert result["contributions"].shape==(128,len(FEATURE_COLUMNS))
    assert set(feature_groups(frozen.base_model.named_steps["preprocess"]))==set(FEATURE_COLUMNS)
    np.testing.assert_allclose(result["base_raw_margin"]+result["contributions"].sum(axis=1),result["raw_margin"],atol=5e-5,rtol=0)
    np.testing.assert_array_equal(p,result["calibrated_probability"])
    np.testing.assert_array_equal(p,frozen.predict_proba(frame)[:,1])
    assert np.any(result["contributions"]<0) and np.any(result["contributions"]>0)

def test_actual_explanation_api_equality_and_rejections():
    async def go():
        async with lifespan(app):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url="http://test") as c:
                item=request()
                pred=await c.post("/v1/predict",json=item)
                response=await c.post("/v1/explain",json=item)
                assert response.status_code==200,response.text
                body=response.json()
                assert body["units"]=="uncalibrated_log_odds"
                assert body["artifact_sha256"]==pred.json()["artifact_sha256"]
                assert [r["action"] for r in body["explanations"]]==item["actions"]
                for x,y in zip(body["explanations"],pred.json()["results"][0]["predictions"]):
                    assert x["calibrated_probability"]==y["probability"]
                    assert len(x["contributions"])==16
                    assert {v["feature"] for v in x["contributions"]}==set(FEATURE_COLUMNS)
                    assert abs(x["base_raw_margin"]+sum(a["value"] for a in x["contributions"])-x["raw_margin"])<5e-5
                for field,value in [("failure_code","fraud_suspected"),("attempt_count",3),("amount_paise","10000"),("customer_id","should-not-echo")]:
                    bad=copy.deepcopy(item);bad["context"][field]=value
                    r=await c.post("/v1/explain",json=bad)
                    assert r.status_code==422 and "should-not-echo" not in r.text
                bad=copy.deepcopy(item);bad["actions"]=["retry_payment"]
                assert (await c.post("/v1/explain",json=bad)).status_code==422
                mandate=copy.deepcopy(item);mandate["context"].update(is_subscription=True,failure_code="mandate_failed",root_cause="mandate_failure")
                mandate["actions"].append("reschedule_mandate")
                assert len((await c.post("/v1/explain",json=mandate)).json()["explanations"])==4
    asyncio.run(go())

def test_busy_guard_leaves_predict_available():
    from app.main import EXPLANATION_LOCK
    async def go():
        async with lifespan(app):
            async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app),base_url="http://test") as c:
                assert EXPLANATION_LOCK.acquire(blocking=False)
                try:
                    assert (await c.post("/v1/explain",json=request())).status_code==429
                    assert (await c.post("/v1/predict",json=request())).status_code==200
                finally: EXPLANATION_LOCK.release()
    asyncio.run(go())
