from dataclasses import replace
from collections import deque
from datetime import datetime, timedelta, timezone
import numpy as np
import pandas as pd
import pytest
from src.config import ACTIONS, FEATURE_COLUMNS, SCENARIOS, TARGET, eligible_actions
from src.generate_data import Customer, generate_all, generate_dataset, outcome_probability
from src.validate_data import read_dataset, validate_dataset

@pytest.fixture(scope="module")
def sample():
    return generate_dataset(replace(SCENARIOS[0], rows=1200, customers=100))[0]

def test_small_dataset_valid(sample):
    result = validate_dataset(sample, expected_rows=1200, expected_scenario="standard")
    assert result["passed"], result
    assert len(result["checks"]) > 30

def test_reproducibility():
    cfg = replace(SCENARIOS[0], rows=300, customers=40)
    a, audit_a = generate_dataset(cfg)
    b, audit_b = generate_dataset(cfg)
    pd.testing.assert_frame_equal(a, b)
    assert audit_a == audit_b
    c, _ = generate_dataset(replace(cfg, seed=cfg.seed + 1))
    assert not a.equals(c)

def test_exclusions_and_candidate_count():
    base = {"failure_code":"network_error", "root_cause":"transient_error",
            "attempt_count":1, "diagnosis_confidence":.9, "days_overdue":None, "is_subscription":False}
    assert eligible_actions(base) == ("retry_payment", "send_nudge", "nudge_with_discount")
    assert not eligible_actions({**base, "failure_code":"fraud_suspected"})
    assert not eligible_actions({**base, "root_cause":"unrecoverable_fraud"})
    assert not eligible_actions({**base, "attempt_count":3})
    assert not eligible_actions({**base, "diagnosis_confidence":.49})
    assert not eligible_actions({**base, "failure_code":"invoice_overdue","days_overdue":31})
    assert "reschedule_mandate" not in eligible_actions({**base,"is_subscription":True})
    assert "reschedule_mandate" in eligible_actions({**base,"is_subscription":True,"failure_code":"mandate_failed"})
    assert "reschedule_mandate" not in eligible_actions({**base,"failure_code":"mandate_failed"})

def test_history_never_uses_unmatured_label():
    now = datetime(2025,1,1,tzinfo=timezone.utc)
    c = Customer(0, 1000, 0, 0, 0, deque())
    c.pending.append((now + timedelta(days=7), 1))
    c.advance(now+timedelta(days=6))
    assert c.history_band == "new_customer"
    c.advance(now+timedelta(days=7))
    assert c.history_band == "high_success"
    assert c.settled_count == 1
    c.advance(now+timedelta(days=8))
    assert c.settled_count == 1

def test_history_and_outcomes_not_predictors(sample):
    assert TARGET not in FEATURE_COLUMNS
    assert all(c not in FEATURE_COLUMNS for c in ["transaction_id","customer_id","recovered_at",
        "observation_end_at","scenario","action_propensity","recovery_success"])
    assert not any(c in sample for c in ["hidden_probability","customer_tendency","actual_cause"])
    assert sample.loc[sample.customer_payment_history.notna(),"previous_recovery_attempts"].max() > 0

def test_actions_and_discount(sample):
    assert set(sample.recovery_action) == set(ACTIONS)
    assert (sample.loc[sample.recovery_action.eq("nudge_with_discount"),"discount_percent"] == 15).all()
    assert (sample.loc[~sample.recovery_action.eq("nudge_with_discount"),"discount_percent"] == 0).all()
    assert sample.loc[sample.recovery_action.eq("reschedule_mandate"),"is_subscription"].all()

def test_detect_bad_action(sample):
    bad = sample.copy()
    idx = bad.index[~bad.is_subscription].tolist()[0]
    bad.loc[idx,"recovery_action"] = "reschedule_mandate"
    assert not validate_dataset(bad,expected_rows=len(bad),expected_scenario="standard")["passed"]

def test_detect_leaked_or_invalid_fields(sample):
    bad = sample.assign(hidden_probability=.3)
    assert not validate_dataset(bad,expected_rows=len(bad),expected_scenario="standard")["passed"]
    bad = sample.copy()
    bad.loc[0,"recovery_success"] = 3
    assert not validate_dataset(bad,expected_rows=len(bad),expected_scenario="standard")["passed"]

def test_detect_late_recovery(sample):
    bad = sample.copy()
    idx = bad.index[bad.recovery_success.eq(1)][0]
    bad.loc[idx,"recovered_at"] = "2030-01-01T00:00:00Z"
    report = validate_dataset(bad,expected_rows=len(bad),expected_scenario="standard")
    assert not report["checks"]["recovery_within_link_expiry_and_horizon"]

def test_detect_wrong_prior_history(sample):
    bad = sample.copy()
    idx = bad.index[bad.previous_recovery_attempts.notna()][0]
    bad.loc[idx,"previous_recovery_attempts"] += 1
    report = validate_dataset(bad,expected_rows=len(bad),expected_scenario="standard")
    assert not report["checks"]["historical_attempts_point_in_time"]

def test_csv_roundtrip_and_scenario_ids(tmp_path):
    configs = tuple(replace(s, rows=400, customers=45) for s in SCENARIOS[:2])
    m = generate_all(tmp_path / "data", tmp_path / "reports", configs)
    a = read_dataset(tmp_path / "data" / m["scenarios"]["standard"]["file"])
    b = read_dataset(tmp_path / "data" / m["scenarios"]["lower_recovery"]["file"])
    assert a.checkout_stage.eq("n/a").any()
    assert set(a.customer_id).isdisjoint(b.customer_id)
    assert set(a.transaction_id).isdisjoint(b.transaction_id)
    assert all(r["validation"]["passed"] for r in m["scenarios"].values())

def test_bad_scenario_parameters():
    with pytest.raises(ValueError):
        generate_dataset(replace(SCENARIOS[0], rows=0))
