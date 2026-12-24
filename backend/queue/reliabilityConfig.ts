import { queueConfig } from "./simulationQueue";
function bounded(env:NodeJS.ProcessEnv,key:string,def:number,min:number,max:number){
  const n=Number(env[key]??def);
  if(!Number.isSafeInteger(n)||n<min||n>max)throw new Error("Invalid "+key);
  return n;
}
export function reliabilityConfig(env:NodeJS.ProcessEnv=process.env){
  const baseMs=bounded(env,"SIMULATION_BACKOFF_BASE_MS",1000,100,30000);
  const capMs=bounded(env,"SIMULATION_BACKOFF_CAP_MS",15000,baseMs,120000);
  const mlTimeout=bounded(env,"ML_TIMEOUT_MS",2500,1,30000);
  const probeMs=bounded(env,"SIMULATION_CIRCUIT_PROBE_MS",40000,mlTimeout+100,120000);
  const leaseMs=bounded(env,"SIMULATION_JOB_LEASE_MS",90000,Math.max(1000,mlTimeout+100),300000);
  return {queue:queueConfig({...env,SIMULATION_QUEUE_NAME:env.SIMULATION_QUEUE_NAME??"recovery-simulation-v3"}),
    baseMs,capMs,leaseMs,
    scanMs:bounded(env,"SIMULATION_RECONCILE_MS",1000,100,10000),
    concurrency:bounded(env,"SIMULATION_WORKER_CONCURRENCY",1,1,8),
    threshold:bounded(env,"SIMULATION_CIRCUIT_THRESHOLD",3,1,20),
    cooldownMs:bounded(env,"SIMULATION_CIRCUIT_COOLDOWN_MS",10000,100,120000),
    probeMs};
}
export type ReliabilityConfig=ReturnType<typeof reliabilityConfig>;
export function retryDelay(attempt:number,base:number,cap:number){
  if(!Number.isSafeInteger(attempt)||attempt<1||attempt>8||base<1||cap<base)throw new Error("Invalid retry policy");
  return Math.min(cap,base*2**(attempt-1));
}
export const ERROR_CODES=["ml_unavailable","ml_invalid","circuit_open","database_unavailable","lease_expired","internal_error","legacy_unresolved"] as const;
export type FailureCode=typeof ERROR_CODES[number];
export class JobFailure extends Error{
  constructor(public readonly code:FailureCode,public readonly retryable:boolean,public readonly waitMs=0){super(code);}
}
