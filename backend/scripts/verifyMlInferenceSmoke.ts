/** Actual local Express + actual FastAPI over HTTP; DB delegates replaced with in-memory fixtures. */
import assert from "node:assert/strict";
import { once } from "node:events";
import { app } from "../server";
import { prisma } from "../db/prismaClient";
import { MODEL_VERSION, MODEL_SHA256, createMlProbabilityProvider, eligibleRecoveryActions } from "../services/mlProbabilityClient";
import { PaymentEvent, ClassificationResult } from "../types";

async function main(){
  process.env.SIMULATION_QUEUE_ENABLED="false";
  process.env.SIMULATION_LEGACY_FIXTURE_MODE="true"; // explicit synchronous historical fixture
  if(!process.env.ML_SERVICE_URL || !process.env.ML_SERVICE_URL.startsWith("http://127.0.0.1:")) throw new Error("Smoke requires loopback ML service");
  process.env.ADMIN_API_SECRET="stage6-local-fixture";
  const events=new Map<string,any>(),audits=new Map<string,any>();
  const db:any=prisma;
  db.paymentEvent.create=async({data}:any)=>{const row={...data,createdAt:new Date()};events.set(row.transactionId,row);return row;};
  db.auditLogEntry.aggregate=async()=>({_sum:{interventionCost:[...audits.values()].reduce((a,b)=>a+(b.interventionCost??0),0)}});
  db.auditLogEntry.findMany=async()=>[];
  db.$transaction=async(fn:any)=>fn(db); // callback fixture only, not real DB atomicity
  db.auditLogEntry.create=async({data}:any)=>{const row={...data,revision:0,createdAt:new Date()};audits.set(row.transactionId,row);return row;};
  db.auditLogEntry.findUnique=async({where}:any)=>{const row=audits.get(where.transactionId);return row?{...row,paymentEvent:events.get(where.transactionId)}:null;};
  db.auditLogEntry.update=async({where,data}:any)=>{
    for(const key of ["recoveryProbability","probabilityEvidence","modelVersion","predictionAt","probabilitySource"])assert.ok(!(key in data),"Outcome mutation overwrote "+key);
    const row={...audits.get(where.transactionId),...data};audits.set(where.transactionId,row);return row;
  };
  db.auditLogEntry.findUniqueOrThrow=async(args:any)=>{const row=await db.auditLogEntry.findUnique(args);if(!row)throw new Error("missing fixture row");return row;};
  db.auditLogEntry.updateMany=async({where,data}:any)=>{
    const row=audits.get(where.transactionId);
    if(!row || row.revision!==where.revision)return {count:0};
    assert.equal(data.revision.increment,1);
    await db.auditLogEntry.update({where,data:{...data,revision:row.revision+1}});
    return {count:1};
  };
  const sample:PaymentEvent={transaction_id:"smoke_fixture",customer_id:"synthetic",currency:"INR",amount:100000,status:"failed",failure_code:"card_declined",payment_method:"card",attempt_count:1,checkout_stage:"n/a",timestamp:"2026-01-05T12:00:00.000Z",is_subscription:false};
  const classification:ClassificationResult={transaction_id:sample.transaction_id,root_cause:"card_decline",diagnosis_confidence:.85,reasoning:"fixture"};
  const scores=await createMlProbabilityProvider()(sample,classification,eligibleRecoveryActions(sample,classification),new Date(sample.timestamp));
  assert.equal(scores.artifact_sha256,MODEL_SHA256);
  console.log("Actual Python/Node HTTP scores:",JSON.stringify(scores.predictions));
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const local="http://127.0.0.1:"+((server.address() as any).port);
  const post=async(path:string,body:unknown)=>{
    const res=await fetch(local+path,{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+process.env.ADMIN_API_SECRET},body:JSON.stringify(body)});
    return {status:res.status,body:await res.json() as any};
  };
  try{
    const decision=await post("/api/simulate-failure",{failureCode:"card_declined",amount:100000});
    assert.equal(decision.status,200,JSON.stringify(decision.body));
    const a=decision.body.auditEntry;
    assert.equal(a.model_version,MODEL_VERSION);assert.equal(a.outcome,"pending");
    assert.equal(a.probability_source,"ml_synthetic");assert.equal(a.probability_evidence.artifact_sha256,MODEL_SHA256);
    assert.equal(a.amount_recovered,0);assert.equal(a.recovery_link_id,undefined);
    const before=audits.get(decision.body.transactionId);
    console.log("Actual Express → FastAPI → ENV → simulated audit:",JSON.stringify({action:a.action_taken,probability:a.recovery_probability,ENV_paise:a.expected_net_value,outcome:a.outcome}));
    const paid=await post("/api/simulate-webhook-event",{transactionId:decision.body.transactionId,eventType:"payment_link.paid"});
    assert.equal(paid.status,200,JSON.stringify(paid.body));
    assert.equal(paid.body.updated.recoverySource,"demo_confirmed");
    assert.equal(paid.body.updated.recoveryProbability,before.recoveryProbability);
    assert.deepEqual(paid.body.updated.probabilityEvidence,before.probabilityEvidence);
    assert.equal(paid.body.updated.predictedRecoveryAmount,0);
    console.log("Simulated outcome changes, decision-time probability and evidence unchanged.");
    const fraud=await post("/api/simulate-failure",{failureCode:"fraud_suspected",amount:100000});
    assert.equal(fraud.status,200);assert.equal(fraud.body.auditEntry.action_taken,"escalate_human");assert.equal(fraud.body.auditEntry.recovery_probability,null);
    const link=await post("/api/generate-test-link",{});assert.equal(link.status,409);
    // Inject unreachable loopback endpoint; no live service or secret.
    process.env.ML_SERVICE_URL="http://127.0.0.1:1";
    const offline=await post("/api/simulate-failure",{failureCode:"card_declined",amount:100000});
    assert.equal(offline.status,200);assert.equal(offline.body.auditEntry.action_taken,"escalate_human");
    assert.equal(offline.body.auditEntry.recovery_probability,null);assert.equal(offline.body.auditEntry.recovery_link_id,undefined);
    console.log("Fraud, disabled external link route, unavailable ML service: all safely deferred.");
    console.log("INTEGRATION SMOKE PASSED (actual HTTP, in-memory DB only).");
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
