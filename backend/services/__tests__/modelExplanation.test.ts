import {test} from "node:test";
import assert from "node:assert/strict";
import {explainStoredDecision,RAW_FEATURES,EXPLANATION_METHOD,ExplanationUnavailable} from "../modelExplanation";
import {ACTION_CONTRACT,MODEL_SHA256,MODEL_VERSION,buildPredictionRequest,eligibleRecoveryActions} from "../mlProbabilityClient";
import type {PaymentEvent,ClassificationResult,ProbabilityEvidence} from "../../types";
const event:PaymentEvent={transaction_id:"test",customer_id:"test",amount:100000,currency:"INR",status:"failed",failure_code:"card_declined",payment_method:"card",attempt_count:1,checkout_stage:"n/a",timestamp:"2026-01-05T12:00:00Z",is_subscription:false};
const classification:ClassificationResult={transaction_id:event.transaction_id,root_cause:"card_decline",diagnosis_confidence:.85,reasoning:"fixture"};
const at=new Date(event.timestamp),actions=eligibleRecoveryActions(event,classification);
const evidence=():ProbabilityEvidence=>({source:"ml_synthetic",model_version:MODEL_VERSION,artifact_sha256:MODEL_SHA256,predicted_at:at.toISOString(),
 inference_request:buildPredictionRequest(event,classification,actions,at),
 candidates:actions.map(action=>({action,probability:.51,expected_recovery_value:51000,intervention_cost:ACTION_CONTRACT[action].cost_paise,expected_net_value:51000-ACTION_CONTRACT[action].cost_paise}))});
const answer=()=>({model_version:MODEL_VERSION,artifact_sha256:MODEL_SHA256,family:"xgboost",calibration_method:"platt",mode:"simulation",data_source:"synthetic",
 method:EXPLANATION_METHOD,units:"uncalibrated_log_odds",explanations:actions.map(action=>({action,base_raw_margin:-.2,raw_margin:0,raw_probability:.5,calibrated_probability:.51,
 contributions:RAW_FEATURES.map((feature,i)=>({feature,value:i===0?.2:0}))}))});
test("explanation uses stored request and returns validated matching per-action contributions",async()=>{
 const e=evidence();
 const out=await explainStoredDecision(e,{fetcher:async(url,opts)=>{
  assert.equal(String(url),"http://127.0.0.1:8001/v1/explain");assert.deepEqual(JSON.parse(String(opts?.body)),e.inference_request);
  return Response.json(answer());
 }});
 assert.equal(out.explanations.length,3);assert.equal(out.predicted_at,e.predicted_at);
});
test("historical record and no score are unavailable without an inference call",async()=>{
 const e=evidence();delete e.inference_request;
 await assert.rejects(explainStoredDecision(e,{fetcher:async()=>{throw Error("must not call");}}),(err:any)=>err instanceof ExplanationUnavailable&&err.status===404);
});
for(const [name,mutate] of [
 ["wrong artifact",(r:any)=>r.artifact_sha256="wrong"],
 ["different prediction",(r:any)=>r.explanations[0].calibrated_probability=.6],
 ["non-additive explanation",(r:any)=>r.explanations[0].contributions[0].value=.6],
 ["duplicate features",(r:any)=>r.explanations[0].contributions[1].feature=r.explanations[0].contributions[0].feature],
 ["missing action",(r:any)=>r.explanations.pop()],
 ["invalid raw probability",(r:any)=>r.explanations[0].raw_probability=.8]
] as const) test("rejects "+name,async()=>{
 const r=answer();mutate(r);
 await assert.rejects(explainStoredDecision(evidence(),{fetcher:async()=>Response.json(r)}),(err:any)=>err.status===503);
});
test("rejects remote destinations and enforces deadline",async()=>{
 await assert.rejects(explainStoredDecision(evidence(),{baseUrl:"https://example.com",fetcher:async()=>{throw Error("must not call");}}));
 await assert.rejects(explainStoredDecision(evidence(),{timeoutMs:20,fetcher:async()=>new Promise<Response>(()=>{})}),/timed out/);
});
