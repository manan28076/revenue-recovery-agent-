import {randomUUID} from "node:crypto";
import assert from "node:assert/strict";
import { once } from "node:events";
import { Queue } from "bullmq";
import IORedis from "ioredis";
import { app } from "../server";
import { prisma } from "../db/prismaClient";
import { closeSimulationQueue, createSimulationWorker, getSimulationQueue, queueConfig, SIMULATION_JOB_NAME } from "../queue/simulationQueue";
import { buildSimulationEvent, processSimulation } from "../services/simulationPipeline";
import { MODEL_SHA256, MODEL_VERSION } from "../services/mlProbabilityClient";

const pause=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function main(){
  assert.equal(process.env.PHASE2_DISPOSABLE_REDIS,"yes");
  assert.match(process.env.SIMULATION_QUEUE_NAME??"",/^stage2_test_[0-9a-f]{12}$/);
  assert.match(process.env.ML_SERVICE_URL??"",/^http:\/\/127\.0\.0\.1:\d+$/);
  process.env.SIMULATION_QUEUE_ENABLED="true";
  process.env.ADMIN_API_SECRET="stage2-local-fixture";
  const config=queueConfig();
  const redis=new IORedis(config.redisUrl,{maxRetriesPerRequest:1,commandTimeout:3000});
  const rawQueue=new Queue(config.queueName,{connection:redis});
  rawQueue.on("error",()=>{});
  let worker:ReturnType<typeof createSimulationWorker>|undefined;
  let server:ReturnType<typeof app.listen>|undefined;
  let release:()=>void=()=>{};
  let started=0, active=0, maxActive=0, saves=0, failStore=false;
  const events=new Map<string,any>(),audits=new Map<string,any>();
  const db:any=prisma;
  const intents=new Map<string,any>();
  db.simulationRequest.findUnique=async({where}:any)=>where.idempotencyKey?intents.get(where.idempotencyKey)??null:[...intents.values()].find(v=>v.transactionId===where.transactionId)??null;
  db.simulationRequest.create=async({data}:any)=>{const row={...data,createdAt:new Date()};intents.set(data.idempotencyKey,row);return row;};
  db.auditLogEntry.aggregate=async()=>({_sum:{interventionCost:[...audits.values()].reduce((a,v)=>a+(v.interventionCost??0),0)}});
  db.auditLogEntry.findMany=async({where}:any)=>[...audits.values()].filter(a=>where.transactionId.in.includes(a.transactionId));
  db.auditLogEntry.findUnique=async({where}:any)=>{
    const a=audits.get(where.transactionId);return a?{...a,paymentEvent:events.get(where.transactionId)}:null;
  };
  db.$transaction=async(fn:any)=>{
    const stagedEvents=new Map(events),stagedAudits=new Map(audits);
    const tx={
      paymentEvent:{create:async({data}:any)=>{stagedEvents.set(data.transactionId,data);return data;}},
      auditLogEntry:{create:async({data}:any)=>{
        if(failStore && data.rootCause==="transient_error")throw new Error("synthetic database fixture outage");
        const a={probabilityEvidence:null,...data,revision:0,createdAt:new Date()};stagedAudits.set(data.transactionId,a);return a;
      }}
    };
    const result=await fn(tx);
    for(const [k,v] of stagedEvents)events.set(k,v);
    for(const [k,v] of stagedAudits)audits.set(k,v);
    saves++;
    return result;
  };
  try{
    assert.equal(await redis.ping(),"PONG");
    console.log("Actual Redis version:",(await redis.info("server")).match(/redis_version:([^\r\n]+)/)?.[1]);
    server=app.listen(0,"127.0.0.1");await once(server,"listening");
    const url="http://127.0.0.1:"+(server.address() as any).port;
    const headers={"content-type":"application/json",authorization:"Bearer "+process.env.ADMIN_API_SECRET};
    const request=async(path:string,body?:unknown)=>{
      const r=await fetch(url+path,{headers:{...headers,"Idempotency-Key":randomUUID()},...(body===undefined?{}:{method:"POST",body:JSON.stringify(body)})});
      return {status:r.status,body:await r.json() as any};
    };
    const submit=async(failureCode="card_declined")=>{
      const r=await request("/api/simulation-jobs",{failureCode,amount:100000});
      assert.equal(r.status,202,JSON.stringify(r.body));assert.equal(r.body.status,"queued");
      assert.equal(r.body.result,undefined);return r.body.jobId as string;
    };
    const status=(id:string)=>request("/api/simulation-jobs/"+id);
    const terminal=async(id:string,wanted?:string)=>{
      const end=Date.now()+15000;
      while(Date.now()<end){
        const r=await status(id);assert.equal(r.status,200,JSON.stringify(r.body));
        if(wanted && r.body.status===wanted)return r.body;
        if(!wanted && ["completed","failed"].includes(r.body.status))return r.body;
        await pause(30);
      }
      throw new Error("Job did not reach expected state: "+id);
    };
    assert.equal((await fetch(url+"/api/simulation-jobs",{method:"POST",headers:{"content-type":"application/json"},body:"{}"})).status,401);
    assert.equal((await request("/api/simulation-jobs",{amount:"bad"})).status,422);
    assert.equal((await request("/api/simulate-failure",{amount:100000})).status,409);
    const submittedAt=Date.now();
    const first=await submit();
    const submitMs=Date.now()-submittedAt;
    const second=await submit("fraud_suspected");
    assert.equal((await status(first)).body.status,"queued");
    assert.equal((await status(second)).body.status,"queued");
    assert.equal(events.size,0);assert.equal(started,0);
    console.log("PASS: actual Redis persisted queued jobs; HTTP 202 returned while no worker was running (no inference or audit processing). First HTTP submission:",submitMs,"ms.");
    let gate=new Promise<void>(resolve=>{release=resolve});
    worker=createSimulationWorker(config,async event=>{
      started++;active++;maxActive=Math.max(maxActive,active);
      try{if(started===1)await gate;return await processSimulation(event);}
      finally{active--;}
    });
    await worker.worker.waitUntilReady();
    await terminal(first,"processing");
    assert.equal((await status(second)).body.status,"queued");
    assert.equal(events.size,0);
    release();
    assert.equal((await fetch(url+"/api/simulation-jobs/"+first)).status,401);
    const completed=await terminal(first);
    const fraud=await terminal(second);
    assert.equal(completed.status,"completed");assert.equal(completed.result.auditEntry.model_version,MODEL_VERSION);
    assert.equal(completed.result.auditEntry.probability_evidence.artifact_sha256,MODEL_SHA256);
    assert.equal(completed.result.auditEntry.amount_recovered,0);
    assert.equal(completed.result.auditEntry.execution_mode,"simulation");
    assert.equal(fraud.status,"completed");assert.equal(fraud.result.auditEntry.action_taken,"escalate_human");
    assert.equal(fraud.result.auditEntry.recovery_probability,null);
    assert.equal(events.size,2);assert.equal(audits.size,2);assert.equal(maxActive,1);
    console.log("PASS: actual BullMQ waiting → active → completed, ML API and safe fraud deferral; single worker concurrency 1.");
    const loaded=await rawQueue.getJob(first);assert.ok(loaded);
    const before=saves;
    await getSimulationQueue().enqueue(loaded.data.event);
    await pause(150);
    assert.equal(saves,before);
    const replay=await processSimulation(loaded.data.event);
    assert.equal(replay.auditEntry.recovery_probability,completed.result.auditEntry.recovery_probability);
    assert.equal(saves,before);
    console.log("PASS: duplicate same BullMQ job ID and worker replay preserve committed fixture evidence.");
    await worker.close();worker=undefined;
    const next=await submit("network_error");
    assert.equal((await status(next)).body.status,"queued");
    failStore=true;
    worker=createSimulationWorker(config,processSimulation);
    await worker.worker.waitUntilReady();
    const failed=await terminal(next);
    assert.equal(failed.status,"failed");assert.equal(failed.result,undefined);assert.match(failed.error,/Simulation could not be processed/);
    assert.equal(events.has(next),false);assert.equal(audits.has(next),false);
    failStore=false;
    const after=await submit("checkout_abandoned");
    const done=await terminal(after);
    assert.equal(done.status,"completed");
    console.log("PASS: job remains queued across worker restart, failed persistence fixture produces failed job, subsequent job completes.");
    const bad=buildSimulationEvent({});
    await rawQueue.add(SIMULATION_JOB_NAME,{version:2,event:bad},{jobId:bad.transaction_id,attempts:1});
    const badJob=await rawQueue.getJob(bad.transaction_id);assert.ok(badJob);
    for(let i=0;i<100&&await badJob.getState()!=="failed";i++)await pause(30);
    assert.equal(await badJob.getState(),"failed");assert.equal(events.has(bad.transaction_id),false);
    console.log("PASS: invalid Redis payload rejected by real worker without writes.");
    await worker.close();worker=undefined;
    await closeSimulationQueue();
    assert.ok(process.env.SIMULATION_UNAVAILABLE_REDIS_URL);
    process.env.SIMULATION_REDIS_URL=process.env.SIMULATION_UNAVAILABLE_REDIS_URL;
    process.env.SIMULATION_QUEUE_TIMEOUT_MS="900";
    const start=Date.now();
    const down=await request("/api/simulation-jobs",{amount:100000});
    assert.equal(down.status,503,JSON.stringify(down.body));assert.equal(down.body.status,"submission_unconfirmed");
    assert.ok(Date.now()-start<5000);
    console.log("PASS: unavailable Redis returned bounded HTTP 503 in",Date.now()-start,"ms; no synchronous fallback.");
    console.log("ACTUAL REDIS/BULLMQ/EXPRESS/FASTAPI ACCEPTANCE PASSED (Prisma fixture only).");
  }finally{
    release();
    if(worker)await worker.close();
    await closeSimulationQueue();
    await rawQueue.close();
    redis.disconnect();
    if(server)await new Promise<void>(resolve=>server!.close(()=>resolve()));
    await prisma.$disconnect();
  }
}
main().catch(err=>{console.error(err);process.exitCode=1});
