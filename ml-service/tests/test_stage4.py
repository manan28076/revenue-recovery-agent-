"""Verify persisted Stage 4 artifacts without opening the held-out test outcomes."""
import json
import os
import numpy as np
import pandas as pd
import pytest
from threadpoolctl import threadpool_limits

from src.config import TARGET, FEATURE_COLUMNS
from src.split_data import SPLIT_DIR, load_partition, sha256_file
from src.preprocess import ARTIFACTS, REPORTS, feature_frame
from src.train_models import FAMILIES, GRIDS, fold_assignments, load_trusted_model, make_model_pipeline
from src.model_metrics import metrics, positive_probability, validate_probabilities
from src.evaluate_models import grouped_metrics
from src.model_reproducibility import assert_portable_probabilities, assert_refit_quality


@pytest.fixture(scope="module")
def train():
    return load_partition("train")


@pytest.fixture(scope="module")
def val():
    return load_partition("validation")


@pytest.fixture(scope="module")
def folds():
    return pd.read_csv(SPLIT_DIR / "cv_fold_assignments.csv")


def assert_metrics_close(actual, expected):
    assert actual.keys() == expected.keys()
    for k, v in expected.items():
        if isinstance(v, float):
            assert actual[k] == pytest.approx(v, abs=1e-12)
        else:
            assert actual[k] == v


def test_metrics_known_example():
    result = metrics([0, 0, 1, 1], [.1, .4, .6, .9])
    assert result["confusion_matrix"] == [[2, 0], [0, 2]]
    assert result["roc_auc"] == result["average_precision"] == 1.0
    assert result["brier_score"] == pytest.approx(.085)
    assert result["accuracy"] == result["recall"] == result["f1"] == 1.0


@pytest.mark.parametrize("p", [[0, np.nan], [0, np.inf], [-.01, .5], [.3, 1.01], [[.5], [.7]], [.2]])
def test_invalid_probability_vectors(p):
    with pytest.raises(ValueError, match="Invalid"):
        validate_probabilities(p, 2)


def test_single_class_subgroup_metrics():
    rec = grouped_metrics(np.array([0, 0]), np.array([.1, .2]), ["x", "x"])[0]
    assert rec["roc_auc"] is None and rec["average_precision"] is None
    assert rec["small_sample_warning"]
    assert rec["brier_score"] == pytest.approx(.025)


def test_grouped_cv_lock_and_no_holdout_overlap(train, folds):
    pd.testing.assert_frame_equal(folds, fold_assignments(train))
    assert folds.transaction_id.is_unique
    assert sorted(folds.fold.unique()) == [0, 1, 2, 3]
    assert folds.groupby("customer_id").fold.nunique().max() == 1
    assignments = pd.read_csv(SPLIT_DIR / "split_assignments.csv")
    heldout = assignments.loc[assignments.partition != "train"]
    assert not set(folds.customer_id) & set(heldout.customer_id)
    assert not set(folds.transaction_id) & set(heldout.transaction_id)
    assert set(folds.transaction_id) == set(train.transaction_id)
    assert sha256_file(SPLIT_DIR / "cv_fold_assignments.csv") == json.loads(
        (REPORTS / "stage4_cv_folds.json").read_text())["assignments_sha256"]
    for f in range(4):
        assert set(train.loc[folds.fold.eq(f), TARGET]) == {0, 1}


@pytest.mark.parametrize("family", FAMILIES)
def test_artifact_and_cv_predictions(family, train, folds):
    model, meta = load_trusted_model(family)
    assert meta["fit_partition"] == "train"
    assert not meta["test_used"] and not meta["robustness_used"]
    assert meta["train_rows"] == len(train)
    assert meta["raw_features"] == list(FEATURE_COLUMNS)
    assert len(meta["transformed_feature_names"]) == 55
    assert meta["classifier_classes"] == [0, 1]
    assert meta["candidate_count"] == len(GRIDS[family])
    best = min(meta["candidates"], key=lambda c: c["oof_metrics"]["log_loss"])
    assert best["params"] == meta["selected_params"]
    assert meta["candidates"][meta["selected_candidate_index"]] == best
    path = SPLIT_DIR / meta["oof_file"]
    assert sha256_file(path) == meta["oof_sha256"]
    oof = pd.read_csv(path, float_precision="round_trip")
    pd.testing.assert_frame_equal(oof[folds.columns], folds)
    np.testing.assert_array_equal(oof[TARGET], train[TARGET])
    assert_metrics_close(metrics(oof[TARGET], oof.probability), meta["selected_oof_metrics"])
    # Independently reproduce the learned scaler's training-only statistics.
    scaler = model.named_steps["preprocess"].named_steps["columns"].named_transformers_["basic"]
    np.testing.assert_allclose(scaler.mean_, train[["attempt_count", "diagnosis_confidence"]].mean())


@pytest.mark.parametrize("family", FAMILIES)
def test_reproducible_full_train_refit(family, train, val):
    saved, meta = load_trusted_model(family)
    fresh = make_model_pipeline(family, meta["selected_params"])
    probe = feature_frame(val if family == "xgboost" else val.iloc[:200])
    x_train = feature_frame(train)
    with threadpool_limits(limits=2):
        fresh.fit(x_train, train[TARGET])
        observed = positive_probability(fresh, probe)
        reference = positive_probability(saved, probe)
        if family != "xgboost":
            np.testing.assert_allclose(observed, reference, rtol=1e-9, atol=1e-10)
            return
        # The frozen booster must stay invariant (tested independently).
        # A fresh histogram-tree fit on a different build need not yield the
        # same trees. Check repeatability *on this machine* instead.
        second = make_model_pipeline(family, meta["selected_params"])
        second.fit(x_train, train[TARGET])
        repeated = positive_probability(second, probe)
    local_difference = float(np.max(np.abs(observed-repeated)))
    reference_difference = float(np.max(np.abs(observed-reference)))
    observed_metrics = metrics(val[TARGET], observed)
    reference_metrics = metrics(val[TARGET], reference)
    print("XGBoost refit: " + json.dumps({
        "validation_rows": len(val),
        "same_environment_max_abs_difference": local_difference,
        "original_checkpoint_max_abs_difference": reference_difference,
        "fresh_validation": {k: observed_metrics[k] for k in ("log_loss","roc_auc","brier_score")},
        "frozen_validation": {k: reference_metrics[k] for k in ("log_loss","roc_auc","brier_score")},
        "require_reference_match": os.environ.get("RR_REQUIRE_REFERENCE_REFIT") == "1"}))
    assert_portable_probabilities(observed, repeated)
    assert_refit_quality(observed_metrics, reference_metrics)
    # Use in the original training environment to retain the stricter
    # historical reference refit gate; never label another fit identical.
    if os.environ.get("RR_REQUIRE_REFERENCE_REFIT") == "1":
        np.testing.assert_allclose(observed, reference, rtol=1e-9, atol=1e-10)


def test_native_xgboost_roundtrip(val):
    from xgboost import XGBClassifier
    full, meta = load_trusted_model("xgboost")
    native = meta["native_estimator"]
    path = ARTIFACTS / native["file"]
    assert sha256_file(path) == native["sha256"]
    estimator = XGBClassifier()
    estimator.load_model(path)
    probe = feature_frame(val.iloc[:200])
    transformed = full.named_steps["preprocess"].transform(probe)
    np.testing.assert_array_equal(positive_probability(estimator, transformed),
                                  positive_probability(full, probe))


def test_validation_predictions_and_metrics(val):
    report = json.loads((REPORTS / "stage4_validation_metrics.json").read_text())
    assert report["validation_rows"] == len(val)
    assert not report["test_used"] and not report["robustness_used"]
    path = SPLIT_DIR / report["validation_predictions_file"]
    assert sha256_file(path) == report["validation_predictions_sha256"]
    df = pd.read_csv(path, float_precision="round_trip")
    pd.testing.assert_frame_equal(df[["transaction_id", "customer_id", TARGET]],
                                  val[["transaction_id", "customer_id", TARGET]])
    for family in FAMILIES:
        model, meta = load_trusted_model(family)
        assert report["artifact_sha256"][family] == meta["artifact_sha256"]
        with threadpool_limits(limits=2):
            probabilities = positive_probability(model, feature_frame(val))
        if family == "xgboost":
            assert_portable_probabilities(probabilities, df[family])
        else:
            np.testing.assert_allclose(df[family], probabilities, rtol=1e-9, atol=1e-10)
        assert_metrics_close(metrics(df[TARGET], df[family]), report["validation_models"][family])
        for subgroups in report["subgroups"][family].values():
            assert sum(r["n"] for r in subgroups) == len(val)
            assert sum(r["positive_count"] for r in subgroups) == val[TARGET].sum()
    assert report["lowest_validation_log_loss"] == min(
        FAMILIES, key=lambda f: report["validation_models"][f]["log_loss"])


def test_final_test_access_still_locked():
    with pytest.raises(ValueError, match="locked"):
        load_partition("test")
