import {performance} from "node:perf_hooks";
import {Queue} from "bullmq";
import IORedis from "ioredis";
import {prisma} from "../db/prismaClient";
import {dbNow} from "../db/simulationWorkflow";
import {reliabilityConfig} from "../queue/reliabilityConfig";
import {MODEL_VERSION,MODEL_SHA256} from "../services/mlProbabilityClient";
import {telemetryStats} from "./telemetry";
import {workerLiveness,HEARTBEAT_STALE_MS} from "./workerHeartbeat";

export const HEALTH_TIMEOUT_MS=1800;
type ServiceHealth={status:"ready"|"unavailable"|"mismatch";latencyMs:number;};
type Latency={samples:number;meanMs:number|null;p50Ms:number|null;p95Ms:number|null;maxMs:number|null};
type GroupLatency=Latency&{kind:string;label:string;successes:number;failures:number};
function rounded(n:number){return Math.round(n*100)/100;}
export async function deadline<T>(p:Promise<T>,ms=HEALTH_TIMEOUT_MS):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([p,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("Health deadline")),ms);})]);}
  finally{if(timer)clearTimeout(timer);}
}
// Measure elapsed *after* the dependency settles, not just promise creation.
async function measured<T>(work:()=>Promise<T>):Promise<{health:ServiceHealth;data:T|null}>{
  const start=performance.now();
  try{const data=await deadline(work());return {health:{status:"ready",latencyMs:rounded(performance.now()-start)},data};}
  catch{return {health:{status:"unavailable",latencyMs:rounded(performance.now()-start)},data:null};}
}
export async function readDurableMetrics(minutes:number){
  const now=await dbNow(prisma),cutoff=new Date(now.getTime()-minutes*60000),staleCutoff=new Date(now.getTime()-HEARTBEAT_STALE_MS);
  const [states,due,attempts,groups,breakerEvents,workers,activeWorkers,circuit,workflowLatency]=await Promise.all([
    prisma.simulationWorkflow.groupBy({by:["state"],_count:{_all:true}}),
    prisma.$queryRaw<{count:number;oldestDueMs:number|null}[]>`
      SELECT COUNT(*)::int AS count, (EXTRACT(EPOCH FROM (${now}::timestamp - MIN(available_at)))*1000)::float8 AS "oldestDueMs"
      FROM simulation_workflows WHERE state IN ('queued','retry_wait') AND available_at<=${now}`,
    prisma.simulationJobAttempt.groupBy({by:["state","errorCode"],where:{startedAt:{gte:cutoff}},_count:{_all:true}}),
    prisma.$queryRaw<GroupLatency[]>`
      SELECT kind,label,COUNT(*)::int AS samples,
      COUNT(*) FILTER(WHERE outcome IN ('success','completed'))::int AS successes,
      COUNT(*) FILTER(WHERE outcome NOT IN ('success','completed','ignored'))::int AS failures,
      AVG(duration_ms)::float8 AS "meanMs",percentile_cont(0.5) WITHIN GROUP(ORDER BY duration_ms)::float8 AS "p50Ms",
      percentile_cont(0.95) WITHIN GROUP(ORDER BY duration_ms)::float8 AS "p95Ms",MAX(duration_ms)::float8 AS "maxMs"
      FROM simulation_telemetry WHERE observed_at>=${cutoff} AND kind IN ('http','ml','attempt')
      GROUP BY kind,label ORDER BY kind,label`,
    prisma.simulationTelemetry.groupBy({by:["outcome"],where:{kind:"breaker",observedAt:{gte:cutoff}},_count:{_all:true}}),
    prisma.simulationWorkerHeartbeat.findMany({take:50,orderBy:{lastSeenAt:"desc"}}),
    prisma.simulationWorkerHeartbeat.count({where:{lastSeenAt:{gte:staleCutoff},stoppedAt:null}}),
    prisma.simulationCircuit.findUnique({where:{name:"ml"},select:{state:true,failures:true,openUntil:true,probeUntil:true}}),
    prisma.$queryRaw<(Latency&{metric:string})[]>`
      WITH durations AS (
        SELECT 'queue_wait' AS metric,GREATEST(0,EXTRACT(EPOCH FROM (a.started_at-r.created_at))*1000)::float8 AS duration
        FROM simulation_job_attempts a JOIN simulation_requests r USING(transaction_id)
        WHERE a.attempt_number=1 AND a.started_at>=${cutoff}
        UNION ALL
        SELECT 'completed_end_to_end',GREATEST(0,EXTRACT(EPOCH FROM (w.updated_at-r.created_at))*1000)::float8
        FROM simulation_workflows w JOIN simulation_requests r USING(transaction_id)
        WHERE w.state='completed' AND w.attempt_count>0 AND w.updated_at>=${cutoff}
      ) SELECT metric,COUNT(*)::int AS samples,AVG(duration)::float8 AS "meanMs",
        percentile_cont(0.5) WITHIN GROUP(ORDER BY duration)::float8 AS "p50Ms",
        percentile_cont(0.95) WITHIN GROUP(ORDER BY duration)::float8 AS "p95Ms",MAX(duration)::float8 AS "maxMs"
        FROM durations GROUP BY metric`
  ]);
  return {asOf:now,windowMinutes:minutes,workflowCounts:Object.fromEntries(["queued","processing","retry_wait","completed","failed"].map(state=>[state,states.find(s=>s.state===state)?._count._all??0])),
    due:due[0],attemptCounts:attempts.map(a=>({state:a.state,errorCode:a.errorCode,count:a._count._all})),latencies:groups,
    workflowLatency:Object.fromEntries(workflowLatency.map(({metric,...stats})=>[metric,stats])),
    breakerEvents:Object.fromEntries(breakerEvents.map(a=>[a.outcome,a._count._all])),circuit,
    workers:workers.map(w=>({...w,liveness:workerLiveness(w.lastSeenAt,w.stoppedAt,now)})),activeWorkers,workerListLimit:50,heartbeatStaleMs:HEARTBEAT_STALE_MS};
}
async function brokerProbe(){
  const cfg=reliabilityConfig();
  const client=new IORedis(cfg.queue.redisUrl,{lazyConnect:true,maxRetriesPerRequest:0,enableOfflineQueue:false,connectTimeout:1000,commandTimeout:1000,retryStrategy:()=>null});
  client.on("error",()=>{});
  let q:Queue|undefined;
  try{
    await deadline(client.connect(),1200);
    if(await deadline(client.ping(),1000)!=="PONG")throw new Error("Broker ping failed");
    q=new Queue(cfg.queue.queueName,{connection:client});q.on("error",()=>{});
    return await deadline(q.getJobCounts("waiting","active","delayed","failed","completed"),1000);
  }finally{
    if(q)void q.close().catch(()=>{});
    client.disconnect();
  }
}
async function mlProbe(){
  const url=new URL(process.env.ML_SERVICE_URL??"http://127.0.0.1:8001");
  if(!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||url.protocol!=="http:"||url.username||url.password)throw new Error("Invalid local ML endpoint");
  const res=await fetch(new URL("/health",url),{signal:AbortSignal.timeout(1400),redirect:"error"});
  if(!res.ok)throw new Error("ML health unavailable");
  const data=await res.json() as any;
  const matches=data.status==="ready"&&data.mode==="simulation"&&data.data_source==="synthetic"&&data.model_version===MODEL_VERSION&&data.artifact_sha256===MODEL_SHA256;
  return {matches,modelVersion:matches?MODEL_VERSION:null};
}
export async function collectOperations(minutes:number){
  const [db,redis,ml]=await Promise.all([measured(()=>readDurableMetrics(minutes)),measured(brokerProbe),measured(mlProbe)]);
  const mlHealth={...ml.health,status:(ml.data&&!ml.data.matches?"mismatch":ml.health.status) as ServiceHealth["status"]};
  const hasScanningWorker=db.data?.workers.some(w=>w.liveness==="active"&&w.lastScanStatus==="ok"&&w.lastScanAt&&db.data!.asOf.getTime()-w.lastScanAt.getTime()<=2*HEARTBEAT_STALE_MS);
  const ready=db.health.status==="ready"&&redis.health.status==="ready"&&mlHealth.status==="ready"&&!!db.data?.activeWorkers&&hasScanningWorker&&db.data?.circuit?.state==="closed"&&process.env.SIMULATION_QUEUE_ENABLED==="true";
  return {observedAt:new Date(),windowMinutes:minutes,overall:ready?"healthy":"degraded",
    services:{api:{status:"ready"},postgres:db.health,redis:redis.health,ml:mlHealth},
    queueEnabled:process.env.SIMULATION_QUEUE_ENABLED==="true",brokerCounts:redis.data,modelVersion:ml.data?.modelVersion??null,durable:db.data,apiTelemetry:telemetryStats()};
}
type Snapshot=Awaited<ReturnType<typeof collectOperations>>;
const pending=new Map<number,Promise<Snapshot>>(),cache=new Map<number,{at:number;value:Snapshot}>();
export function operationsSnapshot(minutes:number):Promise<Snapshot>{
  const existing=pending.get(minutes);if(existing)return existing;
  const cached=cache.get(minutes);if(cached&&Date.now()-cached.at<1000)return Promise.resolve(cached.value);
  const promise=collectOperations(minutes).then(value=>{cache.set(minutes,{at:Date.now(),value});return value;}).finally(()=>{pending.delete(minutes);});
  pending.set(minutes,promise);return promise;
}
