import { test } from "node:test";
import assert from "node:assert/strict";
import { Prisma } from "../../db/generated/client";
import express from "express";
import { randomUUID } from "node:crypto";
import { RequestPort, requestHash, IdempotencyConflict, InvalidIdempotencyKey, validIdempotencyKey } from "../../db/simulationRequestStore";
import { once } from "node:events";
import { buildSimulationEvent, validateSimulationEvent, processSimulation, PipelineDependencies } from "../simulationPipeline";
import { parseSimulationPayload, queueConfig, SIMULATION_JOB_NAME, SimulationQueuePort } from "../../queue/simulationQueue";
import { createSimulationJobsRouter } from "../../queue/simulationJobsRouter";
import { AuditLogEntry, PaymentEvent } from "../../types";

function audit(event:PaymentEvent):AuditLogEntry{
  return {transaction_id:event.transaction_id,root_cause:"card_decline",diagnosis_confidence:.8,recovery_probability:.3,
    classifier_reasoning:"synthetic fixture",action_taken:"retry_payment",strategy_reasoning:"synthetic fixture",outcome:"pending",
    amount_recovered:0,predicted_recovery_amount:30000,timestamp:event.timestamp,execution_mode:"simulation"};
}
function deps(event:PaymentEvent){
  let inference=0,stored=0,prior:AuditLogEntry|null=null;
  const fixture:PipelineDependencies={
    readExisting:async()=>prior,
    infer:async e=>{inference++;return audit(e)},
    persist:async(_e,a)=>{stored++;prior=a}
  };
  return {fixture,counts:()=>({inference,stored}),setPrior:(p:AuditLogEntry|null)=>{prior=p;}};
}
test("valid synthetic event generated with stable identity and allowed scenario fields",()=>{
  const e=buildSimulationEvent({failureCode:"invoice_overdue",amount:100000});
  assert.equal(e.amount,100000);assert.equal(e.status,"overdue");assert.ok(e.days_overdue!>=5);
  assert.deepEqual(validateSimulationEvent(e),e);
  assert.notEqual(buildSimulationEvent({}).transaction_id,e.transaction_id);
});
test("submission rejects unknown failure code, string amount, unusual money and extra fields",()=>{
  for(const v of [[],{failureCode:"invalid"},{amount:"10000"},{amount:12},{amount:1000.5},{amount:Infinity},{isRealRazorpayObject:true},{customerId:"real"}])
    assert.throws(()=>buildSimulationEvent(v));
});
test("worker rejects real identifiers, flags, invalid date and inconsistent scenario",()=>{
  const e=buildSimulationEvent({failureCode:"card_declined",amount:100000});
  for(const changes of [{transaction_id:"pay_real"},{is_real_razorpay_object:true},{customer_id:"arbitrary"},{timestamp:"bad"},
    {currency:"USD"},{payment_method:"upi"},{days_overdue:5},{attempt_count:3},{is_subscription:true}])
    assert.throws(()=>validateSimulationEvent({...e,...changes}));
});
test("job schema version/name/identity are rechecked inside worker",()=>{
  const e=buildSimulationEvent({});
  assert.deepEqual(parseSimulationPayload({version:1,event:e},e.transaction_id,SIMULATION_JOB_NAME),e);
  assert.throws(()=>parseSimulationPayload({version:2,event:e},e.transaction_id,SIMULATION_JOB_NAME));
  assert.throws(()=>parseSimulationPayload({version:1,event:e,extra:true},e.transaction_id,SIMULATION_JOB_NAME));
  assert.throws(()=>parseSimulationPayload({version:1,event:e},"different",SIMULATION_JOB_NAME));
  assert.throws(()=>parseSimulationPayload({version:1,event:e},e.transaction_id,"legacy"));
});
test("queue settings reject remote Redis, invalid queue IDs and invalid deadline",()=>{
  assert.equal(queueConfig({}).queueName,"recovery-simulation-v2");
  assert.throws(()=>queueConfig({SIMULATION_REDIS_URL:"redis://example.com:6379/0"}));
  assert.throws(()=>queueConfig({SIMULATION_QUEUE_NAME:"queue:invalid"}));
  assert.throws(()=>queueConfig({SIMULATION_QUEUE_TIMEOUT_MS:"0"}));
});
test("worker pipeline stores actual injected decision once, replays return original evidence",async()=>{
  const e=buildSimulationEvent({}),d=deps(e);
  const first=await processSimulation(e,d.fixture);
  const repeat=await processSimulation(e,d.fixture);
  assert.deepEqual(first,repeat);assert.deepEqual(d.counts(),{inference:1,stored:1});
});
test("concurrent unique violation recovers existing snapshot only on read-back",async()=>{
  const e=buildSimulationEvent({}),d=deps(e);
  const original={...audit(e),recovery_probability:.42};
  d.fixture.persist=async()=>{d.setPrior(original);throw new Prisma.PrismaClientKnownRequestError("duplicate",{code:"P2002",clientVersion:"6.19.3"})};
  const result=await processSimulation(e,d.fixture);
  assert.equal(result.auditEntry.recovery_probability,.42);
});
test("persistence failure without a matching committed audit propagates as failed job",async()=>{
  const e=buildSimulationEvent({}),d=deps(e);
  d.fixture.persist=async()=>{throw new Error("store offline")};
  await assert.rejects(processSimulation(e,d.fixture),/store offline/);
});
test("invalid and non-simulation or real payment audit results never reach storage",async()=>{
  const e=buildSimulationEvent({}),d=deps(e);
  d.fixture.infer=async()=>({...audit(e),amount_recovered:100});
  await assert.rejects(processSimulation(e,d.fixture),/Unsafe/);
  assert.equal(d.counts().stored,0);
});
async function withRouter(port:()=>SimulationQueuePort,body:(url:string)=>Promise<void>){
  const intents=new Map<string,{hash:string;event:PaymentEvent}>();
  const requests:RequestPort={
    reserve:async(key,input)=>{
      if(!validIdempotencyKey(key))throw new InvalidIdempotencyKey("invalid key");
      const hash=requestHash(input),prior=intents.get(key);
      if(prior){if(prior.hash!==hash)throw new IdempotencyConflict("conflict");return prior.event;}
      const event=buildSimulationEvent(input);intents.set(key,{hash,event});return event;
    },
    find:async id=>[...intents.values()].find(v=>v.event.transaction_id===id)?.event??null,
    readResult:async()=>null
  };
  const app=express();app.use(express.json());app.use("/api/simulation-jobs",createSimulationJobsRouter(port,requests));
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  try{await body("http://127.0.0.1:"+(server.address() as any).port+"/api/simulation-jobs");}
  finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
}
test("HTTP router returns 202 and status URL, never an invented result",async()=>{
  let event:PaymentEvent|undefined;
  await withRouter(()=>({enqueue:async e=>{event=e},status:async id=>id===event?.transaction_id?{jobId:id,transactionId:id,status:"queued"}:null}),async url=>{
    const r=await fetch(url,{method:"POST",headers:{"content-type":"application/json","Idempotency-Key":randomUUID()},body:JSON.stringify({amount:100000})});
    assert.equal(r.status,202);
    const b:any=await r.json();assert.equal(b.jobId,event!.transaction_id);assert.equal(b.status,"queued");assert.equal(b.result,undefined);
    assert.equal(r.headers.get("location"),b.statusUrl);
    const status:any=await (await fetch(url+"/"+b.jobId)).json();assert.equal(status.status,"queued");
    assert.equal((await fetch(url+"/invalid")).status,400);
  });
});
test("HTTP router returns 422 without enqueue and 503 on unavailable queue",async()=>{
  let calls=0;
  await withRouter(()=>{calls++;throw new Error("disabled")},async url=>{
    let r=await fetch(url,{method:"POST",headers:{"content-type":"application/json","Idempotency-Key":randomUUID()},body:JSON.stringify({amount:"bad"})});
    assert.equal(r.status,422);assert.equal(calls,0);
    r=await fetch(url,{method:"POST",headers:{"content-type":"application/json","Idempotency-Key":randomUUID()},body:"{}"});
    assert.equal(r.status,503);assert.equal(calls,1);
  });
});
test("ambiguous queue acknowledgement includes stable ID and does not automatically retry",async()=>{
  let calls=0;
  await withRouter(()=>({enqueue:async()=>{calls++;throw new Error("lost ack")},status:async()=>null}),async url=>{
    const r=await fetch(url,{method:"POST",headers:{"content-type":"application/json","Idempotency-Key":randomUUID()},body:"{}"});
    assert.equal(r.status,503);const b:any=await r.json();assert.equal(b.status,"submission_unconfirmed");
    assert.match(b.jobId,/^sim_/);assert.equal(calls,1);
    assert.equal((await fetch(url+"/"+b.jobId)).status,200);
  });
});

test("canonical request fingerprint normalizes defaults and field ordering",()=>{
  assert.equal(requestHash({}),requestHash({failureCode:"checkout_abandoned"}));
  assert.equal(requestHash({amount:1000,failureCode:"card_declined"}),requestHash({failureCode:"card_declined",amount:1000}));
  assert.notEqual(requestHash({}),requestHash({amount:1000}));
  assert.throws(()=>requestHash({amount:"1000"}));
});
test("HTTP retries use stable request identity and changed context conflicts",async()=>{
  await withRouter(()=>({enqueue:async()=>{},status:async()=>null}),async url=>{
    const headers={"content-type":"application/json","Idempotency-Key":randomUUID()};
    const post=(body:object)=>fetch(url,{method:"POST",headers,body:JSON.stringify(body)});
    const first=await post({}),repeat=await post({failureCode:"checkout_abandoned"});
    assert.equal(first.status,202);assert.equal(repeat.status,202);
    assert.equal((await first.json()).jobId,(await repeat.json()).jobId);
    assert.equal((await post({amount:1000})).status,409);
    assert.equal((await fetch(url,{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,400);
  });
});
