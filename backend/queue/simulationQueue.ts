import { Queue, Worker, Job } from "bullmq";
import IORedis from "ioredis";
import {isRenderDemo,validateRenderRedisUrl} from "../security/localSecurity";
import { PaymentEvent } from "../types";
import { isSimulationJobId, SimulationResult, validateSimulationEvent } from "../services/simulationPipeline";

import { processQueuedSimulation } from "../services/queuedSimulationPipeline";

export const SIMULATION_JOB_NAME="recover-synthetic-v1" as const;
export type SimulationPayload={version:1;event:PaymentEvent};
export type SimulationJobStatus="queued"|"processing"|"completed"|"failed";
export type JobState={jobId:string;transactionId:string;status:SimulationJobStatus;result?:SimulationResult;error?:string};
export type SimulationQueuePort={enqueue(event:PaymentEvent):Promise<void>;status(id:string):Promise<JobState|null>};
export interface QueueConfig { redisUrl:string; queueName:string; requestTimeoutMs:number; }

export function queueConfig(env:NodeJS.ProcessEnv=process.env):QueueConfig{
  const redisUrl=env.SIMULATION_REDIS_URL??"redis://127.0.0.1:6379/0";
  const url=new URL(redisUrl);
  // Cloud mode is explicit and restricted to a dedicated authenticated internal Render broker.
  if(isRenderDemo(env))validateRenderRedisUrl(env);
  else if(url.protocol!=="redis:" || !["127.0.0.1","localhost","[::1]"].includes(url.hostname) ||
    url.search || url.hash || !/^\/(?:[0-9]|1[0-5])?$/.test(url.pathname||"/"))
    throw new Error("Simulation Redis must be a local loopback redis:// URL.");
  const queueName=env.SIMULATION_QUEUE_NAME??"recovery-simulation-v2";
  if(!/^[A-Za-z0-9_-]{1,64}$/.test(queueName))throw new Error("Invalid simulation queue name.");
  const requestTimeoutMs=Number(env.SIMULATION_QUEUE_TIMEOUT_MS??3000);
  if(!Number.isInteger(requestTimeoutMs)||requestTimeoutMs<500||requestTimeoutMs>10000)
    throw new Error("Invalid queue timeout.");
  return {redisUrl,queueName,requestTimeoutMs};
}
async function deadline<T>(promise:Promise<T>,ms:number):Promise<T>{
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    return await Promise.race([promise,new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>reject(new Error("Queue request timed out; submission may be unconfirmed.")),ms);
    })]);
  }finally{if(timer)clearTimeout(timer);}
}
export function parseSimulationPayload(data:unknown,id:string|undefined,name:string):PaymentEvent{
  if(name!==SIMULATION_JOB_NAME || !data || typeof data!=="object" || Array.isArray(data) ||
    Object.keys(data).sort().join(",")!=="event,version" || (data as any).version!==1)
    throw new Error("Unsupported synthetic job payload.");
  const event=validateSimulationEvent((data as SimulationPayload).event);
  if(id!==event.transaction_id)throw new Error("Synthetic job identity mismatch.");
  return event;
}
export class BullSimulationQueue implements SimulationQueuePort{
  private readonly client:IORedis;
  private readonly queue:Queue<SimulationPayload,SimulationResult,typeof SIMULATION_JOB_NAME>;
  constructor(private readonly config:QueueConfig){
    // API clients fail fast rather than hold an HTTP request while Redis reconnects.
    this.client=new IORedis(config.redisUrl,{
      maxRetriesPerRequest:1,enableOfflineQueue:false,connectTimeout:1500,
      commandTimeout:config.requestTimeoutMs,retryStrategy:n=>Math.min(n*200,1500)
    });
    this.client.on("error",()=>{}); // queue errors are reported without secrets
    this.queue=new Queue(config.queueName,{connection:this.client,defaultJobOptions:{
      attempts:1,
      removeOnComplete:{age:3600,count:1000},
      removeOnFail:{age:86400,count:1000}
    }});
    this.queue.on("error",()=>{});
  }
  async enqueue(value:PaymentEvent){
    const event=validateSimulationEvent(value);
    await deadline(this.queue.waitUntilReady(),this.config.requestTimeoutMs);
    await deadline(this.queue.add(SIMULATION_JOB_NAME,{version:1,event},{jobId:event.transaction_id}),this.config.requestTimeoutMs);
  }
  async status(id:string):Promise<JobState|null>{
    if(!isSimulationJobId(id))return null;
    await deadline(this.queue.waitUntilReady(),this.config.requestTimeoutMs);
    const job=await deadline(this.queue.getJob(id),this.config.requestTimeoutMs);
    if(!job)return null;
    const state=await deadline(job.getState(),this.config.requestTimeoutMs);
    const base={jobId:id,transactionId:id};
    if(state==="completed"){
      // The job object may have been fetched just before it completed.
      // Re-read the terminal snapshot rather than trusting stale returnvalue.
      const terminal=job.returnvalue?job:await deadline(this.queue.getJob(id),this.config.requestTimeoutMs);
      if(!terminal)return null;
      if(!terminal.returnvalue || terminal.returnvalue.transactionId!==id || terminal.returnvalue.auditEntry?.execution_mode!=="simulation")
        throw new Error("Missing or invalid simulation result.");
      return {...base,status:"completed",result:terminal.returnvalue};
    }
    if(state==="failed")return {...base,status:"failed",error:"Simulation could not be processed. No external payment action was performed."};
    if(state==="active")return {...base,status:"processing"};
    if(["waiting","delayed","prioritized","waiting-children"].includes(state))return {...base,status:"queued"};
    return null;
  }
  async close(){
    try{await this.queue.close();}
    finally{this.client.disconnect();}
  }
}
export function createSimulationWorker(config:QueueConfig,processor:(event:PaymentEvent)=>Promise<SimulationResult>=processQueuedSimulation, concurrency=1){
  if(!Number.isInteger(concurrency)||concurrency<1||concurrency>8)throw new Error("Invalid simulation worker concurrency.");
  // BullMQ requires unlimited Redis reconnect retries for blocking worker clients.
  const connection=new IORedis(config.redisUrl,{maxRetriesPerRequest:null,connectTimeout:1500,retryStrategy:n=>Math.min(n*200,1500)});
  connection.on("error",()=>{});
  const worker=new Worker<SimulationPayload,SimulationResult,typeof SIMULATION_JOB_NAME>(
    config.queueName,async(job:Job<SimulationPayload,SimulationResult,typeof SIMULATION_JOB_NAME>)=>{
      const event=parseSimulationPayload(job.data,job.id,job.name);
      const result=await processor(event);
      if(result.transactionId!==event.transaction_id || result.auditEntry.transaction_id!==event.transaction_id ||
        result.auditEntry.execution_mode!=="simulation")throw new Error("Worker returned invalid synthetic result.");
      return result;
    },{
      connection,concurrency,
      // BullMQ may redeliver stalled work once. Worker reuses committed audit on replay.
      // Full retry/backoff/circuit-breaker policy is Stage 4; persisted budgets are reserved atomically.
      maxStalledCount:1
    });
  worker.on("error",()=>{});
  return {worker,close:async()=>{try{await worker.close();}finally{connection.disconnect();}}};
}
let singleton:BullSimulationQueue|undefined;
export function getSimulationQueue():BullSimulationQueue{
  if(process.env.SIMULATION_QUEUE_ENABLED!=="true")throw new Error("Simulation queue disabled.");
  return singleton??=new BullSimulationQueue(queueConfig());
}
export async function closeSimulationQueue(){
  if(singleton){const prev=singleton;singleton=undefined;await prev.close();}
}
