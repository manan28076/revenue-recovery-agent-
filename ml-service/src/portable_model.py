"""Portable inference route for the released, frozen v1 XGBoost checkpoint.

The original joblib snapshots remain immutable evidence. The native UBJ
booster and separately exported fitted sklearn components are used at runtime.
Hashes are release-specific integrity identifiers, never predicted values.
"""
import joblib
from sklearn.pipeline import Pipeline
from xgboost import XGBClassifier

from .calibration import RecoveryProbabilityModel
from .preprocess import ARTIFACTS
from .split_data import sha256_file

FINAL_SHA = "67e5d59165f1e1c6658dc1f4a5e833ddd8f6426cf1880fdafbe2149b9cee529e"
BASE_SHA = "db3dcb7e7b076b9a7c402c01dbf0379b73aa1ac7773d94b69d5345beb798fa74"
NATIVE_SHA = "9d4937bf0d7f4b1b2aafdaf136a8da5005ba779e282b404dacabb4b6c81f85fa"
COMPONENT_SHA = "dafe8fe68fabc13e7a03f3aaa09f6d4ffed5865e9748cf7cb84a166120168309"
NATIVE = ARTIFACTS / "xgboost_estimator_v1.ubj"
COMPONENTS = ARTIFACTS / "recovery_portable_components_v1.joblib"


def _components():
    if sha256_file(COMPONENTS) != COMPONENT_SHA or sha256_file(NATIVE) != NATIVE_SHA:
        raise ValueError("Portable checkpoint integrity mismatch")
    # Trusted released files only. Hash verification is not pickle sandboxing.
    bundle = joblib.load(COMPONENTS)
    if (bundle["final_sha256"] != FINAL_SHA or bundle["base_sha256"] != BASE_SHA
        or bundle["native_sha256"] != NATIVE_SHA):
        raise ValueError("Portable checkpoint source mismatch")
    return bundle


def _pipeline(preprocess):
    estimator = XGBClassifier(n_jobs=2, device="cpu")
    estimator.load_model(NATIVE)
    if list(estimator.classes_) != [0, 1] or estimator.n_features_in_ != len(preprocess.get_feature_names_out()):
        raise ValueError("Portable checkpoint feature/class mismatch")
    return Pipeline([("preprocess", preprocess), ("model", estimator)])


def load_portable_base_model(meta):
    bundle = _components()
    if (meta["artifact_sha256"] != BASE_SHA
        or meta["native_estimator"]["sha256"] != NATIVE_SHA
        or meta["native_estimator"]["file"] != NATIVE.name
        or bundle["base_preprocess"].get_feature_names_out().tolist() != meta["transformed_feature_names"]):
        raise ValueError("Portable base metadata mismatch")
    return _pipeline(bundle["base_preprocess"])


def load_portable_final_model(lock):
    bundle = _components()
    if (lock["artifact_sha256"] != FINAL_SHA or lock["stage4_source"]["artifact_sha256"] != BASE_SHA
        or lock["family"] != "xgboost" or lock["calibration_method"] != "platt"
        or bundle["model_version"] != lock["model_version"]
        or bundle["calibrator"].describe() != lock["selected_calibrator"]):
        raise ValueError("Portable final metadata mismatch")
    return RecoveryProbabilityModel(_pipeline(bundle["final_preprocess"]),
                                    bundle["calibrator"], bundle["model_version"])
