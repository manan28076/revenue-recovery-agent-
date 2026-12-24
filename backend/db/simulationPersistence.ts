import { AuditLogEntry as DbAuditRow, PaymentEvent as DbEvent, Prisma, PrismaClient } from "./generated/client";
import { prisma } from "./prismaClient";
import { auditCreateFields } from "./auditSnapshot";
import { PaymentEvent, AuditLogEntry } from "../types";

export class SimulationConflict extends Error {
  constructor(public readonly status: 404 | 409, message: string) { super(message); }
}

type Store = Pick<PrismaClient, "$transaction">;
type Row = DbAuditRow & {paymentEvent: DbEvent};

export function evaluateOutcomeTransition(current: string, incoming: "recovered" | "failed"):
{allowed: boolean; noop?: boolean; reason: string} {
  if (current === incoming) return {allowed: true, noop: true, reason: "already " + current + ", no-op"};
  if (current === "pending") return {allowed: true, reason: "pending -> " + incoming};
  if (current === "failed" && incoming === "recovered")
    return {allowed: false, reason: "failed -> recovered requires a human decision, not an automatic transition"};
  if (current === "recovered" && incoming === "failed")
    return {allowed: false, reason: "cannot un-recover a confirmed payment via webhook"};
  return {allowed: false, reason: current + " is a terminal human-owned state - use an override"};
}

export async function persistSimulationDecision(event: PaymentEvent, audit: AuditLogEntry, db: Store = prisma) {
  if (event.transaction_id !== audit.transaction_id || audit.execution_mode !== "simulation" ||
      audit.amount_recovered !== 0 || audit.recovery_source || audit.recovery_link_id || audit.recovery_link_url)
    throw new Error("Invalid new simulation decision");
  // All expensive inference/classification occurs before this transaction.
  // Both inserts succeed together or are rolled back by PostgreSQL.
  return db.$transaction(async tx => {
    await tx.paymentEvent.create({data: {
      transactionId: event.transaction_id, amount: event.amount, currency: event.currency,
      status: event.status, failureCode: event.failure_code, paymentMethod: event.payment_method,
      customerId: event.customer_id, attemptCount: event.attempt_count, checkoutStage: event.checkout_stage,
      isSubscription: event.is_subscription, daysOverdue: event.days_overdue ?? null,
      isRealRazorpayObject: false, createdAt: new Date(event.timestamp)
    }});
    return tx.auditLogEntry.create({data: auditCreateFields(audit)});
  });
}

async function loadSimulation(tx: Prisma.TransactionClient, transactionId: string): Promise<Row> {
  const row = await tx.auditLogEntry.findUnique({where:{transactionId}, include:{paymentEvent:true}});
  if (!row) throw new SimulationConflict(404, "Transaction not found");
  if (row.executionMode !== "simulation" || row.paymentEvent.isRealRazorpayObject)
    throw new SimulationConflict(409, "Only synthetic simulation rows may be changed.");
  return row;
}

// CAS guards against a concurrent write even if it returned to the same outcome.
// At READ COMMITTED PostgreSQL rechecks the WHERE condition after row-lock wait.
async function updateVersion(tx: Prisma.TransactionClient, row: Row, data: Prisma.AuditLogEntryUpdateManyMutationInput) {
  const result = await tx.auditLogEntry.updateMany({
    where: {transactionId:row.transactionId, revision:row.revision, executionMode:"simulation"},
    data: {...data, revision:{increment:1}}
  });
  if (result.count !== 1) throw new SimulationConflict(409, "Concurrent update: reload the latest simulation state.");
  return tx.auditLogEntry.findUniqueOrThrow({where:{transactionId:row.transactionId}, include:{paymentEvent:true}});
}

function recoveredAmount(row: Row) {
  return Math.round(row.paymentEvent.amount * (row.actionTaken === "nudge_with_discount" ? .85 : 1));
}

export async function setSimulationOutcome(transactionId: string, incoming: "recovered" | "failed", db: Store = prisma) {
  return db.$transaction(async tx => {
    const row = await loadSimulation(tx, transactionId);
    const transition = evaluateOutcomeTransition(row.outcome, incoming);
    if (!transition.allowed) throw new SimulationConflict(409, "Transition rejected: " + transition.reason);
    if (transition.noop) return {updated:row, note:transition.reason};
    const updated = await updateVersion(tx,row,{
      outcome:incoming, amountRecovered:incoming==="recovered"?recoveredAmount(row):0,
      predictedRecoveryAmount:0, recoverySource:incoming==="recovered"?"demo_confirmed":null
    });
    return {updated};
  });
}

export type SimulationOverride = "mark_uncollectible" | "mark_still_failed" | "mark_recovered" | "manual_reminder";
export async function applySimulationOverride(transactionId: string, action: SimulationOverride, reason: string, db: Store = prisma) {
  if (!["mark_uncollectible","mark_still_failed","mark_recovered","manual_reminder"].includes(action))
    throw new SimulationConflict(409,"Unsupported simulation override");
  if (typeof reason !== "string" || reason.trim().length < 5 || reason.trim().length>500)
    throw new SimulationConflict(409,"Override reason must contain 5–500 characters.");
  return db.$transaction(async tx => {
    const row = await loadSimulation(tx,transactionId);
    const outcome = action==="mark_uncollectible"?"skipped":action==="mark_still_failed"?"failed":
      action==="mark_recovered"?"recovered":row.outcome;
    const data: Prisma.AuditLogEntryUpdateManyMutationInput = {
      strategyReasoning: row.strategyReasoning + ' [Simulation override: ' + action + ' - "' + reason + '"]'
    };
    if (action !== "manual_reminder") {
      data.outcome=outcome;
      data.amountRecovered=outcome==="recovered"?recoveredAmount(row):0;
      data.predictedRecoveryAmount=0;
      data.recoverySource=outcome==="recovered"?"demo_confirmed":null;
    }
    const updated = await updateVersion(tx,row,data);
    // History is in the same transaction; a failed insert rolls back the change.
    await tx.overrideAudit.create({data:{
      transactionId, actor:"simulation_admin", overrideAction:action, reason,
      previousOutcome:row.outcome, newOutcome:outcome
    }});
    return updated;
  });
}
