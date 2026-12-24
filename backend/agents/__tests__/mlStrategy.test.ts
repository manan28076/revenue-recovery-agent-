import { test } from "node:test";
import assert from "node:assert/strict";
import { prisma } from "../../db/prismaClient";
import { decideAction,decideBatch } from "../strategyAgent";
import { executeAction,executeBatch } from "../executionAgent";
import { auditCreateFields } from "../../db/auditSnapshot";
import { MODEL_SHA256, MODEL_VERSION, ProbabilityProvider } from "../../services/mlProbabilityClient";
import { PaymentEvent, ClassificationResult } from "../../types";
const event:PaymentEvent={transaction_id:"sim_a",amount:100000,currency:"INR",status:"failed",failure_code:"card_declined",payment_method:"card",customer_id:"synthetic",attempt_count:1,checkout_stage:"n/a",timestamp:"2026-01-05T12:00:00Z",is_subscription:false};
const cls:ClassificationResult={transaction_id:event.transaction_id,root_cause:"card_decline",diagnosis_confidence:.85,reasoning:"fixture"};
let calls=0;
const scores:ProbabilityProvider=async(_e,_c,actions)=>{
 calls++;
 return {source:"ml_synthetic",model_version:MODEL_VERSION,artifact_sha256:MODEL_SHA256,
  predictions:actions.map(action=>({action,probability:action==="nudge_with_discount"?.55:action==="send_nudge"?.5:.2}))};
};
const reject:ProbabilityProvider=async()=>{throw new Error("offline")};
test("ENV uses action probabilities, fixed discount, respects higher ENV vs higher probability",async()=>{
 const d=await decideAction(event,cls,scores);
 assert.equal(d.action,"send_nudge");assert.equal(d.recovery_probability,.5);
 assert.equal(d.expected_net_value,48500);assert.equal(d.probability_evidence?.candidates.length,3);
 assert.equal(d.probability_evidence?.candidates.find(x=>x.action==="nudge_with_discount")?.expected_recovery_value,46750);
});
test("fraud, low confidence, retries never call model",async()=>{
 const before=calls;
 for(const [e,c] of [[{...event,failure_code:"fraud_suspected"},cls],[{...event,attempt_count:3},cls],[event,{...cls,diagnosis_confidence:.2}]] as [PaymentEvent,ClassificationResult][]){
  assert.equal((await decideAction(e,c,scores)).action,"escalate_human");
 }
 assert.equal(calls,before);
});
test("only eligible mandate actions",async()=>{
 const d=await decideAction({...event,is_subscription:true,failure_code:"mandate_failed"},{...cls,root_cause:"mandate_failure"},scores);
 assert.equal(d.probability_evidence?.candidates.length,4);
});
test("model timeout/down/malformed fails closed rather than using heuristic",async()=>{
 const d=await decideAction(event,cls,reject);assert.equal(d.action,"escalate_human");assert.equal(d.recovery_probability,undefined);
});
test("no positive ENV retains evidence but charges no spend",async()=>{
 const d=await decideAction({...event,amount:1000},cls,scores);
 assert.equal(d.action,"no_action");assert.equal(d.intervention_cost,undefined);assert.equal(d.recovery_probability,undefined);
 assert.equal(d.probability_evidence?.candidates.length,3);
});
test("budget unavailable and cap failures prevent action",async()=>{
 const original=prisma.auditLogEntry.aggregate;
 try{
  (prisma.auditLogEntry as any).aggregate=async()=>{throw new Error("offline")};
  assert.equal((await decideBatch([event],[cls],scores))[0].action,"escalate_human");
  (prisma.auditLogEntry as any).aggregate=async()=>({_sum:{interventionCost:99000}});
  const d=(await decideBatch([event],[cls],scores))[0];
  assert.equal(d.action,"escalate_human");assert.equal(d.intervention_cost,undefined);
 }finally{(prisma.auditLogEntry as any).aggregate=original;}
});
test("simulation audit stores prediction exactly, no link or actual recovery",async()=>{
 const original=prisma.auditLogEntry.findMany;
 try{
  (prisma.auditLogEntry as any).findMany=async()=>[];
  const d=await decideAction(event,cls,scores);const [a]=await executeBatch([event],[cls],[d]);
  assert.equal(a.outcome,"pending");assert.equal(a.recovery_probability,d.recovery_probability);
  assert.equal(a.model_version,MODEL_VERSION);assert.equal(a.amount_recovered,0);assert.equal(a.recovery_link_id,undefined);
  const row=auditCreateFields(a);assert.deepEqual(row.probabilityEvidence,d.probability_evidence);assert.equal(row.executionMode,"simulation");
  const invalid=await executeAction(event,{...d,probability_evidence:undefined});
  assert.equal(invalid.outcome,"escalated");
 }finally{(prisma.auditLogEntry as any).findMany=original;}
});
test("existing audit is reused, not recalculated even after recovery",async()=>{
 const original=prisma.auditLogEntry.findMany;
 const row={...auditCreateFields({
  transaction_id:event.transaction_id,root_cause:cls.root_cause,diagnosis_confidence:.85,recovery_probability:.3,
  classifier_reasoning:"fixture",action_taken:"retry_payment",strategy_reasoning:"original",outcome:"recovered",
  amount_recovered:100000,predicted_recovery_amount:0,timestamp:"2026-01-05T12:00:00Z",probability_source:"ml_synthetic",model_version:MODEL_VERSION,
 }),createdAt:new Date("2026-01-05T12:00:00Z")};
 try{
  (prisma.auditLogEntry as any).findMany=async()=>[row];
  const [a]=await executeBatch([event],[cls],[await decideAction(event,cls,scores)]);
  assert.equal(a.recovery_probability,.3);assert.equal(a.action_taken,"retry_payment");assert.equal(a.amount_recovered,100000);
 }finally{(prisma.auditLogEntry as any).findMany=original;}
});

test("large batch same simulated cap and no cost for deferred candidates",async()=>{
 const original=prisma.auditLogEntry.aggregate;
 try{
  (prisma.auditLogEntry as any).aggregate=async()=>({_sum:{interventionCost:0}});
  const events=Array.from({length:150},(_,i)=>({...event,transaction_id:"budget_"+i}));
  const classes=events.map(e=>({...cls,transaction_id:e.transaction_id}));
  const decisions=await decideBatch(events,classes,scores);
  assert.equal(decisions.length,events.length);
  assert.ok(decisions.reduce((sum,d)=>sum+(d.intervention_cost??0),0)<=100000);
  assert.ok(decisions.some(d=>d.action==="escalate_human"));
 }finally{(prisma.auditLogEntry as any).aggregate=original;}
});
test("duplicate input IDs defer before scoring",async()=>{
 const original=prisma.auditLogEntry.aggregate;
 const before=calls;
 try{
  (prisma.auditLogEntry as any).aggregate=async()=>({_sum:{interventionCost:0}});
  const decisions=await decideBatch([event,event],[cls],scores);
  assert.ok(decisions.every(d=>d.action==="escalate_human"));assert.equal(calls,before);
 }finally{(prisma.auditLogEntry as any).aggregate=original;}
});
test("execution fails closed if audit store cannot be read",async()=>{
 const original=prisma.auditLogEntry.findMany;
 try{
  (prisma.auditLogEntry as any).findMany=async()=>{throw new Error("fixture unavailable")};
  await assert.rejects(executeBatch([event],[cls],[await decideAction(event,cls,scores)]),/fixture unavailable/);
 }finally{(prisma.auditLogEntry as any).findMany=original;}
});
