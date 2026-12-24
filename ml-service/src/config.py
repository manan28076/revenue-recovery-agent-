"""Feature contract and simulation configuration; no external payment operations."""
from dataclasses import dataclass

DATASET_VERSION = "synthetic-v1.0.0"
CURRENCY = "INR"
HORIZON_HOURS = 168
MAX_RETRIES = 3
MIN_CONFIDENCE = 0.5
MAX_OVERDUE_DAYS = 30

FAILURE_TO_CAUSE = {
    "card_declined": "card_decline",
    "insufficient_funds": "insufficient_funds",
    "checkout_abandoned": "checkout_drop",
    "mandate_failed": "mandate_failure",
    "invoice_overdue": "receivable_overdue",
    "fraud_suspected": "unrecoverable_fraud",
    "network_error": "transient_error",
}
FAILURE_CODES = tuple(FAILURE_TO_CAUSE)
ROOT_CAUSES = tuple(FAILURE_TO_CAUSE.values())
PAYMENT_METHODS = ("card", "upi", "netbanking", "wallet", "emandate")
CHECKOUT_STAGES = ("otp", "payment_selection", "review", "completed_form", "n/a")
STATUSES = ("failed", "abandoned", "overdue")
HISTORY_BANDS = ("high_success", "low_success", "new_customer")
ACTIONS = {
    "retry_payment": {"discount_percent": 0, "expiry_hours": 1, "cost_paise": 800},
    "send_nudge": {"discount_percent": 0, "expiry_hours": 168, "cost_paise": 1500},
    "nudge_with_discount": {"discount_percent": 15, "expiry_hours": 168, "cost_paise": 1500},
    "reschedule_mandate": {"discount_percent": 0, "expiry_hours": 72, "cost_paise": 1000},
}

# Stage 6 must use this explicit allowlist. No identifiers, scenario tags,
# observation metadata, outcomes, probabilities, or action-selection propensity.
NUMERIC_FEATURES = (
    "amount_paise", "attempt_count", "days_overdue",
    "diagnosis_confidence", "frustration_score", "previous_recovery_attempts",
    "hour_of_day_utc",
)
CATEGORICAL_FEATURES = (
    "status", "failure_code", "root_cause", "payment_method",
    "checkout_stage", "is_subscription", "customer_payment_history", "recovery_action",
    "day_of_week_utc",
)
FEATURE_COLUMNS = NUMERIC_FEATURES + CATEGORICAL_FEATURES
TARGET = "recovery_success"
METADATA_COLUMNS = (
    "transaction_id", "customer_id", "scenario", "data_source", "currency",
    "prediction_at", "observation_end_at", "recovered_at",
    "eligible_action_count", "action_propensity", "discount_percent",
    "action_expiry_hours", "intervention_cost_paise",
)
DATA_COLUMNS = METADATA_COLUMNS + FEATURE_COLUMNS + (TARGET,)
OPTIONAL_FEATURES = (
    "days_overdue", "frustration_score", "customer_payment_history",
    "previous_recovery_attempts",
)

@dataclass(frozen=True)
class Scenario:
    name: str
    seed: int
    rows: int
    customers: int
    failure_weights: tuple[float, ...]
    logit_shift: float = 0.0
    discount_shift: float = 0.0
    behavior_shift: float = 0.0
    history_missing_rate: float = 0.45

# Order of failure_weights is FAILURE_CODES above. All values are assumptions,
# not observed merchant statistics. Scenario datasets are reserved for robustness.
SCENARIOS = (
    Scenario("standard", 20261223, 50_000, 6_000,
             (.19, .23, .16, .12, .10, .04, .16)),
    Scenario("lower_recovery", 20261224, 10_000, 2_000,
             (.19, .23, .16, .12, .10, .04, .16), logit_shift=-.65),
    Scenario("higher_failure_mix", 20261225, 10_000, 2_000,
             (.14, .36, .12, .12, .12, .06, .08)),
    Scenario("changed_behavior", 20261226, 10_000, 2_000,
             (.19, .23, .16, .12, .10, .04, .16), behavior_shift=1.0,
             history_missing_rate=.70),
    Scenario("reduced_discount", 20261227, 10_000, 2_000,
             (.19, .23, .16, .12, .10, .04, .16), discount_shift=-.85),
)

def eligible_actions(row: dict) -> tuple[str, ...]:
    """Proposed conservative v1 eligibility; mirrors existing stopping rules and
    additionally requires subscription/mandate evidence for reschedule.
    All four labels refer to simulated payment-link configurations, not charges.
    """
    if (row["failure_code"] == "fraud_suspected"
            or row["root_cause"] == "unrecoverable_fraud"
            or row["attempt_count"] >= MAX_RETRIES
            or row["diagnosis_confidence"] < MIN_CONFIDENCE):
        return ()
    overdue = row.get("days_overdue")
    if (row["failure_code"] == "invoice_overdue"
            or row["root_cause"] == "receivable_overdue") and overdue is not None and overdue > MAX_OVERDUE_DAYS:
        return ()
    result = ["retry_payment", "send_nudge", "nudge_with_discount"]
    if row["is_subscription"] and (
        row["failure_code"] == "mandate_failed" or row["root_cause"] == "mandate_failure"
    ):
        result.append("reschedule_mandate")
    return tuple(result)
