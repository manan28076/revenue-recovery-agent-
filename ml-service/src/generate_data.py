"""Reproducible, wholly synthetic action/outcome simulator.

One observed randomized action per eligible synthetic transaction. No network,
external customer data, payment gateway or fitted model is used.
Run: python -m src.generate_data
"""
from __future__ import annotations

import argparse
from collections import Counter, deque
from dataclasses import asdict, dataclass, replace
from datetime import datetime, timedelta, timezone
from hashlib import sha256
import json
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from .config import (
    ACTIONS, CURRENCY, DATA_COLUMNS, DATASET_VERSION, FAILURE_CODES,
    FAILURE_TO_CAUSE, FEATURE_COLUMNS, HORIZON_HOURS, OPTIONAL_FEATURES,
    ROOT_CAUSES, SCENARIOS, Scenario, eligible_actions,
)
from .validate_data import read_dataset, validate_dataset

ROOT = Path(__file__).resolve().parents[1]
START = datetime(2025, 1, 1, tzinfo=timezone.utc)
DAYS = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")

# Illustrative simulator parameters in log-odds; separate from the application's
# existing probability estimator. Not estimated from real data or tuned to any
# expected model accuracy. Values specify relative action-context effectiveness.
BASE_LOG_ODDS = {
    "card_decline":      (-.15, -.85, -.40, -1.4),
    "insufficient_funds":(-1.80, -.35, .20, -.65),
    "checkout_drop":     (-1.35, .05, .40, -1.5),
    "mandate_failure":   (-1.10, -.55, -.35, .55),
    "receivable_overdue":(-1.90, -.30, .10, -1.5),
    "transient_error":   (.85, -.55, -.25, -1.4),
}
ACTION_INDEX = {action: i for i, action in enumerate(ACTIONS)}

def sigmoid(z: float) -> float:
    return float(1.0 / (1.0 + np.exp(-np.clip(z, -25, 25))))

def iso(dt: datetime) -> str:
    return dt.isoformat(timespec="seconds").replace("+00:00", "Z")

@dataclass
class Customer:
    """Private simulator state. Never serialized as model inputs."""
    tendency: float
    amount_center: float
    settled_count: int
    settled_successes: int
    previous_actions: int
    pending: deque

    def advance(self, now: datetime) -> None:
        # Conservative observation maturity: use the label only once its full
        # seven-day window has ended, even if a success occurred earlier.
        while self.pending and self.pending[0][0] <= now:
            _, success = self.pending.popleft()
            self.settled_count += 1
            self.settled_successes += success

    @property
    def history_band(self) -> str:
        if self.settled_count == 0:
            return "new_customer"
        return "high_success" if self.settled_successes / self.settled_count >= .65 else "low_success"

def create_customers(rng: np.random.Generator, n: int) -> list[Customer]:
    customers = []
    for _ in range(n):
        tendency = float(rng.normal(0, .65))
        # Simulated pre-study ordinary payment history (no real customer data).
        n_prior = 0 if rng.random() < .18 else int(rng.poisson(9) + 1)
        n_success = int(rng.binomial(n_prior, sigmoid(.95 + tendency)))
        customers.append(Customer(tendency, float(rng.lognormal(np.log(240_000), .65)),
                                  n_prior, n_success, 0, deque()))
    return customers

def context(rng: np.random.Generator, customer: Customer, now: datetime,
            scenario: Scenario) -> tuple[dict[str, Any], str, float]:
    failure = str(rng.choice(FAILURE_CODES, p=scenario.failure_weights))
    actual_cause = FAILURE_TO_CAUSE[failure]
    subscription = bool(failure == "mandate_failed" or rng.random() < .14)
    if failure == "mandate_failed":
        method = "emandate"
    else:
        method = str(rng.choice(("card", "upi", "netbanking", "wallet", "emandate"),
                         p=(.40, .38, .10, .07, .05) if subscription else (.44, .40, .10, .06, 0)))
    status = "abandoned" if failure == "checkout_abandoned" else "overdue" if failure == "invoice_overdue" else "failed"
    stage = ("n/a" if failure in ("mandate_failed", "invoice_overdue") else
             str(rng.choice(("otp", "payment_selection", "review", "completed_form"))))
    overdue = int(rng.integers(1, 61)) if failure == "invoice_overdue" else None
    attempts = int(rng.choice((0, 1, 2, 3, 4), p=(.16, .48, .25, .09, .02)))
    multiplier = 2.5 if failure == "invoice_overdue" else 1.0
    amount = int(np.clip(rng.lognormal(np.log(customer.amount_center * multiplier), .85), 1000, 20_000_000))
    # Imperfect classifier: most labels match the observed failure category, some
    # are ambiguous/incorrect. Fraud is never intentionally admitted to automation.
    if failure != "fraud_suspected" and rng.random() < .10:
        alternatives = [c for c in ROOT_CAUSES if c not in (actual_cause, "unrecoverable_fraud")]
        predicted_cause = str(rng.choice(alternatives))
        confidence = float(rng.uniform(.30, .80))
    else:
        predicted_cause = actual_cause
        confidence = float(rng.beta(8, 2))
    confidence = round(confidence, 6)
    frustration = float(np.clip(.13 + .16 * attempts + (.13 if failure == "card_declined" else 0)
                                - .10 * customer.tendency + rng.normal(0, .14), 0, 1))
    observed_frustration = None if rng.random() < .12 else round(
        float(np.clip(frustration + rng.normal(0, .07), 0, 1)), 6)
    history_present = rng.random() >= scenario.history_missing_rate
    row = {
        "amount_paise": amount, "status": status, "failure_code": failure,
        "root_cause": predicted_cause, "payment_method": method, "checkout_stage": stage,
        "is_subscription": subscription, "attempt_count": attempts, "days_overdue": overdue,
        "diagnosis_confidence": confidence, "frustration_score": observed_frustration,
        "customer_payment_history": customer.history_band if history_present else None,
        "previous_recovery_attempts": customer.previous_actions if history_present else None,
        "hour_of_day_utc": now.hour, "day_of_week_utc": DAYS[now.weekday()],
    }
    return row, actual_cause, frustration

def outcome_probability(row: dict, actual_cause: str, frustration: float,
                        customer: Customer, scenario: Scenario) -> float:
    """Latent outcome distribution used only by the simulator, never exported."""
    action = row["recovery_action"]
    log_amount = float(np.log(row["amount_paise"] / 240_000))
    z = BASE_LOG_ODDS[actual_cause][ACTION_INDEX[action]]
    z += .72 * customer.tendency - .35 * row["attempt_count"] - .75 * frustration
    z -= .15 * max(log_amount, 0) + .055 * log_amount ** 2
    z += .18 if customer.history_band == "high_success" else -.12 if customer.history_band == "low_success" else 0
    if actual_cause == "receivable_overdue":
        z -= .018 * (row["days_overdue"] or 0)
    if action == "retry_payment":
        z += .22 if row["payment_method"] == "upi" else 0
        z += .20 if 5 <= row["hour_of_day_utc"] <= 16 else -.18
        z -= .22 * row["attempt_count"]
    elif action == "nudge_with_discount":
        # Larger discounts are not modelled: the app has one fixed 15% option.
        z += .23 * np.tanh(log_amount) + scenario.discount_shift
        z -= .32 if customer.history_band == "high_success" else 0
    elif action == "reschedule_mandate":
        z += .16 if row["is_subscription"] else 0
    # Scenario-dependent change in responsiveness, independent of fitted models.
    z += scenario.logit_shift
    z += scenario.behavior_shift * (
        (.35 if action == "send_nudge" else -.25 if action == "retry_payment" else 0)
        - .18 * customer.tendency + .20 * frustration
    )
    return sigmoid(float(z))

def generate_dataset(scenario: Scenario) -> tuple[pd.DataFrame, dict]:
    if scenario.rows <= 0 or scenario.customers <= 0:
        raise ValueError("rows and customers must be positive")
    weights = np.asarray(scenario.failure_weights, dtype=float)
    if not np.isfinite(weights).all() or len(weights) != len(FAILURE_CODES) or (weights < 0).any() or not np.isclose(weights.sum(), 1):
        raise ValueError("failure weights must be finite, nonnegative and sum to one")
    rng = np.random.default_rng(scenario.seed)
    customers = create_customers(rng, scenario.customers)
    now = START
    records = []
    excluded = Counter()
    attempted = 0
    while len(records) < scenario.rows:
        attempted += 1
        if attempted > scenario.rows * 20:
            raise RuntimeError("Too many ineligible candidates; inspect scenario configuration")
        # Positive increments and unique per-scenario synthetic transaction IDs.
        now += timedelta(seconds=int(rng.exponential(120)) + 1)
        customer_idx = int(rng.integers(scenario.customers))
        customer = customers[customer_idx]
        customer.advance(now)
        row, actual_cause, frustration = context(rng, customer, now, scenario)
        candidates = eligible_actions(row)
        if not candidates:
            # Deterministic reason priority for audit. No forced/manual action
            # enters the supervised link-outcome dataset.
            reason = ("fraud" if row["failure_code"] == "fraud_suspected" or row["root_cause"] == "unrecoverable_fraud"
                      else "retry_ceiling" if row["attempt_count"] >= 3
                      else "low_confidence" if row["diagnosis_confidence"] < .5
                      else "overdue")
            excluded[reason] += 1
            # The blocked event is not assumed to fail or recover; no outcome
            # is silently added to history.
            continue
        action = str(rng.choice(candidates))
        row["recovery_action"] = action
        settings = ACTIONS[action]
        p = outcome_probability(row, actual_cause, frustration, customer, scenario)
        success = int(rng.binomial(1, p))
        observation_end = now + timedelta(hours=HORIZON_HOURS)
        recovered = None
        if success:
            # Recovery is by this specific simulated link within its expiry.
            delay = max(1, int(rng.beta(1.5, 2.5) * settings["expiry_hours"] * 3600))
            recovered = now + timedelta(seconds=delay)
        customer.pending.append((observation_end, success))
        customer.previous_actions += 1
        row.update({
            "transaction_id": f"syn_{scenario.name}_txn_{attempted:07d}",
            "customer_id": f"syn_{scenario.name}_cust_{customer_idx:05d}",
            "scenario": scenario.name, "data_source": "synthetic", "currency": CURRENCY,
            "prediction_at": iso(now), "observation_end_at": iso(observation_end),
            "recovered_at": iso(recovered) if recovered else None,
            "eligible_action_count": len(candidates), "action_propensity": 1 / len(candidates),
            "discount_percent": settings["discount_percent"],
            "action_expiry_hours": settings["expiry_hours"],
            "intervention_cost_paise": settings["cost_paise"], "recovery_success": success,
        })
        records.append(row)
    df = pd.DataFrame.from_records(records, columns=DATA_COLUMNS)
    # Nullable integer dtypes preserve missing history and overdue values.
    for col in ("days_overdue", "previous_recovery_attempts"):
        df[col] = df[col].astype("Int64")
    audit = {
        "candidates_generated": attempted,
        "excluded_by_gate": dict(excluded),
        "accepted": len(df),
        "customer_count": int(df.customer_id.nunique()),
        "date_range_utc": [str(df.prediction_at.min()), str(df.prediction_at.max())],
    }
    return df, audit

def generate_all(output_dir: Path = ROOT / "data" / "raw",
                 reports_dir: Path = ROOT / "reports",
                 scenarios: tuple[Scenario, ...] = SCENARIOS) -> dict:
    output_dir.mkdir(parents=True, exist_ok=True)
    reports_dir.mkdir(parents=True, exist_ok=True)
    manifest = {"dataset_version": DATASET_VERSION, "horizon_hours": HORIZON_HOURS,
                "data_source": "synthetic", "feature_columns": list(FEATURE_COLUMNS),
                "target": "recovery_success", "scenarios": {}}
    all_customers: set[str] = set()
    all_transactions: set[str] = set()
    for scenario in scenarios:
        df, audit = generate_dataset(scenario)
        checks = validate_dataset(df, expected_rows=scenario.rows, expected_scenario=scenario.name)
        assert checks["passed"], checks
        customers, transactions = set(df.customer_id), set(df.transaction_id)
        if all_customers & customers or all_transactions & transactions:
            raise AssertionError("Scenario IDs overlap")
        all_customers.update(customers)
        all_transactions.update(transactions)
        filename = "transactions.csv" if scenario.name == "standard" else f"scenario_{scenario.name}.csv"
        path = output_dir / filename
        df.to_csv(path, index=False, lineterminator="\n", float_format="%.12g")
        # Validate the actual serialized/reloaded artifact as well as in-memory data.
        reloaded = read_dataset(path)
        disk_checks = validate_dataset(reloaded, expected_rows=scenario.rows, expected_scenario=scenario.name)
        assert disk_checks["passed"], disk_checks
        manifest["scenarios"][scenario.name] = {
            "file": filename, "sha256": sha256(path.read_bytes()).hexdigest(),
            "config": asdict(scenario), "audit": audit, "validation": disk_checks,
            "usage": "development dataset (split in Stage 3)" if scenario.name == "standard" else "robustness holdout only",
        }
    (reports_dir / "dataset_manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    return manifest

def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output-dir", type=Path, default=ROOT / "data" / "raw")
    parser.add_argument("--reports-dir", type=Path, default=ROOT / "reports")
    parser.add_argument("--rows", type=int, help="Override standard row count")
    parser.add_argument("--standard-only", action="store_true")
    args = parser.parse_args()
    scenarios = SCENARIOS[:1] if args.standard_only else SCENARIOS
    if args.rows is not None:
        scenarios = (replace(scenarios[0], rows=args.rows), *scenarios[1:])
    manifest = generate_all(args.output_dir, args.reports_dir, scenarios)
    for name, result in manifest["scenarios"].items():
        print(f"{name}: {result['config']['rows']:,} rows; validation={result['validation']['passed']}; "
              f"customers={result['audit']['customer_count']:,}")
if __name__ == "__main__":
    main()
