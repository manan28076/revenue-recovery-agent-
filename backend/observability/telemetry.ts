import {randomUUID} from "node:crypto";
import { performance } from "node:perf_hooks";
import {Prisma} from "../db/generated/client";
import {prisma} from "../db/prismaClient";
import type {Request,Response,NextFunction} from "express";

export const HTTP_LABELS=["POST /api/simulation-jobs","GET /api/simulation-jobs/:id","GET /api/simulation-jobs/failed","GET /api/simulation-jobs/health","GET /api/report","GET /api/model-evidence","GET /api/model-explanation/:transactionId","GET /api/audit-log","GET /api/baseline-report","GET /api/eval-metrics","POST /api/simulate-webhook-event","POST /api/simulate-webhook-pay","POST /api/override","POST /api/simulate-failure","POST /api/ask","other"] as const;
const httpLabels=new Set<string>(HTTP_LABELS);
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const outcomes:Record<string,Set<string>>={
  http:new Set(["success","client_error","server_error","aborted"]),
  ml:new Set(["success","unavailable","invalid"]),
  breaker:new Set(["open","half_open","closed","blocked"]),
  attempt:new Set(["completed","attempt_failed","ignored","worker_error"])
};
export type EventInput={kind:"http"|"ml"|"breaker"|"attempt";label:string;outcome:string;durationMs?:number;statusCode?:number;requestId?:string;workflowId?:string;attempt?:number;};
export function safeEvent(e:EventInput):Prisma.SimulationTelemetryCreateManyInput|null{
  if(!outcomes[e.kind]?.has(e.outcome))return null;
  if(e.kind==="http"? !httpLabels.has(e.label):e.label!==({ml:"predict",breaker:"ml",attempt:"simulation"} as any)[e.kind])return null;
  if(e.durationMs!==undefined&&(!Number.isFinite(e.durationMs)||e.durationMs<0||e.durationMs>86400000))return null;
  if(e.statusCode!==undefined&&(!Number.isInteger(e.statusCode)||e.statusCode<100||e.statusCode>599))return null;
  if(e.attempt!==undefined&&(!Number.isInteger(e.attempt)||e.attempt<1||e.attempt>8))return null;
  return {observedAt:new Date(),kind:e.kind,label:e.label,outcome:e.outcome,
    durationMs:e.durationMs===undefined?undefined:Math.round(e.durationMs*100)/100,statusCode:e.statusCode,
    requestId:typeof e.requestId==="string"&&uuid.test(e.requestId)?e.requestId:undefined,
    workflowId:typeof e.workflowId==="string"&&e.workflowId.startsWith("sim_")&&uuid.test(e.workflowId.slice(4))?e.workflowId:undefined,
    attempt:e.attempt};
}
export function routeLabel(method:string,path:string){
  const exact=method+" "+path;
  if(httpLabels.has(exact))return exact;
  if(method==="GET"&&/^\/api\/simulation-jobs\/sim_[0-9a-f-]{36}$/.test(path))return "GET /api/simulation-jobs/:id";
  if(method==="GET"&&/^\/api\/model-explanation\/sim_[0-9a-f-]{36}$/.test(path))return "GET /api/model-explanation/:transactionId";
  return "other";
}
const MAX_PENDING=2048,BATCH=100;
let buffer:Prisma.SimulationTelemetryCreateManyInput[]=[];
let dropped=0,timer:ReturnType<typeof setInterval>|undefined,inFlight:Promise<void>|undefined,lastPrune=0;
function disabled(){
  return process.env.SIMULATION_TELEMETRY_DISABLED==="true"||process.env.SIMULATION_LEGACY_QUEUE_FIXTURE_MODE==="true"||process.env.SIMULATION_LEGACY_FIXTURE_MODE==="true";
}
export function telemetryStats(){return {pending:buffer.length,dropped,inFlight:!!inFlight};}
function jsonLog(record:object){console.log(JSON.stringify(record));}
export function observe(e:EventInput){
  if(disabled())return;
  const s=safeEvent(e);if(!s)return;
  jsonLog({level:s.outcome==="server_error"||s.outcome==="attempt_failed"||s.outcome==="unavailable"?"warn":"info",event:"simulation_"+s.kind,...s});
  if(buffer.length>=MAX_PENDING){dropped++;return;}
  buffer.push(s);
  if(!timer){timer=setInterval(()=>void flushTelemetry(),500);timer.unref();}
}
export function flushTelemetry():Promise<void>{
  if(inFlight)return inFlight;
  if(!buffer.length)return Promise.resolve();
  const batch=buffer.splice(0,BATCH);
  inFlight=(async()=>{
    try{
      await prisma.simulationTelemetry.createMany({data:batch});
      // Best-effort pruning, bounded to avoid blocking normal workloads.
      if(Date.now()-lastPrune>60000){
        lastPrune=Date.now();
        await prisma.$executeRaw`DELETE FROM simulation_telemetry WHERE id IN (SELECT id FROM simulation_telemetry WHERE observed_at < (clock_timestamp() AT TIME ZONE 'UTC') - interval '7 days' LIMIT 5000)`.catch(()=>{});
      }
    }catch{
      dropped+=batch.length;jsonLog({event:"simulation_telemetry_dropped",level:"warn",count:batch.length,totalDropped:dropped});
    }
  })().finally(()=>{inFlight=undefined;});
  return inFlight;
}
export async function stopTelemetry(){
  if(timer){clearInterval(timer);timer=undefined;}
  await inFlight;
  while(buffer.length)await flushTelemetry();
}
export function requestTelemetry(req:Request,res:Response,next:NextFunction){
  const requestId=randomUUID();
  res.setHeader("X-Request-Id",requestId);
  if(disabled()||!req.path.startsWith("/api/")||req.path==="/api/operations"){next();return;}
  const started=performance.now(),label=routeLabel(req.method,req.path);
  let done=false;
  const finish=(aborted:boolean)=>{
    if(done)return;done=true;
    const status=res.statusCode;
    observe({kind:"http",label,outcome:aborted?"aborted":status>=500?"server_error":status>=400?"client_error":"success",durationMs:performance.now()-started,
      statusCode:aborted?undefined:status,requestId,workflowId:res.locals.workflowId});
  };
  res.once("finish",()=>finish(false));
  res.once("close",()=>finish(!res.writableFinished));
  next();
}
