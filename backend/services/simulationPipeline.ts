import { randomUUID } from "node:crypto";
import { Prisma } from "../db/generated/client";
import { AuditLogEntry, FailureCode, PaymentEvent } from "../types";
import { prisma } from "../db/prismaClient";
import { fromStoredAudit } from "../db/auditSnapshot";
import { persistSimulationDecision } from "../db/simulationPersistence";
import { classifySimulationEvent } from "../agents/classifierAgent";
import { decideBatch } from "../agents/strategyAgent";
import { executeBatch } from "../agents/executionAgent";

const amounts: Record<FailureCode, readonly number[]> = {
  checkout_abandoned:[149900,249900,399900,89900,199900],
  insufficient_funds:[450000,750000,1200000,320000],
  card_declined:[185000,299000,540000,149000],
  invoice_overdue:[1500000,2800000,4500000,9500000],
  fraud_suspected:[800000,1500000,2500000,500000],
  mandate_failed:[249900,199900,349900],
  network_error:[249900,199900,349900]
};
const codes = new Set(Object.keys(amounts));
const eventKeys = new Set(["transaction_id","amount","currency","status","failure_code","payment_method","customer_id","attempt_count","checkout_stage","timestamp","is_subscription","days_overdue"]);
export const isSimulationJobId=(value:unknown):value is string=>
  typeof value==="string" && /^sim_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
export class InvalidSimulationContext extends Error {}
const invalid=()=>new InvalidSimulationContext("Invalid or unsupported synthetic payment context.");
const isObject=(v:unknown):v is Record<string,unknown>=>!!v && typeof v==="object" && !Array.isArray(v);
function validAmount(v:unknown):v is number {
  return typeof v==="number" && Number.isSafeInteger(v) && v>=1000 && v<=20_000_000;
}
function scenarioFields(code:FailureCode) {
  return {
    status:code==="invoice_overdue"?"overdue":code==="checkout_abandoned"?"abandoned":"failed",
    payment_method:code==="checkout_abandoned"?"upi":"card",
    checkout_stage:code==="checkout_abandoned"?"payment_selection":"n/a",
    is_subscription:code==="mandate_failed"
  } as const;
}
/** Canonicalize only caller-controlled fields, before generating random context. */
export function normalizeSimulationInput(input:unknown):{failureCode:FailureCode;amount?:number}{
  if(!isObject(input) || Object.keys(input).some(k=>k!=="failureCode" && k!=="amount")) throw invalid();
  const rawCode=input.failureCode===undefined?"checkout_abandoned":input.failureCode;
  if(typeof rawCode!=="string" || !codes.has(rawCode))throw invalid();
  if(input.amount!==undefined&&!validAmount(input.amount))throw invalid();
  return {failureCode:rawCode as FailureCode,...(input.amount===undefined?{}:{amount:input.amount as number})};
}
/** Generate a fully synthetic, immutable job context at submission time. */
export function buildSimulationEvent(input:unknown):PaymentEvent {
  const normalized=normalizeSimulationInput(input);
  const code=normalized.failureCode;
  const choices=amounts[code];
  const amount=normalized.amount===undefined?choices[Math.floor(Math.random()*choices.length)]:normalized.amount;
  if(!validAmount(amount))throw invalid();
  return {
    transaction_id:"sim_"+randomUUID(), amount, currency:"INR", failure_code:code,
    ...scenarioFields(code), customer_id:"cust_sim_"+Math.floor(Math.random()*900+100),
    attempt_count:1, timestamp:new Date().toISOString(),
    ...(code==="invoice_overdue"?{days_overdue:5+Math.floor(Math.random()*45)}:{})
  };
}
/** Revalidate the entire Redis job before allowing the worker to process it.
 * Reject external identifiers, extra fields, real-payment flags and impossible scenario fields.
 */
export function validateSimulationEvent(value:unknown):PaymentEvent {
  if(!isObject(value) || Object.keys(value).some(k=>!eventKeys.has(k)))throw invalid();
  const e=value;
  if(!isSimulationJobId(e.transaction_id) || !validAmount(e.amount) || e.currency!=="INR" ||
    typeof e.failure_code!=="string" || !codes.has(e.failure_code) ||
    typeof e.customer_id!=="string" || !/^cust_sim_[1-9][0-9]{2}$/.test(e.customer_id) ||
    e.attempt_count!==1 || typeof e.timestamp!=="string" ||
    !Number.isFinite(Date.parse(e.timestamp)) || new Date(e.timestamp).toISOString()!==e.timestamp)throw invalid();
  const expected=scenarioFields(e.failure_code as FailureCode);
  for(const [key, val] of Object.entries(expected)) if(e[key]!==val)throw invalid();
  if(e.failure_code==="invoice_overdue"){
    if(typeof e.days_overdue!=="number" || !Number.isInteger(e.days_overdue) || e.days_overdue<5 || e.days_overdue>49)throw invalid();
  }else if(e.days_overdue!==undefined)throw invalid();
  return e as unknown as PaymentEvent;
}

export interface SimulationResult { transactionId:string; auditEntry:AuditLogEntry; }
export interface PipelineDependencies {
  readExisting:(event:PaymentEvent)=>Promise<AuditLogEntry|null>;
  infer:(event:PaymentEvent)=>Promise<AuditLogEntry>;
  persist:(event:PaymentEvent,audit:AuditLogEntry)=>Promise<AuditLogEntry|void>;
}
export async function readExisting(event:PaymentEvent):Promise<AuditLogEntry|null>{
  const row=await prisma.auditLogEntry.findUnique({where:{transactionId:event.transaction_id},include:{paymentEvent:true}});
  if(!row)return null;
  const p=row.paymentEvent;
  if(row.executionMode!=="simulation" || !p || p.isRealRazorpayObject || p.transactionId!==event.transaction_id ||
    p.amount!==event.amount || p.currency!==event.currency || p.status!==event.status ||
    p.failureCode!==event.failure_code || p.paymentMethod!==event.payment_method || p.customerId!==event.customer_id ||
    p.attemptCount!==event.attempt_count || p.checkoutStage!==event.checkout_stage || p.isSubscription!==event.is_subscription ||
    (p.daysOverdue??null)!==(event.days_overdue??null) || p.createdAt.toISOString()!==event.timestamp)
    throw new Error("Stored transaction does not match synthetic job context.");
  return fromStoredAudit(row);
}
const defaultDeps:PipelineDependencies={
  readExisting,
  infer:async event=>{
    const classification=classifySimulationEvent(event);
    const [decision]=await decideBatch([event],[classification]);
    const [audit]=await executeBatch([event],[classification],[decision]);
    if(!audit)throw new Error("Simulation pipeline produced no audit.");
    return audit;
  },
  persist:async(event,audit)=>{await persistSimulationDecision(event,audit);}
};
export async function processSimulation(value:unknown,deps:PipelineDependencies=defaultDeps):Promise<SimulationResult>{
  const event=validateSimulationEvent(value);
  const existing=await deps.readExisting(event);
  if(existing)return {transactionId:event.transaction_id,auditEntry:existing};
  const audit=await deps.infer(event);
  const committedDuringInference=await deps.readExisting(event);
  if(committedDuringInference)return {transactionId:event.transaction_id,auditEntry:committedDuringInference};
  if(audit.transaction_id!==event.transaction_id || audit.execution_mode!=="simulation" ||
      audit.amount_recovered!==0 || audit.recovery_source || audit.recovery_link_id || audit.recovery_link_url)
    throw new Error("Unsafe simulation audit.");
  try{
    const committed=await deps.persist(event,audit);
    return {transactionId:event.transaction_id,auditEntry:committed??audit};
  }catch(err){
    // A stalled/replayed job may already have committed; use stored decision only if identical context.
    // The database unique event key prevents multiple committed effects.
    if(err instanceof Prisma.PrismaClientKnownRequestError && err.code==="P2002"){
      const prior=await deps.readExisting(event);
      if(prior)return {transactionId:event.transaction_id,auditEntry:prior};
    }
    throw err;
  }
}
