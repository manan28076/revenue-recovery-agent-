"""Protect runtime from platform-specific XGBoost snapshot loading."""
import joblib
import numpy as np
import pandas as pd
import pytest

from src import portable_model
from src.preprocess import feature_frame
from src.select_calibrated_model import load_final_model, VALIDATION_PREDICTIONS
from src.split_data import load_partition
from src.train_models import load_trusted_model
from src.model_reproducibility import assert_portable_probabilities, assert_refit_quality, PORTABLE_PROBABILITY_ATOL


def test_frozen_runtime_does_not_unpickle_xgboost_snapshots(monkeypatch):
    original_load = joblib.load

    def guarded(path, *args, **kwargs):
        from pathlib import Path
        assert Path(path).name not in ("recovery_probability_v1.joblib", "xgboost_v1.joblib")
        return original_load(path, *args, **kwargs)

    monkeypatch.setattr(joblib, "load", guarded)
    model, lock = load_final_model()
    base, _ = load_trusted_model("xgboost")
    val = feature_frame(load_partition("validation"))
    frozen = pd.read_csv(VALIDATION_PREDICTIONS, float_precision="round_trip")
    assert_portable_probabilities(model.predict_proba(val)[:, 1], frozen[lock["selected_candidate"]])
    assert_portable_probabilities(base.predict_proba(val)[:, 1], frozen["xgboost__identity"])


@pytest.mark.parametrize("name", ["COMPONENTS", "NATIVE"])
def test_tampered_portable_release_is_rejected(name, monkeypatch, tmp_path):
    bad = tmp_path / "bad.bin"
    bad.write_bytes(b"corrupted")
    monkeypatch.setattr(portable_model, name, bad)
    with pytest.raises(ValueError, match="integrity"):
        load_final_model()


def test_portable_gate_allows_roundoff_but_not_model_drift():
    probe = np.array([.01, .5, .99])
    assert_portable_probabilities(probe+PORTABLE_PROBABILITY_ATOL/2, probe)
    with pytest.raises(AssertionError):
        assert_portable_probabilities(probe+.0001, probe)
    with pytest.raises(ValueError):
        assert_portable_probabilities([.01, np.nan, .99], probe)


def test_refit_quality_gate_rejects_degradation():
    reference = {"log_loss": .5, "brier_score": .17, "roc_auc": .7}
    assert_refit_quality(dict(reference), reference)
    for key, bad in (("log_loss", .52), ("brier_score", .18), ("roc_auc", .68)):
        with pytest.raises(AssertionError):
            assert_refit_quality({**reference, key: bad}, reference)
