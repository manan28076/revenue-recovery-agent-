import { Prisma, PrismaClient } from "./generated/client";
import { AuditLogEntry, PaymentEvent } from "../types";
import { prisma } from "./prismaClient";
import { auditCreateFields, fromStoredAudit } from "./auditSnapshot";
import { ACTION_CONTRACT, MODEL_SHA256, MODEL_VERSION } from "../services/mlProbabilityClient";
import { MAX_DAILY_INTERVENTION_SPEND } from "../agents/recoveryPolicy";
import { Fence, checkFence, finishFencedAttempt } from "./simulationWorkflow";
type Tx=Prisma.TransactionClient;
type Store=Pick<PrismaClient,"$transaction">;

export function proposalCost(event:PaymentEvent,a:AuditLogEntry):number{
  if(a.transaction_id!==event.transaction_id || a.execution_mode!=="simulation" ||
    a.amount_recovered!==0 || a.recovery_source || a.recovery_link_id || a.recovery_link_url)
    throw new Error("Unsafe new simulation audit.");
  if(!Object.prototype.hasOwnProperty.call(ACTION_CONTRACT,a.action_taken)){
    if(!["no_action","escalate_human"].includes(a.action_taken)||!["skipped","escalated"].includes(a.outcome)||
      a.predicted_recovery_amount!==0 || (a.intervention_cost??0)!==0)
      throw new Error("Invalid no-action proposal.");
    return 0;
  }
  const action=a.action_taken as keyof typeof ACTION_CONTRACT;
  const contract=ACTION_CONTRACT[action],s=a.probability_evidence,c=s?.candidates.find(v=>v.action===action);
  if(a.outcome!=="pending" || !c || s?.source!=="ml_synthetic" || s.artifact_sha256!==MODEL_SHA256 ||
    s.model_version!==MODEL_VERSION || a.probability_source!=="ml_synthetic" || a.model_version!==MODEL_VERSION ||
    a.intervention_cost!==contract.cost_paise || c.intervention_cost!==contract.cost_paise ||
    typeof a.recovery_probability!=="number" || !Number.isFinite(a.recovery_probability) || a.recovery_probability<0 || a.recovery_probability>1 ||
    a.recovery_probability!==c.probability || a.expected_recovery_value!==c.expected_recovery_value ||
    a.expected_recovery_value!==Math.round(Math.round(event.amount*(contract.discount_percent===15?.85:1))*a.recovery_probability) ||
    a.expected_net_value!==c.expected_net_value || a.expected_net_value!==a.expected_recovery_value-contract.cost_paise ||
    a.expected_net_value<=0 || a.predicted_recovery_amount!==a.expected_recovery_value)
    throw new Error("Invalid cost or ML evidence for simulated intervention.");
  return contract.cost_paise;
}
export function budgetDeferred(a:AuditLogEntry):AuditLogEntry{
  return {...a,action_taken:"escalate_human",outcome:"escalated",recovery_probability:null,
    predicted_recovery_amount:0,expected_recovery_value:undefined,expected_net_value:undefined,intervention_cost:0,
    strategy_reasoning:"Shared UTC daily simulation budget exhausted; no intervention reserved. Candidate ML evidence preserved."};
}
export interface BudgetClock {at:Date;day:string;}
async function dbClock(tx:Tx):Promise<BudgetClock>{
  const rows=await tx.$queryRaw<BudgetClock[]>`SELECT transaction_timestamp() AS "at", to_char(transaction_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD') AS "day"`;
  if(rows.length!==1)throw new Error("Database clock unavailable.");
  return rows[0];
}
export async function reserveCost(tx:Tx,day:string,cost:number):Promise<boolean>{
  if(!Number.isInteger(cost)||cost<=0||cost>MAX_DAILY_INTERVENTION_SPEND)throw new Error("Invalid reservation cost.");
  // Native SQL INSERT + guarded atomic UPDATE. Postgres rechecks the predicate
  // when a concurrent row updater commits; no Redis lock or process-local mutex.
  await tx.$executeRaw`INSERT INTO simulation_budget_days(day,limit_paise,spent_paise) VALUES (${day},${MAX_DAILY_INTERVENTION_SPEND},0) ON CONFLICT(day) DO NOTHING`;
  const touched=await tx.$executeRaw`UPDATE simulation_budget_days SET spent_paise=spent_paise+${cost}
    WHERE day=${day} AND limit_paise=${MAX_DAILY_INTERVENTION_SPEND} AND spent_paise<=limit_paise-${cost}`;
  if(touched===1)return true;
  const ledger=await tx.simulationBudgetDay.findUnique({where:{day}});
  if(!ledger || ledger.limitPaise!==MAX_DAILY_INTERVENTION_SPEND)throw new Error("Inconsistent simulation budget ledger.");
  return false;
}
export async function persistBudgetedSimulationDecision(event:PaymentEvent,proposal:AuditLogEntry,db:Store=prisma,fence?:Fence):Promise<AuditLogEntry>{
  const cost=proposalCost(event,proposal);
  return db.$transaction(async tx=>{
    if(fence){if(fence.transactionId!==event.transaction_id)throw new Error("Invalid attempt identity");await checkFence(tx,fence);}
    const clock=await dbClock(tx);
    // The unique event insert serializes duplicate job processing before any reservation.
    await tx.paymentEvent.create({data:{
      transactionId:event.transaction_id,amount:event.amount,currency:event.currency,status:event.status,
      failureCode:event.failure_code,paymentMethod:event.payment_method,customerId:event.customer_id,
      attemptCount:event.attempt_count,checkoutStage:event.checkout_stage,isSubscription:event.is_subscription,
      daysOverdue:event.days_overdue??null,isRealRazorpayObject:false,createdAt:new Date(event.timestamp)
    }});
    const reserved=cost>0?await reserveCost(tx,clock.day,cost):false;
    const decided=cost>0&&!reserved?budgetDeferred(proposal):proposal;
    const row=await tx.auditLogEntry.create({data:{...auditCreateFields(decided),createdAt:clock.at}});
    if(reserved)await tx.simulationBudgetReservation.create({data:{
      transactionId:event.transaction_id,day:clock.day,costPaise:cost,createdAt:clock.at
    }});
    if(fence)await finishFencedAttempt(tx,fence);
    // Event, budget counter, audit, reservation and durable job state commit together.
    return fromStoredAudit(row);
  },{maxWait:10000,timeout:10000});
}
export async function getAtomicBudgetStats(){
  const rows=await prisma.$queryRaw<{day:string;used:number;limit:number}[]>`
    SELECT d.day,COALESCE(b.spent_paise,0)::integer AS used,COALESCE(b.limit_paise,${MAX_DAILY_INTERVENTION_SPEND})::integer AS "limit"
    FROM (SELECT to_char(transaction_timestamp() AT TIME ZONE 'UTC','YYYY-MM-DD') AS day) d
    LEFT JOIN simulation_budget_days b ON b.day=d.day`;
  if(rows.length!==1)throw new Error("Budget unavailable");
  return rows[0];
}
