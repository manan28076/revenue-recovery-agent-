/** Actual local PostgreSQL, Redis, two independent BullMQ workers and frozen ML service. */
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import {spawn,ChildProcess} from "node:child_process";
import {Queue} from "bullmq";
import IORedis from "ioredis";
import {prisma} from "../db/prismaClient";
import {app} from "../server";
import {queueConfig,closeSimulationQueue,SIMULATION_JOB_NAME} from "../queue/simulationQueue";
import {reserveSimulationRequest} from "../db/simulationRequestStore";
import {processQueuedSimulation} from "../services/queuedSimulationPipeline";
import {buildSimulationEvent} from "../services/simulationPipeline";
import {MAX_DAILY_INTERVENTION_SPEND} from "../agents/recoveryPolicy";
const pause=(ms:number)=>new Promise(r=>setTimeout(r,ms));
async function waitFor(fn:()=>Promise<boolean>, ms=90000){
  const end=Date.now()+ms;
  while(Date.now()<end){if(await fn())return;await pause(100);}
  throw new Error("Acceptance timeout.");
}
async function main(){
  const db=new URL(process.env.DATABASE_URL??"");
  assert.equal(db.hostname,"127.0.0.1");assert.equal(db.pathname,"/recovery_stage3_test");
  assert.equal(db.port,"55432");assert.equal(db.username,"recovery_test");
  assert.equal(process.env.PHASE2_DISPOSABLE_POSTGRES,"yes");
  assert.equal(process.env.PHASE2_DISPOSABLE_REDIS,"yes");
  assert.match(process.env.SIMULATION_QUEUE_NAME??"",/^stage3_test_[a-f0-9]+$/);
  assert.match(process.env.ML_SERVICE_URL??"",/^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(await prisma.simulationRequest.count(),0);assert.equal(await prisma.auditLogEntry.count(),0);
  const redis=new IORedis(queueConfig().redisUrl,{maxRetriesPerRequest:1});
  const raw=new Queue(queueConfig().queueName,{connection:redis});
  const children:ChildProcess[]=[];
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const base="http://127.0.0.1:"+(server.address() as any).port+"/api/simulation-jobs";
  const headers={"content-type":"application/json","authorization":"Bearer "+process.env.ADMIN_API_SECRET};
  const input={failureCode:"card_declined",amount:100000};
  const post=async(key:string,body:object=input)=>{
    const r=await fetch(base,{method:"POST",headers:{...headers,"Idempotency-Key":key},body:JSON.stringify(body)});
    return {status:r.status,body:await r.json() as any};
  };
  const get=async(id:string)=>{const r=await fetch(base+"/"+id,{headers});return {status:r.status,body:await r.json() as any};};
  async function startWorker(){
    const child=spawn(process.execPath,["--import","tsx","backend/queue/worker.ts"],{
      env:{...process.env,SIMULATION_WORKER_CONCURRENCY:"4"},stdio:["ignore","pipe","pipe"]
    });
    children.push(child);
    let output="";
    child.stdout!.on("data",d=>{output+=d.toString();process.stdout.write(d);});
    child.stderr!.on("data",d=>process.stderr.write(d));
    await waitFor(async()=>{if(child.exitCode!==null)throw new Error("Worker exited");return output.includes("worker ready");},15000);
    return child.pid;
  }
  try{
    console.log("Database:",await prisma.$queryRaw`SELECT version()`);
    console.log("Redis:",(await redis.info("server")).match(/redis_version:[^\r\n]+/)?.[0]);
    const key=randomUUID();
    const replies=await Promise.all(Array.from({length:20},()=>post(key)));
    assert.ok(replies.every(x=>x.status===202),JSON.stringify(replies));
    const id=replies[0].body.jobId;
    assert.ok(replies.every(x=>x.body.jobId===id));
    assert.equal(await prisma.simulationRequest.count(),1);assert.equal(await raw.count(),1);
    assert.equal(await prisma.auditLogEntry.count(),0);
    assert.equal((await post(key,{...input,amount:200000})).status,409);
    assert.equal((await fetch(base,{method:"POST",headers,body:"{}"})).status,400);
    console.log("PASS 20 concurrent identical HTTP requests => 1 durable intent and 1 queued job; conflict 409; missing key 400.");
    const lostKey=randomUUID(),lost=await reserveSimulationRequest(lostKey,input);
    assert.equal((await get(lost.transaction_id)).body.status,"submission_unconfirmed");
    assert.equal((await post(lostKey)).body.jobId,lost.transaction_id);
    console.log("PASS absent broker job recovered using identical admission key.");
    const rollbackKey=randomUUID(),rollback=await reserveSimulationRequest(rollbackKey,input);
    await prisma.$executeRawUnsafe("CREATE FUNCTION stage3_fail_reservation() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected acceptance failure'; END; $$");
    await prisma.$executeRawUnsafe("CREATE TRIGGER stage3_fail_reservation BEFORE INSERT ON simulation_budget_reservations FOR EACH ROW EXECUTE FUNCTION stage3_fail_reservation()");
    try{await assert.rejects(processQueuedSimulation(rollback));}
    finally{await prisma.$executeRawUnsafe("DROP TRIGGER stage3_fail_reservation ON simulation_budget_reservations");await prisma.$executeRawUnsafe("DROP FUNCTION stage3_fail_reservation()");}
    assert.equal(await prisma.paymentEvent.count(),0);assert.equal(await prisma.auditLogEntry.count(),0);
    assert.equal(await prisma.simulationBudgetDay.count(),0);assert.equal(await prisma.simulationBudgetReservation.count(),0);
    const replays=await Promise.all(Array.from({length:6},()=>processQueuedSimulation(rollback)));
    assert.ok(replays.every(r=>r.auditEntry.action_taken===replays[0].auditEntry.action_taken));
    assert.equal(await prisma.auditLogEntry.count(),1);assert.equal(await prisma.simulationBudgetReservation.count(),1);
    console.log("PASS injected PostgreSQL failure rolled back event/audit/budget/reservation; 6 parallel replays committed exactly one.");
    const pids=await Promise.all([startWorker(),startWorker()]);assert.notEqual(pids[0],pids[1]);console.log("Two independent worker processes:",pids);
    const ids=[id,lost.transaction_id];
    for(let i=0;i<140;i+=10){
      const batch=await Promise.all(Array.from({length:10},()=>post(randomUUID())));
      for(const reply of batch){assert.equal(reply.status,202,JSON.stringify(reply));ids.push(reply.body.jobId);}
    }
    const fraud=await post(randomUUID(),{failureCode:"fraud_suspected",amount:100000});assert.equal(fraud.status,202);ids.push(fraud.body.jobId);
    await waitFor(async()=>await prisma.auditLogEntry.count()===ids.length+1);
    await waitFor(async()=>await raw.getCompletedCount()===ids.length);
    assert.equal(await prisma.paymentEvent.count(),ids.length+1);
    const budget=await prisma.simulationBudgetDay.findMany(),reservations=await prisma.simulationBudgetReservation.findMany(),audits=await prisma.auditLogEntry.findMany();
    assert.equal(budget.length,1);
    const spent=reservations.reduce((n,r)=>n+r.costPaise,0);
    assert.equal(spent,budget[0].spentPaise);assert.ok(spent<=MAX_DAILY_INTERVENTION_SPEND);
    assert.ok(reservations.length>0&&spent>=MAX_DAILY_INTERVENTION_SPEND-1500);
    assert.equal(new Set(reservations.map(r=>r.transactionId)).size,reservations.length);
    assert.equal(audits.filter(a=>a.outcome==="pending").length,reservations.length);
    const deferred=audits.filter(a=>a.strategyReasoning.includes("budget exhausted"));
    assert.ok(deferred.length>0);assert.ok(deferred.every(a=>a.outcome==="escalated"&&a.interventionCost===0&&a.recoveryProbability===null&&a.probabilityEvidence));
    assert.ok(audits.every(a=>a.amountRecovered===0&&a.executionMode==="simulation"));
    console.log("PASS concurrent cap enforcement:",JSON.stringify({audits:audits.length,reservations:reservations.length,spent_paise:spent,limit_paise:MAX_DAILY_INTERVENTION_SPEND,budget_deferred:deferred.length,other_deferred:audits.length-reservations.length-deferred.length}));
    const before=await get(id);assert.equal(before.body.status,"completed");
    const job=await raw.getJob(id);assert.ok(job);await job.remove();
    assert.equal(await raw.getJob(id),undefined);
    const after=await post(key);assert.equal(after.status,200);assert.deepEqual(after.body.result,before.body.result);
    assert.equal(await raw.getJob(id),undefined);
    assert.equal((await get(id)).body.status,"completed");
    console.log("PASS committed result survives BullMQ job deletion; no duplicate enqueued.");
    const forged=buildSimulationEvent(input);
    await raw.add(SIMULATION_JOB_NAME,{version:1,event:forged},{jobId:forged.transaction_id,attempts:1});
    await waitFor(async()=>await (await raw.getJob(forged.transaction_id))?.getState()==="failed",15000);
    assert.equal(await prisma.paymentEvent.count({where:{transactionId:forged.transaction_id}}),0);
    assert.equal((await get(forged.transaction_id)).status,404);
    assert.equal(await prisma.simulationBudgetReservation.count(),reservations.length);
    console.log("PASS unadmitted forged Redis job rejected without database effects.");
    console.log("ACTUAL POSTGRESQL + REDIS + MULTI-PROCESS WORKERS + ML ACCEPTANCE PASSED");
  }finally{
    for(const child of children)child.kill("SIGTERM");
    await Promise.all(children.map(async c=>{if(c.exitCode===null){await Promise.race([once(c,"exit"),pause(5000)]);if(c.exitCode===null)c.kill("SIGKILL");}}));
    await closeSimulationQueue();await raw.close();redis.disconnect();
    await new Promise<void>(r=>server.close(()=>r()));await prisma.$disconnect();
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
