from pathlib import Path
import json
from dataclasses import replace

import joblib
import numpy as np
import pandas as pd
import pytest
from sklearn.base import clone

from src.config import FEATURE_COLUMNS, TARGET, SCENARIOS
from src.generate_data import generate_dataset
from src.split_data import (make_assignments,verify_assignments,create_splits,load_partition,
                            SPLIT_DIR,RAW,RAW_MANIFEST,sha256_file)
from src.preprocess import (ARTIFACTS, REPORTS, DOMAIN, MISSING, make_preprocessor, feature_frame,
                            normalize_features, OPTIONAL_NUMERIC)

@pytest.fixture(scope="module")
def sample():
    return generate_dataset(replace(SCENARIOS[0],rows=500,customers=80))[0]

@pytest.fixture(scope="module")
def train():
    return load_partition("train")

@pytest.fixture(scope="module")
def val():
    return load_partition("validation")

@pytest.fixture(scope="module")
def pipe(train):
    return make_preprocessor().fit(feature_frame(train))

def test_partition_assignments_reproducible_ignore_labels_and_row_order(sample):
    x=make_assignments(sample)
    changed=sample.sample(frac=1,random_state=42).copy()
    changed[TARGET]=1-changed[TARGET]
    pd.testing.assert_frame_equal(x,make_assignments(changed))
    assert not x.equals(make_assignments(sample,seed=7))

def test_group_split_no_leakage_and_complete(sample):
    a=make_assignments(sample)
    counts=verify_assignments(sample,a)
    assert sum(c["rows"] for c in counts.values())==len(sample)
    assert a.groupby("customer_id").partition.nunique().max()==1

def test_detect_group_leakage(sample):
    a=make_assignments(sample)
    ix=a.index[a.customer_id.duplicated()][0]
    a.loc[ix,"partition"]="train" if a.loc[ix,"partition"]!="train" else "test"
    with pytest.raises(ValueError,match="Customer group"):
        verify_assignments(sample,a)

def test_reject_missing_and_wrong_customer(sample):
    a=make_assignments(sample)
    with pytest.raises(ValueError,match="coverage"):
        verify_assignments(sample,a.iloc[1:])
    a.loc[0,"customer_id"]="fake"
    with pytest.raises(ValueError,match="mapping"):
        verify_assignments(sample,a)

def test_real_split_locked_and_no_customer_overlap(train,val):
    m=json.loads((SPLIT_DIR/"split_manifest.json").read_text())
    assert m["partitions"]["train"]["rows"]==len(train)
    assert m["partitions"]["validation"]["rows"]==len(val)
    assert not set(train.customer_id)&set(val.customer_id)
    assignments=pd.read_csv(SPLIT_DIR/"split_assignments.csv")
    assert assignments.groupby("customer_id").partition.nunique().max()==1
    assert assignments.transaction_id.is_unique
    assert len(assignments)==50000
    with pytest.raises(ValueError,match="locked"):
        load_partition("test")

def test_locked_split_reproducible_and_no_silent_repartition(monkeypatch):
    paths = [SPLIT_DIR/"split_assignments.csv", SPLIT_DIR/"split_manifest.json"]
    before = {p: sha256_file(p) for p in paths}
    def reject_write(*args, **kwargs):
        raise AssertionError("Locked split replay must not write files")
    with monkeypatch.context() as m:
        m.setattr(Path, "write_text", reject_write)
        m.setattr(Path, "write_bytes", reject_write)
        assert create_splits()["assignment_sha256"] == before[paths[0]]
        with pytest.raises(ValueError, match="refuse"):
            create_splits(seed=123)
    assert {p: sha256_file(p) for p in paths} == before


def test_fresh_split_manifest_has_portable_bytes_and_rejects_changed_line_endings(tmp_path):
    create_splits(out=tmp_path)
    for name in ("split_assignments.csv", "split_manifest.json"):
        assert (tmp_path/name).read_bytes() == (SPLIT_DIR/name).read_bytes()
    p = tmp_path/"split_manifest.json"
    windows_bytes = p.read_bytes().replace(b"\n", b"\r\n")
    p.write_bytes(windows_bytes)
    with pytest.raises(ValueError, match="refuse"):
        create_splits(out=tmp_path)
    assert p.read_bytes() == windows_bytes

def test_no_metadata_or_target_in_predictor_frame(train):
    x=feature_frame(train)
    assert tuple(x.columns)==FEATURE_COLUMNS
    assert TARGET not in x and "customer_id" not in x and "transaction_id" not in x
    with pytest.raises(ValueError,match="exactly"):
        normalize_features(x.assign(recovery_success=1))

def test_transforms_are_finite_and_feature_order_stable(pipe,train,val):
    train_x=pipe.transform(feature_frame(train).iloc[:1000])
    val_x=pipe.transform(feature_frame(val).iloc[:1000])
    assert train_x.shape==val_x.shape==(1000,55)
    assert np.isfinite(train_x).all() and np.isfinite(val_x).all()
    names=pipe.get_feature_names_out()
    assert len(set(names))==55 and len(names)==train_x.shape[1]
    assert not any(TARGET in name or "customer_id" in name for name in names)

def test_train_fit_statistics_and_no_mutation_on_validation(pipe,train,val):
    col=pipe.named_steps["columns"].named_transformers_
    stats=col["basic"].mean_.copy()
    np.testing.assert_allclose(stats,train[["attempt_count","diagnosis_confidence"]].mean().to_numpy())
    assert col["frustration"].named_steps["impute"].statistics_[0]==train.frustration_score.median()
    altered=feature_frame(val.iloc[:30])
    altered["diagnosis_confidence"]=.5
    altered["amount_paise"]=20_000_000
    pipe.transform(altered)
    np.testing.assert_array_equal(stats,col["basic"].mean_)

def test_missing_optional_values_have_explicit_encoding(pipe,train):
    x=feature_frame(train.iloc[:1])
    for k in (*OPTIONAL_NUMERIC,"customer_payment_history"):
        x[k]=np.nan
    result=pipe.transform(x)
    names=pipe.get_feature_names_out().tolist()
    assert np.isfinite(result).all()
    for k in OPTIONAL_NUMERIC:
        idx=names.index("missing__missingindicator_"+k)
        assert result[0,idx]==1
    assert result[0,names.index("category__customer_payment_history___MISSING__")]==1

@pytest.mark.parametrize("col,value",[
    ("payment_method","unknown"),("amount_paise",-1),("amount_paise",np.inf),
    ("diagnosis_confidence",np.nan),("attempt_count",3),("is_subscription","yes"),
    ("customer_payment_history",MISSING),("hour_of_day_utc",24),("previous_recovery_attempts",-1),
    ("frustration_score",1.01),("days_overdue",60),
])
def test_invalid_inference_features_rejected(pipe,train,col,value):
    x=feature_frame(train.iloc[:1])
    x[col]=value
    with pytest.raises(ValueError):
        pipe.transform(x)

def test_known_category_unseen_in_training_supported(sample):
    # All allowed categories come from the contract; don't learn an unseen enum
    # from validation/test or silently handle invalid categories.
    x=feature_frame(sample)
    subset=x.loc[x.payment_method.ne("wallet")]
    p=make_preprocessor().fit(subset)
    probe=subset.iloc[:1].copy()
    probe["payment_method"]="wallet"
    names=p.get_feature_names_out().tolist()
    assert p.transform(probe)[0,names.index("category__payment_method_wallet")]==1

def test_clone_for_fresh_cv_fit(pipe,train):
    p=clone(pipe)
    with pytest.raises(Exception):
        p.transform(feature_frame(train.iloc[:10]))
    p.fit(feature_frame(train.iloc[:100]))
    assert np.isfinite(p.transform(feature_frame(train.iloc[100:110]))).all()

def test_amount_log_and_hour_cycle(pipe,train):
    x=feature_frame(train.iloc[:2])
    x["hour_of_day_utc"]=[0,23]
    z=pipe.transform(x)
    names=list(pipe.get_feature_names_out())
    i,j=names.index("cycle__hour_sin"),names.index("cycle__hour_cos")
    np.testing.assert_allclose(z[:,[i,j]],[[0,1],[np.sin(2*np.pi*23/24),np.cos(2*np.pi*23/24)]],atol=1e-12)

def test_saved_preprocessor_hash_and_roundtrip(val,pipe):
    meta=json.loads((REPORTS/"preprocessing_manifest.json").read_text())
    path=ARTIFACTS/"preprocessor.joblib"
    assert sha256_file(path)==meta["artifact_sha256"]
    assert meta["fit_partition"]=="train" and not meta["test_transformed"] and not meta["scenario_transformed"]
    restored=joblib.load(path)
    probe=feature_frame(val.iloc[:100])
    np.testing.assert_array_equal(restored.transform(probe),pipe.transform(probe))
