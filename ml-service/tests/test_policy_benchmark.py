import json
import numpy as np
import pytest
from src.config import SCENARIOS
from src.benchmark_recovery_policy import make_world,evaluate_choices,REPORTS,REGIMES,POLICIES,DAILY_CAP,N_WORLDS,N_DRAWS,N_EVENTS
from src.select_calibrated_model import LOCK,sha256_file

def test_fresh_world_reproducible_and_blocked_included():
    a,p,g=make_world(SCENARIOS[0],931000,n=200,customers=50)
    b,q,h=make_world(SCENARIOS[0],931000,n=200,customers=50)
    assert a==b and p==q
    np.testing.assert_array_equal(g.random(10),h.random(10))
    assert any(not r["eligible"] for r in a)
    assert any(r["eligible"] for r in a)
    assert all(set(r["eligible"])==set(v) and all(0<=x<=1 for x in v.values()) for r,v in zip(a,p))
    assert all("recovery_success" not in r["context"] and "probability" not in r["context"] for r in a)

def fixture():
    rows=[{"id":"a","date":"2025-01-01","eligible":("retry_payment",),"context":{"amount_paise":10000}},
          {"id":"b","date":"2025-01-01","eligible":(),"context":{"amount_paise":5000}}]
    oracle=[{"retry_payment":.5},{}]
    decisions=[{"id":"a","capped":{"ml":{"action":"retry_payment","cost":800},"legacy":{"action":"retry_payment","cost":800}}},
               {"id":"b","capped":{"ml":{"action":"escalate_human","cost":0},"legacy":{"action":"escalate_human","cost":0}}}]
    u=np.array([[.1,.1],[.6,.1]])
    return rows,oracle,decisions,u

def test_known_accounting_and_paired_draws():
    r,p,d,u=fixture()
    a,net=evaluate_choices(r,p,d,u,"capped","ml")
    b,net2=evaluate_choices(r,p,d,u,"capped","legacy")
    np.testing.assert_array_equal(net,[9200,-800]);np.testing.assert_array_equal(net,net2)
    assert a==b and a["expected_net_paise"]==4200 and a["spend_paise"]==800

def test_invalid_action_and_cost_rejected():
    r,p,d,u=fixture()
    d[1]["capped"]["ml"]={"action":"retry_payment","cost":800}
    with pytest.raises(AssertionError):evaluate_choices(r,p,d,u,"capped","ml")
    r,p,d,u=fixture();d[0]["capped"]["ml"]["cost"]=0
    with pytest.raises(AssertionError):evaluate_choices(r,p,d,u,"capped","ml")

def test_report_counts_and_arithmetic():
    x=json.loads((REPORTS/"stage7_policy_benchmark.json").read_text())
    assert x["selection_lock_sha256"]==sha256_file(LOCK)
    assert x["incoming_total"]==len(SCENARIOS)*N_WORLDS*N_EVENTS
    assert len(x["worlds"])==len(SCENARIOS)*N_WORLDS
    assert len({w["seed"] for w in x["worlds"]})==len(x["worlds"])
    assert x["outcome_draws_per_world"]==N_DRAWS
    for name,s in x["scenarios"].items():
        worlds=[w for w in x["worlds"] if w["scenario"]==name]
        assert s["events"]==s["eligible"]+s["blocked"]==sum(w["events"] for w in worlds)
        for reg in REGIMES:
            for p in POLICIES:
                m=s["regimes"][reg]["policies"][p]
                assert sum(m["actions"].values())==s["events"]
                assert m["acted"]<=s["eligible"]
                assert m["expected_net_paise"]==pytest.approx(sum(w["policies"][reg][p]["expected_net_paise"] for w in worlds))
                if reg=="capped":assert all(w["policies"][reg][p]["max_day_spend_paise"]<=DAILY_CAP for w in worlds)
            for base in ("retry","legacy"):
                pol=s["regimes"][reg]["policies"];comp=s["regimes"][reg]["ml_vs"][base]
                assert comp["expected_difference_paise"]==pytest.approx(pol["ml"]["expected_net_paise"]-pol[base]["expected_net_paise"])

def test_latency_report_actual_counts():
    r=json.loads((REPORTS/"stage7_latency.json").read_text())
    assert len(r["samples"])==160
    for name,n in (("single",120),("batch32",40)):
        m=r["results"][name];a=[s["latency_ms"] for s in r["samples"] if s["mode"]==name]
        assert len(a)==m["requests"]==n and all(t>0 for t in a)
        assert m["errors"]==0
        assert m["p95_ms"]==pytest.approx(np.percentile(a,95))
