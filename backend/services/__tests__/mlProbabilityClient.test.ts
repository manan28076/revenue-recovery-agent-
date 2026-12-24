import { test } from "node:test";
import assert from "node:assert/strict";
import { createMlProbabilityProvider, buildPredictionRequest, eligibleRecoveryActions, ACTION_CONTRACT, MODEL_SHA256, MODEL_VERSION } from "../mlProbabilityClient";
import { PaymentEvent, ClassificationResult } from "../../types";
const e: PaymentEvent={transaction_id:"synthetic-id",customer_id:"synthetic-cust",amount:100000,currency:"INR",status:"failed",failure_code:"card_declined",payment_method:"card",attempt_count:1,checkout_stage:"n/a",timestamp:"2026-01-05T12:00:00Z",is_subscription:false};
const c: ClassificationResult={transaction_id:e.transaction_id,root_cause:"card_decline",diagnosis_confidence:.85,reasoning:"fixture"};
const at=new Date("2026-01-05T12:00:00Z");
const actions=eligibleRecoveryActions(e,c);
const response=()=>({mode:"simulation",data_source:"synthetic",family:"xgboost",calibration_method:"platt",model_version:MODEL_VERSION,artifact_sha256:MODEL_SHA256,
  action_contract:ACTION_CONTRACT,results:[{predictions:actions.map((action,i)=>({action,probability:.3+i*.1}))}]});
test("request features only, missing values null, decision clock UTC",()=>{
 const req=buildPredictionRequest(e,c,actions,at);
 assert.equal(req.context.hour_of_day_utc,12);assert.equal(req.context.day_of_week_utc,"Monday");
 assert.equal(req.context.previous_recovery_attempts,null);
 assert.ok(!JSON.stringify(req).includes(e.transaction_id));assert.ok(!JSON.stringify(req).includes(e.customer_id));
 assert.equal(Object.keys(req.context).length,15);
});
test("client accepts exact calibrated response",async()=>{
 const fn=createMlProbabilityProvider({fetcher:async()=>new Response(JSON.stringify(response()))});
 const v=await fn(e,c,actions,at);assert.equal(v.source,"ml_synthetic");assert.equal(v.predictions.length,3);assert.deepEqual(v.inference_request,buildPredictionRequest(e,c,actions,at));
});
for(const [name,mutate] of [
 ["wrong version",(x:any)=>x.model_version="other"],
 ["wrong hash",(x:any)=>x.artifact_sha256="wrong"],
 ["partial response",(x:any)=>x.results[0].predictions.pop()],
 ["duplicate action",(x:any)=>x.results[0].predictions[1]=x.results[0].predictions[0]],
 ["out of range",(x:any)=>x.results[0].predictions[0].probability=1.2],
 ["NaN probability",(x:any)=>x.results[0].predictions[0].probability=null],
 ["wrong action economics",(x:any)=>x.action_contract={...ACTION_CONTRACT,retry_payment:{cost_paise:10,discount_percent:0,expiry_hours:1}}],
] as const){
 test("rejects "+name,async()=>{
  const x=response();mutate(x);
  await assert.rejects(createMlProbabilityProvider({fetcher:async()=>new Response(JSON.stringify(x))})(e,c,actions,at));
 });
}
test("non-2xx and connection failures propagate",async()=>{
 await assert.rejects(createMlProbabilityProvider({fetcher:async()=>new Response("",{status:503})})(e,c,actions,at));
 await assert.rejects(createMlProbabilityProvider({fetcher:async()=>{throw new Error("offline")}})(e,c,actions,at));
});
test("deadline returns even if transport ignores abort",async()=>{
 const fn=createMlProbabilityProvider({timeoutMs:20,fetcher:async()=>new Promise<Response>(()=>{})});
 await assert.rejects(fn(e,c,actions,at),/deadline/);
});
test("deadline covers delayed body",async()=>{
 const fn=createMlProbabilityProvider({timeoutMs:20,fetcher:async()=>({ok:true,json:()=>new Promise(()=>{})}) as Response});
 await assert.rejects(fn(e,c,actions,at),/deadline/);
});
