/** Disposable local load + observability gate. Never targets a real payment system. */
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {once} from "node:events";
import {spawn,ChildProcess,execFile} from "node:child_process";
import {promisify} from "node:util";
import {createServer} from "node:http";
import {connect} from "node:net";
import {performance} from "node:perf_hooks";
import {writeFileSync} from "node:fs";
import {prisma} from "../db/prismaClient";
import {app} from "../server";
import {reliabilityConfig} from "../queue/reliabilityConfig";
import {flushTelemetry,stopTelemetry} from "../observability/telemetry";
const pause=(ms:number)=>new Promise<void>(r=>setTimeout(r,ms));
async function waitFor<T>(fn:()=>Promise<T|null|false>,ms=45000):Promise<T>{
  let last:unknown;const end=Date.now()+ms;
  while(Date.now()<end){try{const v=await fn();if(v)return v;}catch(err){last=err;}await pause(200);}
  throw new Error("Acceptance timeout: "+String(last??"condition not met"));
}
async function stop(p:ChildProcess|undefined,signal:NodeJS.Signals="SIGTERM"){
  if(!p||p.exitCode!==null||p.signalCode!==null)return;
  p.kill(signal);await Promise.race([once(p,"exit"),pause(6000)]);
  if(p.exitCode===null&&p.signalCode===null){p.kill("SIGKILL");await once(p,"exit");}
}
function stats(values:number[]){
  const sorted=[...values].sort((a,b)=>a-b),p=(q:number)=>sorted[Math.ceil(q*sorted.length)-1];
  return {samples:sorted.length,p50_ms:p(.5),p95_ms:p(.95),p99_ms:p(.99),max_ms:sorted.at(-1),mean_ms:sorted.reduce((a,b)=>a+b,0)/sorted.length};
}
async function main(){
  const url=new URL(process.env.DATABASE_URL??"");
  assert.equal(url.hostname,"127.0.0.1");assert.equal(url.port,"55432");assert.equal(url.pathname,"/recovery_stage5_test");assert.equal(url.username,"recovery_test");
  assert.equal(process.env.PHASE2_DISPOSABLE_POSTGRES,"yes");assert.equal(process.env.PHASE2_DISPOSABLE_REDIS,"yes");
  assert.match(process.env.SIMULATION_QUEUE_NAME??"",/^stage5_test_[a-f0-9]+$/);
  const upstream=process.env.ML_SERVICE_URL!;assert.match(upstream,/^http:\/\/127\.0\.0\.1:\d+$/);
  assert.equal(await prisma.simulationWorkflow.count(),0);
  const cfg=reliabilityConfig(),port=Number(new URL(cfg.queue.redisUrl).port);
  const redisBin=process.env.STAGE5_REDIS_BINARY!,redisDir=process.env.STAGE5_REDIS_DIR!;
  const outcomes=process.env.STAGE5_METRICS_JSON!;
  assert.ok(redisBin&&redisDir&&outcomes);
  let broker:ChildProcess|undefined,workers:ChildProcess[]=[];
  let mlDown=false;
  const proxy=createServer(async(req,res)=>{
    try{
      if(mlDown){res.writeHead(503).end("{}");return;}
      if(req.url!=="/health"&&req.url!=="/v1/predict"){res.writeHead(404).end();return;}
      const parts:Buffer[]=[];for await(const p of req)parts.push(Buffer.from(p));
      const upstreamResponse=await fetch(upstream+req.url,{method:req.method,headers:{"content-type":"application/json"},...(req.method==="POST"?{body:Buffer.concat(parts)}:{})});
      res.writeHead(upstreamResponse.status,{"content-type":"application/json"}).end(await upstreamResponse.text());
    }catch{if(!res.destroyed)res.destroy();}
  });
  proxy.listen(0,"127.0.0.1");await once(proxy,"listening");
  process.env.ML_SERVICE_URL="http://127.0.0.1:"+(proxy.address() as any).port;
  const server=app.listen(0,"127.0.0.1");await once(server,"listening");
  const base="http://127.0.0.1:"+(server.address() as any).port;
  const headers={"content-type":"application/json",authorization:"Bearer "+process.env.ADMIN_API_SECRET};
  const brokerReady=()=>new Promise<boolean>(r=>{const c=connect(port,"127.0.0.1");c.setTimeout(250);c.once("connect",()=>{c.destroy();r(true);});c.once("error",()=>r(false));c.once("timeout",()=>{c.destroy();r(false);});});
  async function startBroker(){
    assert.equal(await brokerReady(),false);
    broker=spawn(redisBin,["--bind","127.0.0.1","--protected-mode","yes","--port",String(port),"--dir",redisDir,"--appendonly","no","--save",""],{stdio:["ignore","pipe","pipe"]});
    broker.stdout!.on("data",d=>process.stdout.write(d));broker.stderr!.on("data",d=>process.stderr.write(d));
    await waitFor(brokerReady,10000);
  }
  async function startWorker(){
    const child=spawn(process.execPath,["--import","tsx","backend/queue/reliableWorker.ts"],{env:process.env,stdio:["ignore","pipe","pipe"]});
    workers.push(child);let output="";
    child.stdout!.on("data",d=>{output+=d.toString();process.stdout.write(d);});child.stderr!.on("data",d=>process.stderr.write(d));
    await waitFor(async()=>output.includes("Reliable synthetic worker ready"),15000);
    return child.pid;
  }
  const snap=async(minutes=15)=>{
    const r=await fetch(base+"/api/operations?minutes="+minutes,{headers});
    assert.equal(r.status,200);return await r.json() as any;
  };
  const post=async(key:string,scenario:string)=>{
    const start=performance.now();
    const r=await fetch(base+"/api/simulation-jobs",{method:"POST",headers:{...headers,"Idempotency-Key":key},body:JSON.stringify({failureCode:scenario,amount:100000})});
    const requestId=r.headers.get("x-request-id");const b=await r.json() as any;
    assert.ok([200,202].includes(r.status),JSON.stringify(b));assert.match(requestId??"",/^[0-9a-f-]{36}$/);
    return {jobId:b.jobId,requestId:requestId!,durationMs:performance.now()-start,status:b.status};
  };
  const waitJob=async(id:string,state:string,ms=45000)=>waitFor(async()=>{
    const w=await prisma.simulationWorkflow.findUnique({where:{transactionId:id}});return w?.state===state?w:null;
  },ms);
  try{
    assert.equal((await fetch(base+"/api/operations")).status,401);
    assert.equal((await fetch(base+"/api/operations?minutes=5",{headers})).status,400);
    const initial=await snap();
    assert.equal(initial.services.postgres.status,"ready");assert.equal(initial.services.redis.status,"unavailable");
    assert.equal(initial.brokerCounts,null);assert.equal(initial.durable.activeWorkers,0);assert.equal(initial.overall,"degraded");
    console.log("PASS authenticated operations snapshot; Redis initially down and no worker => degraded, unknown broker counts not zero.");
    await startBroker();const pids=await Promise.all([startWorker(),startWorker()]);assert.notEqual(pids[0],pids[1]);
    const healthy=await waitFor(async()=>{const v=await snap();return v.overall==="healthy"&&v.durable.activeWorkers===2?v:null;});
    assert.equal(healthy.services.ml.status,"ready");assert.equal(healthy.modelVersion,"recovery-probability-v1.0.0");
    console.log("PASS real PostgreSQL, Redis, locked ML health, two independent worker heartbeats.");
    const count=180,clients=16,keys=Array.from({length:count},()=>randomUUID());
    const results=new Array<Awaited<ReturnType<typeof post>>>(count);
    const start=performance.now();let next=0;
    await Promise.all(Array.from({length:clients},async()=>{
      while(true){const i=next++;if(i>=count)return;results[i]=await post(keys[i],i%5===0?"fraud_suspected":"card_declined");}
    }));
    const admittedAt=performance.now();
    assert.equal(new Set(results.map(r=>r.jobId)).size,count);assert.equal(new Set(results.map(r=>r.requestId)).size,count);
    const again=await post(keys[0],"fraud_suspected");assert.equal(again.jobId,results[0].jobId);
    await waitFor(async()=>await prisma.simulationWorkflow.count({where:{state:"completed"}})===count,90000);
    const completedAt=performance.now();
    const tickets=await prisma.simulationWorkflow.findMany();
    assert.equal(tickets.length,count);assert.ok(tickets.every(w=>w.state==="completed"));
    const reservations=await prisma.simulationBudgetReservation.findMany(),days=await prisma.simulationBudgetDay.findMany(),audits=await prisma.auditLogEntry.findMany();
    assert.equal(reservations.reduce((n,r)=>n+r.costPaise,0),days.reduce((n,d)=>n+d.spentPaise,0));assert.ok(days.every(d=>d.spentPaise<=d.limitPaise));
    assert.equal(audits.length,count);assert.ok(audits.every(a=>a.amountRecovered===0&&a.executionMode==="simulation"));
    const observed=await waitFor(async()=>{
      await flushTelemetry();
      const v=await snap();
      const api=v.durable?.latencies.find((l:any)=>l.label==="POST /api/simulation-jobs"),ml=v.durable?.latencies.find((l:any)=>l.kind==="ml");
      return api?.samples>=count+1&&ml?.successes>=count-count/5&&v.durable.workflowLatency.completed_end_to_end?.samples===count?v:null;
    },20000);
    const correlated=await prisma.simulationTelemetry.findFirst({where:{requestId:results[0].requestId,workflowId:results[0].jobId}});
    assert.ok(correlated);
    assert.equal(observed.apiTelemetry.dropped,0);assert.ok(observed.durable.workers.every((w:any)=>w.telemetryDropped===0));
    const summary={load:{unique_jobs:count,clients,worker_processes:2,worker_concurrency:cfg.concurrency,card_decline:144,fraud:36,admission_elapsed_ms:admittedAt-start,completion_elapsed_ms:completedAt-start,completed_per_second:count/((completedAt-start)/1000),client_admission_latency:stats(results.map(r=>r.durationMs)),terminal_failed:0,reservations:reservations.length,budget_spent_paise:days.reduce((n,d)=>n+d.spentPaise,0),actual_amount_recovered_paise:0},
      recorded:{http_admission:observed.durable.latencies.find((l:any)=>l.label==="POST /api/simulation-jobs"),ml:observed.durable.latencies.find((l:any)=>l.kind==="ml"),queue_wait:observed.durable.workflowLatency.queue_wait,completed_end_to_end:observed.durable.workflowLatency.completed_end_to_end,worker_heartbeats:observed.durable.activeWorkers,api_dropped:observed.apiTelemetry.dropped}};
    writeFileSync(outcomes,JSON.stringify(summary,null,2)+"\n");
    console.log("LOAD_RESULT",JSON.stringify(summary));
    console.log("PASS actual load, all jobs accounted for; request/workflow correlation and real latency samples present, ledger consistent.");

    mlDown=true;const failure1=await post(randomUUID(),"card_declined"),failure2=await post(randomUUID(),"card_declined");
    await waitFor(async()=>{const v=await snap();return v.services.ml.status==="unavailable"&&v.durable?.circuit?.state==="open"&&v.overall==="degraded"?v:null;});
    await Promise.all([waitJob(failure1.jobId,"failed"),waitJob(failure2.jobId,"failed")]);
    const open=await waitFor(async()=>{await flushTelemetry();const v=await snap();return v.durable?.breakerEvents?.open>=1&&v.durable?.latencies.some((l:any)=>l.kind==="ml"&&l.failures>0)?v:null;});
    console.log("PASS ML service outage visible in health and measured errors; breaker open transitions",open.durable.breakerEvents.open);
    mlDown=false;const recovered=await post(randomUUID(),"card_declined");await waitJob(recovered.jobId,"completed");
    await waitFor(async()=>{const v=await snap();return v.overall==="healthy"&&v.durable.breakerEvents.closed>=1?v:null;});
    console.log("PASS restored ML service and breaker closure reflected in operations.");

    await stop(broker);broker=undefined;
    const offline=await waitFor(async()=>{const v=await snap();return v.services.redis.status==="unavailable"&&v.brokerCounts===null?v:null;});
    assert.ok(offline.durable);assert.equal(offline.overall,"degraded");
    const queued=await post(randomUUID(),"card_declined");
    await startBroker();await waitJob(queued.jobId,"completed");
    await waitFor(async()=>{const v=await snap();return v.overall==="healthy"?v:null;});
    console.log("PASS real Redis stop showed degraded status and unknown queue counts, durable DB metrics remained visible, restoration recovered admission.");

    await stop(workers[0],"SIGKILL");
    await waitFor(async()=>{const v=await snap();return v.durable?.activeWorkers===1&&v.durable.workers.some((w:any)=>w.liveness==="stale")?v:null;},20000);
    await stop(workers[1]);workers=[];
    await waitFor(async()=>{const v=await snap();return v.durable?.activeWorkers===0&&v.durable.workers.some((w:any)=>w.liveness==="stopped")&&v.overall==="degraded"?v:null;});
    console.log("PASS killed worker marked stale; graceful shutdown marked stopped; no active workers degrades health.");

    // Real PostgreSQL outage only in the runner-owned temporary cluster.
    const pgctl=process.env.STAGE5_PG_CTL,pgdata=process.env.STAGE5_PG_DATA,pglog=process.env.STAGE5_PG_LOG;
    assert.ok(pgctl&&pgdata&&pglog&&pgdata.includes("stage5_local_"));
    const run=promisify(execFile);
    await run(pgctl,["-D",pgdata,"-m","fast","-w","stop"],{timeout:30000});
    try{
      const down=await waitFor(async()=>{const v=await snap();return v.services.postgres.status==="unavailable"&&v.durable===null?v:null;},10000);
      assert.equal(down.overall,"degraded");assert.equal(down.services.redis.status,"ready");assert.equal(down.services.ml.status,"ready");
      console.log("PASS actual PostgreSQL shutdown: API stayed responsive; database metrics unknown, healthy Redis/ML checks independent.");
    }finally{
      await run(pgctl,["-D",pgdata,"-l",pglog,"-o","-h 127.0.0.1 -p 55432 -c unix_socket_directories=''","-w","start"],{timeout:30000,env:{...process.env,PGHOST:"127.0.0.1"}});
    }
    await waitFor(async()=>{const v=await snap();return v.services.postgres.status==="ready"&&v.durable?v:null;},20000);
    console.log("PASS PostgreSQL restart restored durable monitoring snapshot.");
    console.log("ACTUAL STAGE 5 OPERATIONS AND LOAD ACCEPTANCE PASSED");
  }finally{
    await Promise.all(workers.map(w=>stop(w)));await stop(broker);
    proxy.closeAllConnections();server.closeAllConnections();await Promise.all([new Promise<void>(r=>proxy.close(()=>r())),new Promise<void>(r=>server.close(()=>r()))]);
    await stopTelemetry();await prisma.$disconnect();
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;});
