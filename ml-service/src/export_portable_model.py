"""One-time export from the original trusted checkpoint; never fits a model.

Run only in a compatible environment which can load the original snapshots.
The released bundle is pinned by SHA-256 in portable_model.py.
"""
import argparse
import json
from pathlib import Path

import joblib
import numpy as np
from sklearn.pipeline import Pipeline
from xgboost import XGBClassifier

from .calibration import RecoveryProbabilityModel
from .preprocess import ARTIFACTS, REPORTS, feature_frame
from .select_calibrated_model import FINAL, LOCK
from .split_data import load_partition, sha256_file


def export(output: Path):
    lock = json.loads(LOCK.read_text())
    meta = json.loads((REPORTS / "stage4_xgboost_training.json").read_text())
    base_path = ARTIFACTS / meta["artifact"]
    native = ARTIFACTS / meta["native_estimator"]["file"]
    if (sha256_file(FINAL) != lock["artifact_sha256"]
        or sha256_file(base_path) != meta["artifact_sha256"]
        or sha256_file(native) != meta["native_estimator"]["sha256"]
        or lock["stage4_source"]["artifact_sha256"] != meta["artifact_sha256"]
        or lock["family"] != "xgboost" or lock["calibration_method"] != "platt"):
        raise ValueError("Source artifact integrity mismatch")
    original = joblib.load(FINAL)
    original_base = joblib.load(base_path)
    estimator = XGBClassifier(n_jobs=2, device="cpu")
    estimator.load_model(native)
    for model in (original.base_model, original_base):
        if model.named_steps["model"].get_booster().save_raw(raw_format="ubj") != estimator.get_booster().save_raw(raw_format="ubj"):
            raise ValueError("Native booster differs from original checkpoint")
    final_preprocess = original.base_model.named_steps["preprocess"]
    base_preprocess = original_base.named_steps["preprocess"]
    bundle = {"model_version": original.model_version,
              "final_sha256": lock["artifact_sha256"],
              "base_sha256": meta["artifact_sha256"],
              "native_sha256": meta["native_estimator"]["sha256"],
              "final_preprocess": final_preprocess,
              "base_preprocess": base_preprocess,
              "calibrator": original.calibrator}
    if original.calibrator.describe() != lock["selected_calibrator"]:
        raise ValueError("Calibration lock mismatch")
    probe = feature_frame(load_partition("validation"))
    portable_base = Pipeline([("preprocess", base_preprocess), ("model", estimator)])
    portable = RecoveryProbabilityModel(
        Pipeline([("preprocess", final_preprocess), ("model", estimator)]),
        original.calibrator, original.model_version)
    np.testing.assert_array_equal(original_base.predict_proba(probe), portable_base.predict_proba(probe))
    np.testing.assert_array_equal(original.predict_proba(probe), portable.predict_proba(probe))
    if output.exists():
        raise FileExistsError("Refusing to overwrite an existing export")
    joblib.dump(bundle, output, compress=3)
    print(json.dumps({"validation_rows": len(probe), "native_booster_identical": True,
                      "raw_and_calibrated_predictions_exact": True,
                      "component_sha256": sha256_file(output)}, indent=2))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    export(parser.parse_args().output)
