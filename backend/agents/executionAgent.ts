import { writeFileSync, readFileSync, mkdirSync } from "fs";
import { join } from "path";
import {PaymentEvent,ClassificationResult,StrategyDecision,ExecutionOutcome,AuditLogEntry,} from "../types";
import { decideBatch } from "./strategyAgent";
import { fromStoredAudit } from "../db/auditSnapshot";
import { MODEL_SHA256, MODEL_VERSION } from "../services/mlProbabilityClient";
import { prisma } from "../db/prismaClient";

export async function executeAction(
  event: PaymentEvent,
  decision: StrategyDecision,
  existingLink?: {
    recoveryLinkId: string | null;
    recoveryLinkUrl: string | null;
    outcome: string;
    recoverySource?: string | null;
  }
): Promise<ExecutionOutcome & { recovery_link_id?: string; recovery_link_url?: string }> {

  if (existingLink && existingLink.outcome !== "pending") {
    return {
      transaction_id: event.transaction_id,
      action_taken: decision.action,
      outcome: existingLink.outcome as ExecutionOutcome["outcome"],
      amount_recovered: existingLink.outcome === "recovered" ? (decision.action === "nudge_with_discount" ? Math.round(event.amount * 0.85) : event.amount) : 0,
      predicted_recovery_amount: 0,
      timestamp: new Date().toISOString(),
      recovery_source: (existingLink.recoverySource as ExecutionOutcome["recovery_source"]) ?? undefined,
      recovery_link_id: existingLink.recoveryLinkId ?? undefined,
      recovery_link_url: existingLink.recoveryLinkUrl ?? undefined,
    };
  }

  // Phase 1 safety boundary: this is an offline simulation, not link creation.
  const active = ["retry_payment","send_nudge","nudge_with_discount","reschedule_mandate"].includes(decision.action);
  const snapshot=decision.probability_evidence;
  const candidate=snapshot?.candidates.find(c=>c.action===decision.action);
  const validPrediction = snapshot?.source === "ml_synthetic" &&
    snapshot.model_version===MODEL_VERSION && snapshot.artifact_sha256===MODEL_SHA256 &&
    !!candidate && candidate.probability===decision.recovery_probability &&
    candidate.expected_recovery_value===decision.expected_recovery_value &&
    candidate.expected_net_value===decision.expected_net_value &&
    candidate.intervention_cost===decision.intervention_cost &&
    typeof decision.recovery_probability === "number" && Number.isFinite(decision.recovery_probability) &&
    decision.recovery_probability >= 0 && decision.recovery_probability <= 1 &&
    (decision.expected_net_value ?? 0) > 0;
  const outcome:ExecutionOutcome["outcome"] = active
    ? (validPrediction ? "pending" : "escalated")
    : (decision.action === "escalate_human" ? "escalated" : "skipped");
  return {
    transaction_id:event.transaction_id,action_taken:decision.action,outcome,
    amount_recovered:0,predicted_recovery_amount:outcome==="pending"?(decision.expected_recovery_value??0):0,
    timestamp:new Date().toISOString(),
    execution_note:active ? (validPrediction
      ? "Simulation only: candidate action recorded; no payment link or message created."
      : "No valid ML decision; no external action.") : undefined,
  };
}

export async function executeBatch(
  events:PaymentEvent[], classifications:ClassificationResult[], decisions:StrategyDecision[], concurrency=2,
):Promise<AuditLogEntry[]> {
  if(!Number.isInteger(concurrency)||concurrency<1)throw new Error("Invalid concurrency");
  // Fail closed on unavailable DB; no repeat decision overwrites an existing audit.
  const existing=await prisma.auditLogEntry.findMany({
    where:{transactionId:{in:events.map(e=>e.transaction_id)}}
  });
  const existingByTxn=new Map(existing.map(e=>[e.transactionId,e]));
  const classByTxn=new Map(classifications.map(c=>[c.transaction_id,c]));
  const decisionByTxn=new Map(decisions.map(d=>[d.transaction_id,d]));
  const results:AuditLogEntry[]=[];
  const seen=new Set<string>();
  for(const event of events){
    if(seen.has(event.transaction_id))continue;
    seen.add(event.transaction_id);
    const prior=existingByTxn.get(event.transaction_id);
    if(prior){results.push(fromStoredAudit(prior));continue;}
    const classification=classByTxn.get(event.transaction_id);
    const decision=decisionByTxn.get(event.transaction_id);
    if(!classification||!decision)throw new Error("Missing classification or decision; no execution");
    const outcome=await executeAction(event,decision);
    const snapshot=decision.probability_evidence;
    results.push({
      transaction_id:event.transaction_id,root_cause:classification.root_cause,
      diagnosis_confidence:classification.diagnosis_confidence,
      recovery_probability:decision.recovery_probability??null,
      probability_evidence:snapshot,probability_source:snapshot?.source,
      model_version:snapshot?.model_version,prediction_at:snapshot?.predicted_at,execution_mode:"simulation",
      classifier_reasoning:classification.reasoning,action_taken:decision.action,
      strategy_reasoning:outcome.execution_note?`${decision.reasoning} [${outcome.execution_note}]`:decision.reasoning,
      outcome:outcome.outcome,amount_recovered:outcome.amount_recovered,
      predicted_recovery_amount:outcome.predicted_recovery_amount,
      recovery_source:outcome.recovery_source,expected_recovery_value:decision.expected_recovery_value,
      intervention_cost:decision.intervention_cost,expected_net_value:decision.expected_net_value,
      timestamp:outcome.timestamp,ai_source:classification.source,
    });
  }
  return results;
}

interface BatchReport {
  total_events: number;
  total_amount_at_risk: number;
  total_amount_actions_initiated: number;
  total_amount_pending_confirmation: number;
  total_amount_confirmed_recovered: number;
  confirmed_recovery_rate: number;
  total_amount_predicted_recovered: number;
  outcome_breakdown: Record<string, number>;
  root_cause_breakdown: Record<string, number>;
  action_breakdown: Record<string, number>;
  recovery_source_breakdown: Record<string, number>;
  unresolved_cases: AuditLogEntry[];
}

const ACTIVE_RECOVERY_ACTIONS = new Set(["retry_payment", "send_nudge", "nudge_with_discount", "reschedule_mandate"]);

export function buildReport(events: PaymentEvent[], log: AuditLogEntry[]): BatchReport {
  const total_amount_at_risk = events.reduce((sum, e) => sum + e.amount, 0);
  const eventAmountByTxn = new Map(events.map((e) => [e.transaction_id, e.amount]));

  let total_amount_actions_initiated = 0;
  let total_amount_pending_confirmation = 0;
  let total_amount_confirmed_recovered = 0;
  let total_amount_predicted_recovered = 0;

  const outcome_breakdown: Record<string, number> = {};
  const root_cause_breakdown: Record<string, number> = {};
  const action_breakdown: Record<string, number> = {};
  const recovery_source_breakdown: Record<string, number> = {};

  for (const entry of log) {
    outcome_breakdown[entry.outcome] = (outcome_breakdown[entry.outcome] || 0) + 1;
    root_cause_breakdown[entry.root_cause] = (root_cause_breakdown[entry.root_cause] || 0) + 1;
    action_breakdown[entry.action_taken] = (action_breakdown[entry.action_taken] || 0) + 1;

    if (ACTIVE_RECOVERY_ACTIONS.has(entry.action_taken)) {
      total_amount_actions_initiated += eventAmountByTxn.get(entry.transaction_id) ?? 0;
    }

    if (entry.outcome === "pending") {
      total_amount_pending_confirmation += eventAmountByTxn.get(entry.transaction_id) ?? 0;
      total_amount_predicted_recovered += entry.predicted_recovery_amount;
    } else if (entry.outcome === "recovered") {
      const source = entry.recovery_source ?? "webhook_confirmed";
      recovery_source_breakdown[source] = (recovery_source_breakdown[source] || 0) + 1;
      total_amount_confirmed_recovered += entry.amount_recovered;
    }
  }

  const unresolved_cases = log.filter((l) => l.outcome === "failed" || l.outcome === "escalated");

  return {
    total_events: events.length,
    total_amount_at_risk,
    total_amount_actions_initiated,
    total_amount_pending_confirmation,
    total_amount_confirmed_recovered,
    confirmed_recovery_rate: total_amount_at_risk > 0 ? total_amount_confirmed_recovered / total_amount_at_risk : 0,
    total_amount_predicted_recovered,
    outcome_breakdown,
    root_cause_breakdown,
    action_breakdown,
    recovery_source_breakdown,
    unresolved_cases,
  };
}

export async function runFullPipeline() {
  const dataDir = join(__dirname, "..", "..", "data");
  const events: PaymentEvent[] = JSON.parse(
    readFileSync(join(dataDir, "payment_events.json"), "utf-8")
  );
  const classifications: ClassificationResult[] = JSON.parse(
    readFileSync(join(dataDir, "classifications.json"), "utf-8")
  );

  const decisions = await decideBatch(events, classifications);
  const auditLog = await executeBatch(events, classifications, decisions);
  const report = buildReport(events, auditLog);

  mkdirSync(dataDir, { recursive: true });
  writeFileSync(join(dataDir, "audit_log.json"), JSON.stringify(auditLog, null, 2));
  writeFileSync(join(dataDir, "report.json"), JSON.stringify(report, null, 2));

  const webhookConfirmed = auditLog.filter(l => l.outcome === "recovered" && l.recovery_source === "webhook_confirmed").reduce((s, l) => s + l.amount_recovered, 0);
  const demoConfirmed = auditLog.filter(l => l.outcome === "recovered" && l.recovery_source === "demo_confirmed").reduce((s, l) => s + l.amount_recovered, 0);

  console.log("\n=== Batch Report ===");
  console.log(`Events processed: ${report.total_events}`);
  console.log(`Amount at risk: ₹${(report.total_amount_at_risk / 100).toLocaleString("en-IN")}`);
  console.log(`Actions initiated: ₹${(report.total_amount_actions_initiated / 100).toLocaleString("en-IN")}`);
  console.log(`Pending confirmation: ₹${(report.total_amount_pending_confirmation / 100).toLocaleString("en-IN")}\n`);
  
  console.log("---");
  console.log(`LIVE / VERIFIED`);
  console.log(`₹${(webhookConfirmed / 100).toLocaleString("en-IN")}`);
  console.log(`Razorpay confirmed`);
  
  console.log(`\nDEMO CONFIRMED`);
  console.log(`₹${(demoConfirmed / 100).toLocaleString("en-IN")}`);
  console.log(`Simulated webhook`);
  
  console.log(`\nOFFLINE EVALUATION (Predicted / Counterfactual)`);
  console.log(`₹${(report.total_amount_predicted_recovered / 100).toLocaleString("en-IN")}`);
  console.log(`Counterfactual simulation`);
  console.log("---\n");

  console.log(`Unresolved (failed/escalated) cases: ${report.unresolved_cases.length}`);
  console.table(report.outcome_breakdown);

  return { auditLog, report };
}