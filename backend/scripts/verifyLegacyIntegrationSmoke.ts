/** Actual local Express + actual FastAPI over HTTP; DB delegates replaced with in-memory fixtures. */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { Prisma } from "../db/generated/client";
import { once } from "node:events";
import { app } from "../server";
import { prisma } from "../db/prismaClient";
import { MODEL_VERSION, MODEL_SHA256, createMlProbabilityProvider, eligibleRecoveryActions } from "../services/mlProbabilityClient";
import { PaymentEvent, ClassificationResult } from "../types";

async function main(){
  process.env.SIMULATION_QUEUE_ENABLED="false";
  process.env.SIMULATION_LEGACY_FIXTURE_MODE="true"; // explicit synchronous historical fixture
  if(!process.env.ML_SERVICE_URL || !process.env.ML_SERVICE_URL.startsWith("http://127.0.0.1:")) throw new Error("Smoke requires loopback ML service");
  process.env.ADMIN_API_SECRET="stage7-local-fixture";
  process.env.RAZORPAY_WEBHOOK_SECRET="stage7-webhook-fixture";
  const events=new Map<string,any>(),audits=new Map<string,any>();
  const db:any=prisma;
  db.paymentEvent.create=async({data}:any)=>{const row={...data,createdAt:new Date()};events.set(row.transactionId,row);return row;};
  db.auditLogEntry.aggregate=async()=>({_sum:{interventionCost:[...audits.values()].reduce((a,b)=>a+(b.interventionCost??0),0)}});
  db.auditLogEntry.findMany=async()=>[];
  const webhookIds=new Set<string>();
  const history:any[]=[];
  db.overrideAudit.create=async({data}:any)=>{history.push(data);return data;};
  db.webhookEvent.create=async({data}:any)=>{
    if(webhookIds.has(data.razorpayEventId))throw new Prisma.PrismaClientKnownRequestError("fixture duplicate",{code:"P2002",clientVersion:"6.19.3"});
    webhookIds.add(data.razorpayEventId);return data;
  };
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
    const noauth=await fetch(local+"/api/simulate-failure",{method:"POST",headers:{"content-type":"application/json"},body:"{}"});
    assert.equal(noauth.status,401);
    const savedSecret=process.env.ADMIN_API_SECRET;
    delete process.env.ADMIN_API_SECRET;
    assert.equal((await post("/api/simulate-failure",{})).status,503);
    process.env.ADMIN_API_SECRET=savedSecret;
    assert.equal((await post("/api/simulate-failure",{failureCode:"unknown",amount:100000})).status,422);
    assert.equal((await post("/api/simulate-failure",{failureCode:"card_declined",amount:"100000"})).status,422);
    assert.equal(events.size,0);
    console.log("Auth missing/unauthorized and invalid context correctly rejected before persistence.");
    const repeated=await Promise.all(Array.from({length:8},()=>createMlProbabilityProvider()(sample,classification,eligibleRecoveryActions(sample,classification),new Date(sample.timestamp))));
    for(const r of repeated)assert.deepEqual(r,scores);
    console.log("8 concurrent local inference calls returned identical predictions.");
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
    assert.equal(paid.body.updated.revision,1);
    console.log("Simulated outcome changes, decision-time probability and evidence unchanged.");
    const duplicate=await post("/api/simulate-webhook-pay",{transactionId:decision.body.transactionId});
    assert.equal(duplicate.status,200);assert.equal(duplicate.body.updated.recoveryProbability,before.recoveryProbability);
    assert.equal(duplicate.body.updated.revision,1);
    const conflicting=await post("/api/simulate-webhook-event",{transactionId:decision.body.transactionId,eventType:"payment_link.expired"});
    assert.equal(conflicting.status,409);
    const failedCase=await post("/api/simulate-failure",{failureCode:"network_error",amount:100000});
    assert.equal(failedCase.body.auditEntry.outcome,"pending");
    const pendingBefore=audits.get(failedCase.body.transactionId);
    // Stage 6 security policy: even a signed fixture cannot invoke the retired real webhook route.
    const payload=JSON.stringify({event:"payment_link.paid",payload:{payment_link:{entity:{id:"fixture_link",amount:100000,amount_paid:100000,notes:{source_transaction_id:failedCase.body.transactionId}}},payment:{entity:{id:"fixture_payment",amount:100000}}}});
    const signature=createHmac("sha256",process.env.RAZORPAY_WEBHOOK_SECRET!).update(payload).digest("hex");
    const webhook=async(sig:string)=>fetch(local+"/webhooks/razorpay",{method:"POST",headers:{"content-type":"application/json","x-razorpay-signature":sig,"x-razorpay-event-id":"fixture-webhook-1"},body:payload});
    assert.equal((await webhook("incorrect")).status,410);
    assert.equal((await webhook(signature)).status,410);
    assert.equal(audits.get(failedCase.body.transactionId).outcome,"pending");
    const dupe=await webhook(signature);assert.equal(dupe.status,410);
    const fail=await post("/api/simulate-webhook-event",{transactionId:failedCase.body.transactionId,eventType:"payment_link.expired"});
    assert.equal(fail.status,200);assert.equal(fail.body.updated.outcome,"failed");assert.equal(fail.body.updated.recoveryProbability,pendingBefore.recoveryProbability);
    assert.deepEqual(fail.body.updated.probabilityEvidence,pendingBefore.probabilityEvidence);
    assert.equal((await post("/api/simulate-webhook-pay",{transactionId:failedCase.body.transactionId})).status,409);
    console.log("Retired webhook rejected signed, invalid-signature and repeated fixture deliveries; conflicting synthetic transitions and failure snapshot verified.");
    const over=await post("/api/override",{transactionId:failedCase.body.transactionId,overrideAction:"mark_recovered",reason:"Synthetic review fixture"});
    assert.equal(over.status,200);assert.equal(over.body.updated.revision,2);
    assert.equal(over.body.updated.recoverySource,"demo_confirmed");assert.equal(history.length,1);
    assert.equal(history[0].previousOutcome,"failed");assert.equal(history[0].newOutcome,"recovered");
    assert.equal(over.body.updated.recoveryProbability,pendingBefore.recoveryProbability);
    console.log("Simulation override route and revision/history write verified against in-memory fixture.");

    const fraud=await post("/api/simulate-failure",{failureCode:"fraud_suspected",amount:100000});
    assert.equal(fraud.status,200);assert.equal(fraud.body.auditEntry.action_taken,"escalate_human");assert.equal(fraud.body.auditEntry.recovery_probability,null);
    const link=await post("/api/generate-test-link",{});assert.equal(link.status,409);
    // Inject unreachable loopback endpoint; no live service or secret.
    process.env.ML_SERVICE_URL="http://127.0.0.1:1";
    const offline=await post("/api/simulate-failure",{failureCode:"card_declined",amount:100000});
    assert.equal(offline.status,200);assert.equal(offline.body.auditEntry.action_taken,"escalate_human");
    assert.equal(offline.body.auditEntry.recovery_probability,null);assert.equal(offline.body.auditEntry.recovery_link_id,undefined);
    console.log("Fraud, disabled external link route, unavailable ML service: all safely deferred.");
    console.log("STAGE 7 EXTENDED INTEGRATION SMOKE PASSED (actual HTTP, in-memory DB only).");
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
