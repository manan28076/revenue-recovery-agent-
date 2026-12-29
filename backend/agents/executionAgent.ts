import {PaymentEvent,ClassificationResult,StrategyDecision,ExecutionOutcome,AuditLogEntry,} from "../types";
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

  // Simulation only: never create payment links.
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
