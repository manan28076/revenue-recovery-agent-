import {performance} from "node:perf_hooks";
import {observe} from "../observability/telemetry";
import { Prisma } from "../db/generated/client";
import { prisma } from "../db/prismaClient";
import { claimAttempt,failAttempt } from "../db/simulationWorkflow";
import { acquireMlPermit,settleMlPermit } from "../db/simulationCircuit";
import { findSimulationRequest } from "../db/simulationRequestStore";
import { persistBudgetedSimulationDecision } from "../db/simulationBudget";
import { classifySimulationEvent } from "../agents/classifierAgent";
import { decideAction } from "../agents/strategyAgent";
import { executeBatch } from "../agents/executionAgent";
import { createMlProbabilityProvider,MlProviderError,ProbabilityProvider } from "./mlProbabilityClient";
import { JobFailure,ReliabilityConfig } from "../queue/reliabilityConfig";
import { isSimulationJobId } from "./simulationPipeline";

export function guardedProvider(cfg:ReliabilityConfig,provider:ProbabilityProvider,attempt?:number):ProbabilityProvider{
  return async (...args)=>{
    const workflowId=args[0].transaction_id;
    let permit;
    try{permit=await acquireMlPermit(cfg);}
    catch(err){if(err instanceof JobFailure&&err.code==="circuit_open")observe({kind:"breaker",label:"ml",outcome:"blocked",workflowId,attempt});throw err;}
    const start=performance.now();
    let scores;
    try{scores=await provider(...args);}
    catch(err){
      observe({kind:"ml",label:"predict",outcome:err instanceof MlProviderError&&err.retryable?"unavailable":"invalid",durationMs:performance.now()-start,workflowId,attempt});
      await settleMlPermit(permit,false,cfg);
      if(err instanceof MlProviderError)throw new JobFailure(err.retryable?"ml_unavailable":"ml_invalid",err.retryable);
      throw new JobFailure("ml_invalid",false);
    }
    observe({kind:"ml",label:"predict",outcome:"success",durationMs:performance.now()-start,workflowId,attempt});
    await settleMlPermit(permit,true,cfg);
    return scores;
  };
}
function classifyFailure(err:unknown):JobFailure{
  if(err instanceof JobFailure)return err;
  if(err instanceof Prisma.PrismaClientInitializationError || err instanceof Prisma.PrismaClientKnownRequestError ||
    err instanceof Prisma.PrismaClientUnknownRequestError)return new JobFailure("database_unavailable",true);
  return new JobFailure("internal_error",false);
}
/** No payment actions: wakeups carry only a previously admitted synthetic ID. */
export async function processReliableSimulation(id:string,attempt:number,cfg:ReliabilityConfig,provider?:ProbabilityProvider){
  if(!isSimulationJobId(id)||!Number.isInteger(attempt)||attempt<1||attempt>8)throw new Error("Invalid synthetic wakeup");
  const event=await findSimulationRequest(id);
  if(!event)throw new Error("No durable synthetic admission");
  const fence=await claimAttempt(id,attempt,cfg.leaseMs);
  if(!fence)return {status:"ignored"}; // stale/duplicate wakeup
  try{
    const url=new URL(process.env.ML_SERVICE_URL??"http://127.0.0.1:8001");
    if(!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||url.protocol!=="http:"||url.username||url.password)
      throw new JobFailure("ml_invalid",false);
    const classification=classifySimulationEvent(event);
    const decision=await decideAction(event,classification,guardedProvider(cfg,provider??createMlProbabilityProvider(),attempt),new Date(),true);
    const [audit]=await executeBatch([event],[classification],[decision]);
    if(!audit)throw new Error("Missing simulation audit");
    await persistBudgetedSimulationDecision(event,audit,prisma,fence);
    return {status:"completed"};
  }catch(err){
    const failure=classifyFailure(err);
    // If storing failure itself fails, the lease reaper later accounts for it.
    await failAttempt(fence,failure.code,failure.retryable,failure.waitMs,cfg);
    return {status:"attempt_failed",code:failure.code};
  }
}
