import type { ActionType, ClassificationResult, FailureCode, PaymentEvent, RootCause } from "../types";

const ROOT_CAUSES: Record<FailureCode, RootCause> = {
  card_declined: "card_decline",
  insufficient_funds: "insufficient_funds",
  checkout_abandoned: "checkout_drop",
  mandate_failed: "mandate_failure",
  invoice_overdue: "receivable_overdue",
  fraud_suspected: "unrecoverable_fraud",
  network_error: "transient_error",
};

export const INTERVENTION_COST_PAISE: Record<ActionType, number> = {
  retry_payment: 800,
  send_nudge: 1500,
  nudge_with_discount: 1500,
  reschedule_mandate: 1000,
  escalate_human: 15000,
  no_action: 0,
};

export function estimateInterventionCost(action: ActionType): number {
  return INTERVENTION_COST_PAISE[action] ?? 0;
}

export function classifySimulationEvent(event: PaymentEvent): ClassificationResult {
  return {
    transaction_id: event.transaction_id,
    root_cause: ROOT_CAUSES[event.failure_code] ?? "transient_error",
    diagnosis_confidence: 0.6,
    frustration_score: 0.5,
    reasoning: `Offline deterministic diagnosis for simulation using ${event.failure_code}; no LLM request.`,
    evidence: `failure_code is ${event.failure_code}`,
    alternative_explanation: "N/A - Fallback heuristic applied",
    source: "deterministic_fallback",
  };
}
