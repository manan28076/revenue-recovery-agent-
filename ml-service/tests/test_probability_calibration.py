"""Calibration, immutable selection, serialization and held-out report verification."""
import json
import numpy as np
import pandas as pd
import pytest
from threadpoolctl import threadpool_limits

from src.calibration import ProbabilityCalibrator, METHODS, EPS, calibration_bins, probability_report
from src.config import TARGET, FEATURE_COLUMNS
from src.preprocess import feature_frame, REPORTS
from src.split_data import SPLIT_DIR, load_partition, sha256_file
from src.model_metrics import positive_probability
from src.model_reproducibility import assert_portable_probabilities
from src.train_models import load_trusted_model
from src.select_calibrated_model import (load_final_model, select_and_lock, LOCK, SELECTION, FINAL,
                                          VALIDATION_PREDICTIONS, read_json)
from src.evaluate_holdouts import RESULT, STARTED, DATASETS, group_bootstrap, evaluate_locked

@pytest.fixture(scope="module")
def toy():
    p=np.linspace(.01,.99,300)
    y=np.random.default_rng(123).binomial(1,p*.7+.1)
    return p,y

@pytest.mark.parametrize("method",METHODS)
def test_calibration_monotonic_and_finite(method,toy):
    p,y=toy
    cal=ProbabilityCalibrator(method).fit(p,y)
    q=cal.predict(np.linspace(0,1,100))
    assert np.all(np.isfinite(q)) and np.all(np.diff(q)>=-1e-12)
    assert np.all((q>=0)&(q<=1))
    if method!="identity": assert q.min()>=EPS and q.max()<=1-EPS
    else: np.testing.assert_array_equal(q,np.linspace(0,1,100))

@pytest.mark.parametrize("bad",[[0,np.nan],[-1,.5],[0,2]])
def test_calibrator_rejects_invalid_probability(toy,bad):
    p,y=toy
    with pytest.raises(ValueError):
        ProbabilityCalibrator("platt").fit(p,y).predict(bad)

def test_unfitted_unknown_single_class(toy):
    with pytest.raises(ValueError):ProbabilityCalibrator("unknown")
    with pytest.raises(ValueError):ProbabilityCalibrator("isotonic").predict(toy[0])
    with pytest.raises(ValueError):ProbabilityCalibrator("platt").fit([0,.1],[0,0])

def test_calibration_bins_boundaries():
    p=np.array([0,.1,.2,.9,1]);y=np.array([0,1,0,1,1])
    bins=calibration_bins(y,p)
    assert sum(b["n"] for b in bins)==5 and bins[-1]["n"]==2
    assert bins[3]["n"]==0 and bins[3]["observed_rate"] is None
    assert probability_report(y,p)["ece_10_equal_width_bins"]==pytest.approx(.24)

def test_bootstrap_paired_equal_and_deterministic():
    p=np.array([.2,.3,.5,.4,.9]);y=np.array([0,0,1,0,1]);g=np.array([1,1,2,3,3])
    s={"dummy":np.repeat(.4,5),"raw_selected_family":p,"final":p.copy()}
    a=group_bootstrap(y,s,g,repeats=20);b=group_bootstrap(y,s,g,repeats=20)
    assert a==b
    assert a["paired_final_minus_raw"]=={"log_loss":[0.,0.],"brier_score":[0.,0.]}

def test_selection_lock_hashes_and_rule():
    model,lock=load_final_model();report=read_json(SELECTION)
    ranked=sorted((r for r in report["candidates"] if r["eligible_for_selection"]),
                  key=lambda r:(r["validation_metrics"]["log_loss"],r["validation_metrics"]["brier_score"],r["candidate"]))
    assert len(report["candidates"])==7
    assert ranked[0]["candidate"]==lock["selected_candidate"]
    assert sha256_file(FINAL)==lock["artifact_sha256"]
    assert not report["test_used_for_selection"] and not report["robustness_used_for_selection"]
    assert lock["fit_partition"]=="train OOF" and lock["selection_partition"]=="validation"
    assert lock["raw_features"]==list(FEATURE_COLUMNS)
    assert model.calibrator.n_fit_==35036

def test_selection_guard_no_refit(monkeypatch):
    import src.select_calibrated_model as module
    def blocked(*args,**kwargs):raise AssertionError("Selection should not load data after lock")
    monkeypatch.setattr(module,"load_partition",blocked)
    h=sha256_file(LOCK)
    _,lock=select_and_lock()
    assert sha256_file(LOCK)==h and lock["roundtrip_exact"]

def test_tampered_lock_rejected(monkeypatch,tmp_path):
    import src.select_calibrated_model as module
    lock=read_json(LOCK);lock["artifact_sha256"]="0"*64
    path=tmp_path/"lock.json";path.write_text(json.dumps(lock))
    monkeypatch.setattr(module,"LOCK",path)
    with pytest.raises(ValueError, match="integrity"):module.load_final_model()

@pytest.fixture(scope="module")
def val():
    return load_partition("validation")

def test_final_wrapper_probabilities_match_frozen_validation(val):
    model,lock=load_final_model()
    x=feature_frame(val)
    expected=pd.read_csv(VALIDATION_PREDICTIONS,float_precision="round_trip")
    with threadpool_limits(limits=2):
        result=model.predict_proba(x)
    assert result.shape==(len(val),2)
    np.testing.assert_allclose(result.sum(axis=1),1)
    assert_portable_probabilities(result[:,1], expected[lock["selected_candidate"]])
    with pytest.raises(ValueError):model.predict_proba(x.assign(recovery_success=1))

@pytest.mark.parametrize("family",["logistic_regression","xgboost"])
def test_reproduce_calibration_candidates_from_training_oof(family,val):
    _,meta=load_trusted_model(family)
    oof=pd.read_csv(SPLIT_DIR/meta["oof_file"],float_precision="round_trip")
    raw=pd.read_csv(VALIDATION_PREDICTIONS,float_precision="round_trip")
    for method in METHODS:
        c=ProbabilityCalibrator(method).fit(oof.probability.to_numpy(),oof[TARGET].to_numpy())
        pred=c.predict(raw[family+"__identity"].to_numpy())
        np.testing.assert_allclose(pred,raw[family+"__"+method],rtol=1e-9,atol=1e-10)

@pytest.mark.parametrize("name",DATASETS)
def test_frozen_holdout_report_matches_predictions_and_counts(name):
    report=read_json(RESULT); d=report["datasets"][name]
    path=SPLIT_DIR/d["predictions_file"]
    assert sha256_file(path)==d["predictions_sha256"]
    frame=pd.read_csv(path,float_precision="round_trip")
    assert len(frame)==d["rows"] and frame.customer_id.nunique()==d["customers"]
    for k,m in d["metrics"].items():
        cm=probability_report(frame[TARGET].to_numpy(),frame[k].to_numpy())
        for score in ("log_loss","brier_score","roc_auc","average_precision","ece_10_equal_width_bins","positive_rate"):
            assert cm[score]==pytest.approx(m[score],abs=1e-12)
        assert sum(b["n"] for b in m["reliability_bins"])==len(frame)
    assert all(sum(sub["n"] for sub in subgroups)==len(frame) for subgroups in d["final_subgroups"].values())
    assert d["bootstrap"]["repeats"]==400

def test_holdout_marker_and_no_customer_overlap():
    report=read_json(RESULT); marker=read_json(STARTED)
    assert report["selection_lock_sha256"]==marker["selection_lock_sha256"]==sha256_file(LOCK)
    assert not report["selection_changed"]
    assignments=pd.read_csv(SPLIT_DIR/"split_assignments.csv")
    seen=set(assignments.loc[assignments.partition.ne("test"),"customer_id"])
    for n in DATASETS:
        f=pd.read_csv(SPLIT_DIR/report["datasets"][n]["predictions_file"])
        assert not seen&set(f.customer_id)
        seen.update(f.customer_id)
    assert report["total_rows"]==47440 and report["total_customers"]==8844

def test_holdout_rerun_reuses_report(monkeypatch):
    import src.evaluate_holdouts as module
    def blocked(*args,**kwargs):raise AssertionError("Holdout should reuse saved results")
    monkeypatch.setattr(module,"load_partition",blocked)
    assert evaluate_locked()==read_json(RESULT)
