import {observe} from "../observability/telemetry";
import {randomUUID} from "node:crypto";
import { Prisma } from "./generated/client";
import { prisma } from "./prismaClient";
import { dbNow } from "./simulationWorkflow";
import { JobFailure, ReliabilityConfig } from "../queue/reliabilityConfig";
type Tx=Prisma.TransactionClient;
type Permit={generation:number;probeToken:string|null;};
async function locked(tx:Tx){
  await tx.$queryRaw`SELECT name FROM simulation_circuits WHERE name='ml' FOR UPDATE`;
  const row=await tx.simulationCircuit.findUnique({where:{name:"ml"}});
  if(!row)throw new Error("Missing simulation circuit");
  return row;
}
// One durable half-open probe across all worker processes. Generation fences
// stale closed-state calls that were already in flight when a breaker opened.
export async function acquireMlPermit(cfg:ReliabilityConfig):Promise<Permit>{
  const permit=await prisma.$transaction(async tx=>{
    const c=await locked(tx),now=await dbNow(tx);
    if(c.state==="closed")return {generation:c.generation,probeToken:null};
    if(c.state==="open"&&c.openUntil&&c.openUntil>now)
      throw new JobFailure("circuit_open",true,c.openUntil.getTime()-now.getTime());
    if(c.state==="half_open"&&c.probeUntil&&c.probeUntil>now)
      throw new JobFailure("circuit_open",true,Math.min(cfg.cooldownMs,c.probeUntil.getTime()-now.getTime()));
    const token=randomUUID(),generation=c.generation+1;
    await tx.simulationCircuit.update({where:{name:"ml"},data:{state:"half_open",generation,openUntil:null,probeToken:token,probeUntil:new Date(now.getTime()+cfg.probeMs)}});
    return {generation,probeToken:token};
  });
  if(permit.probeToken)observe({kind:"breaker",label:"ml",outcome:"half_open"});
  return permit;
}
export async function settleMlPermit(permit:Permit,success:boolean,cfg:ReliabilityConfig){
  const transition=await prisma.$transaction(async tx=>{
    const c=await locked(tx),now=await dbNow(tx);
    if(c.generation!==permit.generation)return;
    if(permit.probeToken?(c.state!=="half_open"||c.probeToken!==permit.probeToken):(c.state!=="closed"))return;
    if(success){
      await tx.simulationCircuit.update({where:{name:"ml"},data:{state:"closed",failures:0,openUntil:null,probeToken:null,probeUntil:null}});
      return c.state==="half_open"?"closed":undefined;
    }else{
      const failures=c.failures+1;
      if(c.state==="half_open"||failures>=cfg.threshold){
        await tx.simulationCircuit.update({where:{name:"ml"},data:{state:"open",failures,generation:c.generation+1,openUntil:new Date(now.getTime()+cfg.cooldownMs),probeToken:null,probeUntil:null}});
        return "open";
      }else await tx.simulationCircuit.update({where:{name:"ml"},data:{failures}});
    }
  });
  if(transition)observe({kind:"breaker",label:"ml",outcome:transition});
}
