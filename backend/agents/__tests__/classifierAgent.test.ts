import { test } from "node:test";
import assert from "node:assert/strict";
import { classifySimulationEvent } from "../classifierAgent";
import type { FailureCode, PaymentEvent, RootCause } from "../../types";

const cases: [FailureCode, RootCause][] = [
  ["card_declined", "card_decline"],
  ["insufficient_funds", "insufficient_funds"],
  ["checkout_abandoned", "checkout_drop"],
  ["mandate_failed", "mandate_failure"],
  ["invoice_overdue", "receivable_overdue"],
  ["fraud_suspected", "unrecoverable_fraud"],
  ["network_error", "transient_error"],
];

test("classifies supported failure codes without an external model", () => {
  for (const [failure_code, root_cause] of cases) {
    const event: PaymentEvent = {
      transaction_id: "sim_fixture",
      amount: 10000,
      currency: "INR",
      status: "failed",
      failure_code,
      payment_method: "card",
      customer_id: "synthetic",
      attempt_count: 1,
      checkout_stage: "n/a",
      timestamp: "2026-01-01T00:00:00.000Z",
      is_subscription: false,
    };
    const result = classifySimulationEvent(event);
    assert.equal(result.root_cause, root_cause);
    assert.equal(result.transaction_id, event.transaction_id);
    assert.equal(result.diagnosis_confidence, 0.6);
    assert.equal(result.frustration_score, 0.5);
    assert.equal(result.source, "deterministic_fallback");
  }
});
