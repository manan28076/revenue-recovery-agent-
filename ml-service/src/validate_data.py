"""Validation for synthetic action-labelled records; no model fitting."""
from __future__ import annotations

from pathlib import Path
import numpy as np
import pandas as pd
from .config import (
    ACTIONS, CHECKOUT_STAGES, CURRENCY, DATA_COLUMNS, FAILURE_CODES,
    FEATURE_COLUMNS, HORIZON_HOURS, HISTORY_BANDS, OPTIONAL_FEATURES,
    PAYMENT_METHODS, ROOT_CAUSES, STATUSES, TARGET, eligible_actions,
)

def read_dataset(path: Path | str) -> pd.DataFrame:
    # 'n/a' is a legitimate checkout stage, not an NA token.
    return pd.read_csv(path, keep_default_na=False, na_values=[""])

def validate_dataset(df: pd.DataFrame, *, expected_rows: int,
                     expected_scenario: str) -> dict:
    checks: dict[str, bool] = {}
    checks["exact_columns"] = list(df.columns) == list(DATA_COLUMNS)
    checks["expected_rows"] = len(df) == expected_rows and expected_rows > 0
    if not checks["exact_columns"] or df.empty:
        return {"passed": False, "checks": checks}
    checks["feature_allowlist"] = set(FEATURE_COLUMNS).isdisjoint({
        TARGET, "transaction_id", "customer_id", "recovered_at", "observation_end_at",
        "prediction_at", "scenario", "data_source", "action_propensity",
        "eligible_action_count", "hidden_probability", "actual_cause",
    })
    required = [c for c in DATA_COLUMNS if c not in (*OPTIONAL_FEATURES, "recovered_at")]
    checks["required_fields"] = not df[required].isna().any().any()
    checks["unique_transaction"] = not df.transaction_id.duplicated().any()
    checks["synthetic_namespace"] = (
        df.transaction_id.astype(str).str.startswith(f"syn_{expected_scenario}_txn_").all()
        and df.customer_id.astype(str).str.startswith(f"syn_{expected_scenario}_cust_").all()
        and df.scenario.eq(expected_scenario).all()
        and df.data_source.eq("synthetic").all()
        and df.currency.eq(CURRENCY).all()
    )
    allowed = {
        "failure_code": FAILURE_CODES, "root_cause": ROOT_CAUSES, "payment_method": PAYMENT_METHODS,
        "checkout_stage": CHECKOUT_STAGES, "status": STATUSES, "recovery_action": tuple(ACTIONS),
        "customer_payment_history": HISTORY_BANDS,
        "day_of_week_utc": ("Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"),
        "is_subscription": (True, False),
    }
    for col, values in allowed.items():
        x = df[col].dropna() if col in OPTIONAL_FEATURES else df[col]
        checks[f"category_{col}"] = x.isin(values).all()
    range_rules = {
        "amount_paise": (1000, 20_000_000, True),
        "attempt_count": (0, 2, True),
        "days_overdue": (1, 60, True),
        "diagnosis_confidence": (.5, 1, False),
        "frustration_score": (0, 1, False),
        "previous_recovery_attempts": (0, expected_rows, True),
        "hour_of_day_utc": (0, 23, True),
        TARGET: (0, 1, True),
    }
    for col, (lo, hi, integer) in range_rules.items():
        x = df[col].dropna() if col in OPTIONAL_FEATURES else df[col]
        n = pd.to_numeric(x, errors="coerce").to_numpy(dtype=float, na_value=np.nan)
        checks[f"range_{col}"] = bool(np.isfinite(n).all() and (n >= lo).all() and
                                       (n <= hi).all() and (not integer or np.equal(n, np.floor(n)).all()))
    checks["status_consistency"] = df.status.eq(
        df.failure_code.map({"checkout_abandoned": "abandoned", "invoice_overdue": "overdue"}).fillna("failed")
    ).all()
    invoice = df.failure_code.eq("invoice_overdue")
    checks["overdue_consistency"] = df.days_overdue.notna().eq(invoice).all()
    checks["mandate_method_consistency"] = (
        ~df.failure_code.eq("mandate_failed") | (df.is_subscription.eq(True) & df.payment_method.eq("emandate"))
    ).all()
    checks["history_missingness_consistency"] = df.customer_payment_history.isna().eq(df.previous_recovery_attempts.isna()).all()

    pred = pd.to_datetime(df.prediction_at, utc=True, errors="coerce")
    end = pd.to_datetime(df.observation_end_at, utc=True, errors="coerce")
    recovered = pd.to_datetime(df.recovered_at, utc=True, errors="coerce")
    checks["valid_timestamps"] = pred.notna().all() and end.notna().all() and (
        df.recovered_at.isna() | recovered.notna()).all()
    checks["chronological_order"] = pred.is_monotonic_increasing and pred.is_unique
    checks["observation_horizon"] = (end - pred).eq(pd.Timedelta(hours=HORIZON_HOURS)).all()
    checks["prediction_time_features"] = (
        pred.dt.hour.eq(df.hour_of_day_utc).all()
        and pred.dt.day_name().eq(df.day_of_week_utc).all()
    )
    expiry = pd.to_timedelta(pd.to_numeric(df.action_expiry_hours, errors="coerce"), unit="h")
    success = df[TARGET].eq(1)
    checks["label_matches_recovery_time"] = success.eq(recovered.notna()).all()
    checks["recovery_within_link_expiry_and_horizon"] = (
        ~success | ((recovered > pred) & (recovered <= end) & (recovered <= pred + expiry))
    ).all()
    for col, key in (("discount_percent", "discount_percent"),
                     ("action_expiry_hours", "expiry_hours"),
                     ("intervention_cost_paise", "cost_paise")):
        checks[f"action_{col}"] = df[col].eq(df.recovery_action.map({a:v[key] for a,v in ACTIONS.items()})).all()
    # Validate action propensities against the exact generation-time candidate set.
    gate_rows = df[["failure_code", "root_cause", "attempt_count", "diagnosis_confidence",
                    "days_overdue", "is_subscription"]].astype(object)
    gate_rows = gate_rows.where(pd.notna(gate_rows), None)
    if all(checks.get(k, False) for k in ("required_fields", "range_attempt_count",
                                       "range_diagnosis_confidence", "range_days_overdue")):
        sets = [eligible_actions(r) for r in gate_rows.to_dict("records")]
        counts = np.array([len(s) for s in sets])
        checks["eligible_actions_only"] = all(a in s for a, s in zip(df.recovery_action, sets))
        checks["candidate_count"] = np.array_equal(counts, df.eligible_action_count.to_numpy())
        prop = np.divide(1.0, counts, out=np.zeros(len(counts)), where=counts > 0)
        checks["uniform_action_propensity"] = bool(np.allclose(df.action_propensity.astype(float), prop))
    else:
        checks["eligible_actions_only"] = False
    # One accepted action per transaction. Cumulative prior action count is
    # always computed before the current action; missing optional history is allowed.
    prior = df.groupby("customer_id", sort=False).cumcount()
    known = df.previous_recovery_attempts.notna()
    checks["historical_attempts_point_in_time"] = df.loc[known, "previous_recovery_attempts"].eq(prior[known]).all()
    action_counts = df.recovery_action.value_counts().to_dict()
    if expected_rows >= 1000:
        checks["action_representation"] = all(action_counts.get(a, 0) >= max(10, expected_rows // 500) for a in ACTIONS)
        checks["both_outcomes_present"] = set(df[TARGET].unique()) == {0,1}
    all_checks = {k: bool(v) for k, v in checks.items()}
    return {
        "passed": all(all_checks.values()), "checks": all_checks,
        "rows": len(df), "unique_customers": int(df.customer_id.nunique()),
        "action_counts": {str(k): int(v) for k,v in action_counts.items()},
        "label_counts": {str(k): int(v) for k,v in df[TARGET].value_counts().items()},
        "missing_counts": {c: int(df[c].isna().sum()) for c in OPTIONAL_FEATURES},
    }
