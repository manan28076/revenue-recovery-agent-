"""Exact XGBoost TreeSHAP for the locked synthetic predictor, without refitting.

Contributions are in the uncalibrated model's log-odds, not probability points.
Sum transformed columns within each original feature (including indicators).
"""
import numpy as np
import pandas as pd
import xgboost as xgb
from scipy.special import expit
from threadpoolctl import threadpool_limits
from .config import FEATURE_COLUMNS, CATEGORICAL_FEATURES
from .model_metrics import positive_probability

METHOD = "xgboost_tree_shap_grouped_raw_margin_v1"

def feature_groups(preprocessor):
    names = list(preprocessor.get_feature_names_out())
    groups = []
    for name in names:
        prefix, leaf = name.split("__", 1)
        if prefix == "category":
            matches = [f for f in CATEGORICAL_FEATURES if leaf.startswith(f + "_")]
            if len(matches) != 1:
                raise ValueError("Unmapped category")
            group = matches[0]
        elif prefix == "missing":
            group = leaf.removeprefix("missingindicator_")
        elif prefix == "cycle" and leaf in ("hour_sin", "hour_cos"):
            group = "hour_of_day_utc"
        elif prefix in ("amount_log", "basic", "overdue", "frustration", "history_count"):
            group = leaf
        else:
            raise ValueError("Unmapped transformed feature")
        if group not in FEATURE_COLUMNS:
            raise ValueError("Unknown raw feature")
        groups.append(group)
    if set(groups) != set(FEATURE_COLUMNS) or len(names) != len(set(names)):
        raise ValueError("Feature group coverage mismatch")
    return groups

def explain_frame(model, frame: pd.DataFrame):
    """Returns exact grouped sums of transformed TreeSHAP, not recomputed group Shapley values."""
    if frame.empty or len(frame) > 2048:
        raise ValueError("Explanation batch must have 1–2048 rows")
    pipeline = model.base_model
    preprocessor = pipeline.named_steps["preprocess"]
    booster = pipeline.named_steps["model"].get_booster()
    groups = feature_groups(preprocessor)
    with threadpool_limits(limits=2):
        transformed = preprocessor.transform(frame)
        dm = xgb.DMatrix(transformed, nthread=2)
        contrib = booster.predict(dm, pred_contribs=True, approx_contribs=False)
        margins = booster.predict(dm, output_margin=True)
        raw = positive_probability(pipeline, frame)
        calibrated = positive_probability(model, frame)
    if contrib.shape != (len(frame), len(groups)+1) or not np.isfinite(contrib).all() or not np.isfinite(margins).all():
        raise ValueError("Invalid contribution shape")
    # Compare with the exact committed predictor, not an independent approximation.
    np.testing.assert_allclose(contrib.astype(float).sum(axis=1), margins, rtol=0, atol=5e-5)
    np.testing.assert_allclose(expit(margins.astype(float)), raw, rtol=0, atol=2e-6)
    np.testing.assert_allclose(model.calibrator.predict(raw), calibrated, rtol=0, atol=1e-12)
    columns = np.asarray(groups)
    grouped = np.column_stack([contrib[:, :-1][:, columns == f].astype(float).sum(axis=1) for f in FEATURE_COLUMNS])
    baseline = contrib[:, -1].astype(float)
    np.testing.assert_allclose(baseline + grouped.sum(axis=1), margins, rtol=0, atol=5e-5)
    return {"base_raw_margin": baseline, "raw_margin": margins.astype(float), "raw_probability": raw,
            "calibrated_probability": calibrated, "contributions": grouped}

def explanation_rows(model, frame):
    result = explain_frame(model, frame)
    return [{"action": frame.iloc[i]["recovery_action"],
             **{key: float(result[key][i]) for key in ("base_raw_margin","raw_margin","raw_probability","calibrated_probability")},
             "contributions":[{"feature": feature, "value": float(result["contributions"][i,j])}
                              for j,feature in enumerate(FEATURE_COLUMNS)]}
            for i in range(len(frame))]
