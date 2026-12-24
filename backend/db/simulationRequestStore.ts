import { createHash } from "node:crypto";
import { Prisma, PrismaClient, SimulationRequest } from "./generated/client";
import { prisma } from "./prismaClient";
import { PaymentEvent } from "../types";
import { buildSimulationEvent, normalizeSimulationInput, readExisting, validateSimulationEvent } from "../services/simulationPipeline";
export const validIdempotencyKey=(v:unknown):v is string=>typeof v==="string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
export class IdempotencyConflict extends Error {}
export class InvalidIdempotencyKey extends Error {}
export type RequestDb=Pick<PrismaClient,"simulationRequest">;
function canonical(value:object){
  return JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a],[b])=>a.localeCompare(b))));
}
export function requestHash(input:unknown){
  const normalized=normalizeSimulationInput(input);
  return createHash("sha256").update(canonical({version:1,...normalized})).digest("hex");
}
export function eventFromRequest(row:SimulationRequest):PaymentEvent{
  const event=validateSimulationEvent(row.eventPayload);
  if(event.transaction_id!==row.transactionId)throw new Error("Stored request identity mismatch.");
  return event;
}
function match(row:SimulationRequest,hash:string){
  if(row.requestHash!==hash)throw new IdempotencyConflict("This idempotency key was already used with different input.");
  return eventFromRequest(row);
}
export async function reserveSimulationRequest(key:unknown,input:unknown,db:RequestDb=prisma):Promise<PaymentEvent>{
  if(!validIdempotencyKey(key))throw new InvalidIdempotencyKey("Idempotency-Key must be a lowercase UUID v4.");
  const hash=requestHash(input);
  const old=await db.simulationRequest.findUnique({where:{idempotencyKey:key}});
  if(old)return match(old,hash);
  const event=buildSimulationEvent(input);
  try{
    const row=await db.simulationRequest.create({data:{
      idempotencyKey:key,requestHash:hash,transactionId:event.transaction_id,
      eventPayload:JSON.parse(JSON.stringify(event))
    }});
    return match(row,hash);
  }catch(err){
    if(err instanceof Prisma.PrismaClientKnownRequestError && err.code==="P2002"){
      const winner=await db.simulationRequest.findUnique({where:{idempotencyKey:key}});
      if(winner)return match(winner,hash);
    }
    throw err;
  }
}
export async function findSimulationRequest(id:string,db:RequestDb=prisma):Promise<PaymentEvent|null>{
  const row=await db.simulationRequest.findUnique({where:{transactionId:id}});
  return row?eventFromRequest(row):null;
}
export async function assertAdmittedEvent(event:PaymentEvent,db:RequestDb=prisma){
  const stored=await findSimulationRequest(event.transaction_id,db);
  if(!stored || canonical(stored)!==canonical(event))throw new Error("Job does not match a durable synthetic admission.");
}
export interface RequestPort {
  reserve:(key:unknown,input:unknown)=>Promise<PaymentEvent>;
  find:(id:string)=>Promise<PaymentEvent|null>;
  readResult:(event:PaymentEvent)=>Promise<Awaited<ReturnType<typeof readExisting>>>;
}
export const durableRequests:RequestPort={reserve:reserveSimulationRequest,find:findSimulationRequest,readResult:readExisting};
