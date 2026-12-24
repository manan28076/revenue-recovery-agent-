/** Real disposable database, real broker (including restart), workers and ML via loopback fault proxy. */
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import {spawn,ChildProcess} from "node:child_process";
import {createServer} from "node:http";
import {connect} from "node:net";
import {prisma} from "../db/prismaClient";
import {app} from "../server";
import {reliabilityConfig} from "../queue/reliabilityConfig";
import {acquireMlPermit,settleMlPermit} from "../db/simulationCircuit";
import {claimAttempt} from "../db/simulationWorkflow";
import {persistBudgetedSimulationDecision} from "../db/simulationBudget";
import {findSimulationRequest} from "../db/simulationRequestStore";
import {classifySimulationEvent} from "../agents/classifierAgent";
import {decideAction} from "../agents/strategyAgent";
import {executeBatch} from "../agents/executionAgent";
import {createMlProbabilityProvider} from "../services/mlProbabilityClient";

const pause=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
async function waitFor(fn:()=>Promise<boolean>,ms=30000){
  let last:unknown;
  const end=Date.now()+ms;
  while(Date.now()<end){try{if(await fn())return;}catch(err){last=err;}await pause(75);}
  throw new Error("Acceptance timed out: "+String(last??"condition not met"));
}
async function stop(p:ChildProcess|undefined,signal:NodeJS.Signals="SIGTERM"){
  if(!p||p.exitCode!==null||p.signalCode!==null)return;
  p.kill(signal);
  await Promise.race([once(p,"exit"),pause(5000)]);
  if(p.exitCode===null&&p.signalCode===null){p.kill("SIGKILL");await once(p,"exit");}
}
async function main(){
  const db=new URL(process.env.DATABASE_URL??"");
  assert.equal(db.hostname,"127.0.0.1");assert.equal(db.port,"55432");assert.equal(db.pathname,"/recovery_stage4_test");
  assert.equal(db.username,"recovery_test");assert.equal(process.env.PHASE2_DISPOSABLE_POSTGRES,"yes");assert.equal(process.env.PHASE2_DISPOSABLE_REDIS,"yes");
  assert.match(process.env.SIMULATION_QUEUE_NAME??"",/^stage4_test_[a-f0-9]+$/);
  assert.match(process.env.ML_SERVICE_URL??"",/^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(await prisma.simulationWorkflow.count(),0);
  const upstream=process.env.ML_SERVICE_URL!;
  const cfg=reliabilityConfig();
  const brokerPort=Number(new URL(cfg.queue.redisUrl).port);
  const redisBin=process.env.STAGE4_REDIS_BINARY!,redisDir=process.env.STAGE4_REDIS_DIR!;
  assert.ok(redisBin&&redisDir);
  let broker:ChildProcess|undefined,workers:ChildProcess[]=[];
  let mode:"healthy"|"once"|"down"|"invalid"|"hold"="healthy",calls=0,remaining=0;
  const proxy=createServer(async(req,res)=>{
    try{
      if(req.method!=="POST"||req.url!=="/v1/predict"){res.writeHead(404).end();return;}
      const chunks:Buffer[]=[];for await(const c of req)chunks.push(Buffer.from(c));
      calls++;
      if(mode==="hold"){await Promise.race([once(res,"close"),pause(10000)]);if(!res.destroyed)res.destroy();return;}
      if(mode==="down"||(mode==="once"&&remaining-->0)){res.writeHead(503).end("{}");return;}
      if(mode==="invalid"){res.writeHead(422).end("{}");return;}
      const remote=await fetch(upstream+"/v1/predict",{method:"POST",headers:{"content-type":"application/json"},body:Buffer.concat(chunks)});
      res.writeHead(remote.status,{"content-type":"application/json"}).end(await remote.text());
    }catch{if(!res.destroyed)res.destroy();}
  });
  proxy.listen(0,"127.0.0.1");await once(proxy,"listening");
  const proxyUrl="http://127.0.0.1:"+(proxy.address() as any).port;
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const base="http://127.0.0.1:"+(server.address() as any).port+"/api/simulation-jobs";
  const headers={"content-type":"application/json",authorization:"Bearer "+process.env.ADMIN_API_SECRET};
  const input={failureCode:"card_declined",amount:100000};
  const post=async(key=randomUUID(),body:object=input)=>{
    const r=await fetch(base,{method:"POST",headers:{...headers,"Idempotency-Key":key},body:JSON.stringify(body)});
    const result=await r.json() as any;assert.ok([200,202].includes(r.status),JSON.stringify(result));return result;
  };
  const get=async(id:string)=>(await (await fetch(base+"/"+id,{headers})).json()) as any;
  const untilState=async(id:string,state:string,ms=30000)=>{await waitFor(async()=> (await get(id)).status===state,ms);return get(id);};
  const brokerReady=()=>new Promise<boolean>(resolve=>{const c=connect(brokerPort,"127.0.0.1");c.setTimeout(250);c.once("connect",()=>{c.destroy();resolve(true);});c.once("error",()=>resolve(false));c.once("timeout",()=>{c.destroy();resolve(false);});});
  async function startBroker(){
    assert.equal(await brokerReady(),false);
    broker=spawn(redisBin,["--bind","127.0.0.1","--protected-mode","yes","--port",String(brokerPort),"--dir",redisDir,"--save","","--appendonly","no"],{stdio:["ignore","pipe","pipe"]});
    broker.stdout!.on("data",d=>process.stdout.write(d));broker.stderr!.on("data",d=>process.stderr.write(d));
    await waitFor(brokerReady,10000);
  }
  async function startWorker(){
    const w=spawn(process.execPath,["--import","tsx","backend/queue/reliableWorker.ts"],{env:{...process.env,ML_SERVICE_URL:proxyUrl},stdio:["ignore","pipe","pipe"]});
    workers.push(w);let output="";
    w.stdout!.on("data",d=>{output+=d.toString();process.stdout.write(d);});w.stderr!.on("data",d=>process.stderr.write(d));
    await waitFor(async()=>output.includes("Reliable synthetic worker ready"),15000);return w.pid;
  }
  try{
    console.log("Actual database",await prisma.$queryRaw`SELECT version()`);
    assert.equal(await brokerReady(),false);
    const key=randomUUID();
    const concurrent=await Promise.all(Array.from({length:12},()=>post(key)));
    const id=concurrent[0].jobId;
    assert.ok(concurrent.every(r=>r.status==="queued"&&r.jobId===id));
    assert.equal(await prisma.simulationWorkflow.count(),1);
    assert.equal((await get(id)).attemptCount,0);
    console.log("PASS broker completely unavailable: 12 concurrent HTTP posts accepted durably as one workflow; zero attempts consumed.");
    await startBroker();const pids=await Promise.all([startWorker(),startWorker()]);assert.notEqual(pids[0],pids[1]);
    const initial=await untilState(id,"completed");
    assert.equal(initial.attemptCount,1);assert.equal(initial.result.auditEntry.execution_mode,"simulation");
    console.log("PASS broker restored: automatic reconciliation completed same request on real ML, no manual resubmit. Workers",pids);

    await stop(broker);broker=undefined;
    const liveOutage=await post();assert.equal(liveOutage.status,"queued");assert.equal(liveOutage.attemptCount,0);
    await startBroker();const liveDone=await untilState(liveOutage.jobId,"completed");
    assert.equal(liveDone.attemptCount,1);
    console.log("PASS existing worker processes reconnected after broker restart; durable new admission completed.");
    mode="hold";const timeout=await post();
    await waitFor(async()=> (await get(timeout.jobId)).attempts?.some((a:any)=>a.errorCode==="ml_unavailable"));
    mode="healthy";const timed=await untilState(timeout.jobId,"completed");
    assert.equal(timed.attemptCount,2);
    console.log("PASS real ML request exceeded deadline; bounded retry succeeded after service recovered.");

    mode="once";remaining=1;const transient=await post(),t=await untilState(transient.jobId,"completed");
    assert.equal(t.attemptCount,2);assert.deepEqual(t.attempts.map((a:any)=>a.state),["failed","succeeded"]);
    assert.equal(t.attempts[0].errorCode,"ml_unavailable");
    const elapsed=Date.parse(t.attempts[1].startedAt)-Date.parse(t.attempts[0].finishedAt);
    assert.ok(elapsed>=cfg.baseMs, String(elapsed));
    console.log("PASS real HTTP 503 then healthy ML: retry succeeded after",elapsed,"ms (base",cfg.baseMs,"ms).");

    mode="down";const before=calls;const hard=await post();const failed=await untilState(hard.jobId,"failed");
    assert.equal(failed.attemptCount,failed.maxAttempts);assert.equal(failed.attemptCount,4);
    assert.ok(failed.attempts.some((a:any)=>a.errorCode==="circuit_open"),JSON.stringify(failed));
    assert.ok(failed.attempts.every((a:any)=>a.state==="failed"));
    assert.equal(await prisma.auditLogEntry.count({where:{transactionId:hard.jobId}}),0);
    assert.equal(await prisma.simulationBudgetReservation.count({where:{transactionId:hard.jobId}}),0);
    const failedList=await (await fetch(base+"/failed",{headers})).json() as any;
    assert.ok(failedList.jobs.some((j:any)=>j.transactionId===hard.jobId));
    assert.equal((await fetch(base+"/failed")).status,401);
    console.log("PASS sustained ML HTTP 503 exhausted exactly four attempts; circuit blocked at least one; ML calls",calls-before,"; durable dead letter, no audit/spend.");

    // Explicitly check distributed half-open arbitration with actual SQL row lock.
    await prisma.simulationCircuit.update({where:{name:"ml"},data:{state:"open",openUntil:new Date(Date.now()-1000),probeUntil:null,probeToken:null}});
    const permits=await Promise.allSettled(Array.from({length:10},()=>acquireMlPermit(cfg)));
    const winners=permits.filter((p):p is PromiseFulfilledResult<Awaited<ReturnType<typeof acquireMlPermit>>>=>p.status==="fulfilled");
    assert.equal(winners.length,1);await settleMlPermit(winners[0].value,true,cfg);
    assert.equal((await prisma.simulationCircuit.findUnique({where:{name:"ml"}}))?.state,"closed");
    mode="healthy";const recovered=await post();await untilState(recovered.jobId,"completed");
    console.log("PASS 10 concurrent half-open probes granted exactly one permit; success closed shared breaker; subsequent real ML job succeeded.");

    mode="invalid";const invalid=await post();const invalidDone=await untilState(invalid.jobId,"failed");
    assert.equal(invalidDone.attemptCount,1);assert.equal(invalidDone.errorCode,"ml_invalid");
    console.log("PASS permanent ML 422 failed once without retry or reservation.");

    // Hard-rule cases need no ML even if outage mode holds.
    mode="down";const fraudBefore=calls;const fraud=await post(randomUUID(),{failureCode:"fraud_suspected",amount:100000});
    const f=await untilState(fraud.jobId,"completed");assert.equal(f.result.auditEntry.action_taken,"escalate_human");assert.equal(calls,fraudBefore);
    console.log("PASS hard-rule fraud escalation bypassed unavailable ML.");

    // Database failure after inference: atomic rollback and safe retry.
    mode="healthy";
    await prisma.$executeRawUnsafe("CREATE FUNCTION stage4_test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'injected stage4 reservation failure'; END; $$");
    await prisma.$executeRawUnsafe("CREATE TRIGGER stage4_test_fail BEFORE INSERT ON simulation_budget_reservations FOR EACH ROW EXECUTE FUNCTION stage4_test_fail()");
    const dbFail=await post();
    try{
      await waitFor(async()=> (await get(dbFail.jobId)).attempts?.some((a:any)=>a.errorCode==="database_unavailable"));
      assert.equal(await prisma.paymentEvent.count({where:{transactionId:dbFail.jobId}}),0);
      assert.equal(await prisma.simulationBudgetReservation.count({where:{transactionId:dbFail.jobId}}),0);
    }finally{
      await prisma.$executeRawUnsafe("DROP TRIGGER stage4_test_fail ON simulation_budget_reservations");await prisma.$executeRawUnsafe("DROP FUNCTION stage4_test_fail()");
    }
    const dbDone=await untilState(dbFail.jobId,"completed");assert.ok(dbDone.attemptCount>=2);
    assert.equal(await prisma.simulationBudgetReservation.count({where:{transactionId:dbFail.jobId}}),1);
    console.log("PASS injected reservation-write failure rolled back event and ledger; retry committed exactly one reservation.");

    // Kill all actual worker processes while an attempt is leased; discard all Redis data.
    mode="hold";const interrupted=await post();await untilState(interrupted.jobId,"processing");
    await Promise.all(workers.map(w=>stop(w,"SIGKILL")));workers=[];
    await stop(broker);broker=undefined;
    assert.equal((await get(interrupted.jobId)).status,"processing");
    mode="healthy";await startBroker();await Promise.all([startWorker(),startWorker()]);
    const interruptedDone=await untilState(interrupted.jobId,"completed");
    assert.equal(interruptedDone.attemptCount,2);
    assert.equal(interruptedDone.attempts[0].errorCode,"lease_expired");
    assert.equal(await prisma.simulationBudgetReservation.count({where:{transactionId:interrupted.jobId}}),1);
    console.log("PASS SIGKILL of workers and full Redis loss during processing: lease expired, durable retry completed exactly once.");

    // Explicit stale-fence test: stop workers, manually claim then expire on test DB.
    await Promise.all(workers.map(w=>stop(w)));workers=[];
    const stale=await post(),event=await findSimulationRequest(stale.jobId);assert.ok(event);
    const fence=await claimAttempt(stale.jobId,1,1000);assert.ok(fence);
    const classification=classifySimulationEvent(event);
    const d=await decideAction(event,classification,createMlProbabilityProvider({baseUrl:upstream}));
    const [audit]=await executeBatch([event],[classification],[d]);
    await pause(1100);
    await assert.rejects(persistBudgetedSimulationDecision(event,audit,prisma,fence),/Stale simulation attempt/);
    assert.equal(await prisma.auditLogEntry.count({where:{transactionId:stale.jobId}}),0);
    await Promise.all([startWorker(),startWorker()]);const staleDone=await untilState(stale.jobId,"completed");
    assert.equal(staleDone.attemptCount,2);
    console.log("PASS stale worker cannot commit after lease expiry; replacement attempt commits.");
    const reservations=await prisma.simulationBudgetReservation.findMany(),days=await prisma.simulationBudgetDay.findMany();
    assert.equal(reservations.reduce((sum,r)=>sum+r.costPaise,0),days.reduce((sum,d)=>sum+d.spentPaise,0));
    assert.ok(days.every(d=>d.spentPaise<=d.limitPaise));
    const workflows=await prisma.simulationWorkflow.findMany(),attempts=await prisma.simulationJobAttempt.findMany(),audits=await prisma.auditLogEntry.findMany();
    assert.equal(workflows.filter(w=>w.state==="completed").length,audits.length);
    assert.ok(workflows.every(w=>["completed","failed"].includes(w.state)));
    assert.ok(audits.every(a=>a.executionMode==="simulation"&&a.amountRecovered===0));
    console.log("FINAL COUNTS",JSON.stringify({workflows:workflows.length,completed:audits.length,failed:workflows.filter(w=>w.state==="failed").length,attempts:attempts.length,reservations:reservations.length,spentPaise:days.reduce((sum,d)=>sum+d.spentPaise,0)}));
    console.log("ACTUAL STAGE 4 FAULT INJECTION ACCEPTANCE PASSED");
  }finally{
    await Promise.all(workers.map(w=>stop(w)));await stop(broker);
    proxy.closeAllConnections();server.closeAllConnections();await Promise.all([new Promise<void>(r=>proxy.close(()=>r())),new Promise<void>(r=>server.close(()=>r()))]);
    await prisma.$disconnect();
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
