import {performance} from "node:perf_hooks";
import {observe} from "../observability/telemetry";
import {createWorkerHeartbeat,ScanStatus} from "../observability/workerHeartbeat";
import {Queue,Worker} from "bullmq";
import IORedis from "ioredis";
import {ReliabilityConfig} from "./reliabilityConfig";
import {dueWork,reapExpired} from "../db/simulationWorkflow";
import {isSimulationJobId} from "../services/simulationPipeline";
import {processReliableSimulation} from "../services/reliableSimulationPipeline";

export const WAKEUP_NAME="simulation-wakeup-v3";
export type Wakeup={transactionId:string;attempt:number;version:3};
export const wakeupId=(id:string,attempt:number)=>id+"-a"+attempt;
export function parseWakeup(data:unknown,id:unknown,name:unknown):Wakeup{
  if(name!==WAKEUP_NAME||!data||typeof data!=="object"||Array.isArray(data)||
    Object.keys(data).sort().join(",")!=="attempt,transactionId,version")throw new Error("Invalid wakeup");
  const w=data as Wakeup;
  if(w.version!==3||!isSimulationJobId(w.transactionId)||!Number.isInteger(w.attempt)||w.attempt<1||w.attempt>8||id!==wakeupId(w.transactionId,w.attempt))
    throw new Error("Invalid wakeup identity");
  return w;
}
export async function bounded<T>(promise:Promise<T>,ms:number):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{return await Promise.race([promise,new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error("Broker deadline")),ms);})]);}
  finally{if(timer)clearTimeout(timer);}
}
export function createReliableWorker(cfg:ReliabilityConfig){
  const heartbeat=createWorkerHeartbeat(cfg.concurrency);
  const producerRedis=new IORedis(cfg.queue.redisUrl,{maxRetriesPerRequest:1,enableOfflineQueue:false,connectTimeout:1500,commandTimeout:cfg.queue.requestTimeoutMs,retryStrategy:n=>Math.min(n*200,1500)});
  const workerRedis=new IORedis(cfg.queue.redisUrl,{maxRetriesPerRequest:null,connectTimeout:1500,retryStrategy:n=>Math.min(n*200,1500)});
  producerRedis.on("error",()=>{});workerRedis.on("error",()=>{});
  const queue=new Queue<Wakeup>(cfg.queue.queueName,{connection:producerRedis,defaultJobOptions:{attempts:1,removeOnComplete:true,removeOnFail:true}});
  queue.on("error",()=>{});
  const worker=new Worker<Wakeup>(cfg.queue.queueName,async job=>{
    const w=parseWakeup(job.data,job.id,job.name);
    const start=performance.now();
    try{
      const result=await processReliableSimulation(w.transactionId,w.attempt,cfg);
      observe({kind:"attempt",label:"simulation",outcome:result.status,durationMs:performance.now()-start,workflowId:w.transactionId,attempt:w.attempt});
      return result;
    }catch(err){
      observe({kind:"attempt",label:"simulation",outcome:"worker_error",durationMs:performance.now()-start,workflowId:w.transactionId,attempt:w.attempt});
      throw err;
    }
  },{connection:workerRedis,concurrency:cfg.concurrency,maxStalledCount:1});
  worker.on("error",()=>{});worker.on("failed",()=>{});
  let stopped=false,timer:ReturnType<typeof setTimeout>|undefined,running:Promise<void>|undefined;
  async function cycle(){
    let status:ScanStatus="database_error",published=0;
    try{
      await reapExpired(cfg);
      const rows=await dueWork();
      const jobs=rows.filter(w=>w.attemptCount<w.maxAttempts).map(w=>{
        const attempt=w.attemptCount+1;
        return {name:WAKEUP_NAME,data:{version:3 as const,transactionId:w.transactionId,attempt},opts:{jobId:wakeupId(w.transactionId,attempt)}};
      });
      status="broker_error";
      if(jobs.length){
        await bounded(queue.waitUntilReady(),cfg.queue.requestTimeoutMs);
        await bounded(queue.addBulk(jobs),cfg.queue.requestTimeoutMs);
        published=jobs.length;
      }
      status="ok";
    }catch{ /* durable state remains queued/retry_wait; next scan will recover */ }
    finally{heartbeat.recordScan(status,published);}
  }
  function schedule(){
    if(stopped)return;
    running=cycle().finally(()=>{running=undefined;if(!stopped)timer=setTimeout(schedule,cfg.scanMs);});
  }
  schedule();
  return {worker,workerId:heartbeat.workerId,close:async()=>{
    stopped=true;if(timer)clearTimeout(timer);await running;
    try{await worker.close();await queue.close();}finally{producerRedis.disconnect();workerRedis.disconnect();await heartbeat.close();}
  }};
}
