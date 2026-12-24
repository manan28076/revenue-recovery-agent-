import { Prisma, SimulationWorkflow } from "./generated/client";
import { randomUUID } from "node:crypto";
import { prisma } from "./prismaClient";
import { FailureCode, ReliabilityConfig, retryDelay } from "../queue/reliabilityConfig";

type Tx=Prisma.TransactionClient;
export type Fence={transactionId:string;attempt:number;token:string;};
export async function dbNow(tx:Pick<Tx,"$queryRaw">):Promise<Date>{
  const [row]=await tx.$queryRaw<{ts:Date}[]>`SELECT clock_timestamp() AT TIME ZONE 'UTC' AS ts`;
  return row.ts;
}
async function lock(tx:Tx,id:string){
  const rows=await tx.$queryRaw<{transaction_id:string}[]>`SELECT transaction_id FROM simulation_workflows WHERE transaction_id=${id} FOR UPDATE`;
  return rows.length?tx.simulationWorkflow.findUnique({where:{transactionId:id}}):null;
}
export async function claimAttempt(id:string,attempt:number,leaseMs:number):Promise<Fence|null>{
  return prisma.$transaction(async tx=>{
    const w=await lock(tx,id);const now=await dbNow(tx);
    if(!w||!["queued","retry_wait"].includes(w.state)||w.availableAt>now||w.attemptCount>=w.maxAttempts||attempt!==w.attemptCount+1)return null;
    const token=randomUUID();
    await tx.simulationWorkflow.update({where:{transactionId:id},data:{state:"processing",attemptCount:attempt,leaseToken:token,leaseUntil:new Date(now.getTime()+leaseMs),updatedAt:now}});
    await tx.simulationJobAttempt.create({data:{transactionId:id,attemptNumber:attempt,state:"processing",startedAt:now}});
    return {transactionId:id,attempt,token};
  });
}
export async function checkFence(tx:Tx,f:Fence){
  const w=await lock(tx,f.transactionId),now=await dbNow(tx);
  if(!w||w.state!=="processing"||w.attemptCount!==f.attempt||w.leaseToken!==f.token||!w.leaseUntil||w.leaseUntil<=now)
    throw new Error("Stale simulation attempt");
}
export async function finishFencedAttempt(tx:Tx,f:Fence){
  const now=await dbNow(tx);
  await tx.simulationJobAttempt.update({where:{transactionId_attemptNumber:{transactionId:f.transactionId,attemptNumber:f.attempt}},data:{state:"succeeded",finishedAt:now}});
  await tx.simulationWorkflow.update({where:{transactionId:f.transactionId},data:{state:"completed",leaseToken:null,leaseUntil:null,lastError:null,updatedAt:now}});
}
async function failLocked(tx:Tx,w:SimulationWorkflow,code:FailureCode,retryable:boolean,waitMs:number,cfg:ReliabilityConfig,now:Date){
  const retry=retryable&&w.attemptCount<w.maxAttempts;
  const delay=Math.max(retryDelay(w.attemptCount,cfg.baseMs,cfg.capMs),waitMs);
  await tx.simulationJobAttempt.update({where:{transactionId_attemptNumber:{transactionId:w.transactionId,attemptNumber:w.attemptCount}},data:{state:"failed",errorCode:code,finishedAt:now}});
  await tx.simulationWorkflow.update({where:{transactionId:w.transactionId},data:{state:retry?"retry_wait":"failed",leaseToken:null,leaseUntil:null,lastError:code,availableAt:new Date(now.getTime()+(retry?delay:0)),updatedAt:now}});
}
export async function failAttempt(f:Fence,code:FailureCode,retryable:boolean,waitMs:number,cfg:ReliabilityConfig){
  await prisma.$transaction(async tx=>{
    const w=await lock(tx,f.transactionId),now=await dbNow(tx);
    if(w?.state==="processing"&&w.leaseToken===f.token&&w.attemptCount===f.attempt&&w.leaseUntil&&w.leaseUntil>now)
      await failLocked(tx,w,code,retryable,waitMs,cfg,now);
  });
}
export async function reapExpired(cfg:ReliabilityConfig){
  const now=await dbNow(prisma);
  const rows=await prisma.simulationWorkflow.findMany({where:{state:"processing",leaseUntil:{lte:now}},take:50,orderBy:{leaseUntil:"asc"}});
  for(const row of rows)await prisma.$transaction(async tx=>{
    const w=await lock(tx,row.transactionId),at=await dbNow(tx);
    if(w?.state==="processing"&&w.leaseUntil&&w.leaseUntil<=at)
      await failLocked(tx,w,"lease_expired",true,0,cfg,at);
  });
}
export async function dueWork(){
  const now=await dbNow(prisma);
  return prisma.simulationWorkflow.findMany({where:{state:{in:["queued","retry_wait"]},availableAt:{lte:now}},take:100,orderBy:[{availableAt:"asc"},{transactionId:"asc"}],select:{transactionId:true,attemptCount:true,maxAttempts:true}});
}
