"""Strict v1 feature contract and train-only reusable sklearn preprocessing."""
from __future__ import annotations
from pathlib import Path
import hashlib
import json
import platform

import joblib
import numpy as np
import pandas as pd
import sklearn
from sklearn.compose import ColumnTransformer
from sklearn.impute import SimpleImputer, MissingIndicator
from sklearn.pipeline import Pipeline
from sklearn.preprocessing import FunctionTransformer, OneHotEncoder, StandardScaler

from .config import (FEATURE_COLUMNS, OPTIONAL_FEATURES, NUMERIC_FEATURES, CATEGORICAL_FEATURES,
    STATUSES, FAILURE_CODES, ROOT_CAUSES, PAYMENT_METHODS, CHECKOUT_STAGES, HISTORY_BANDS, ACTIONS,
    DATASET_VERSION)
from .split_data import load_partition, SPLIT_DIR, sha256_file

ROOT = Path(__file__).resolve().parents[1]
ARTIFACTS = ROOT / "artifacts"
REPORTS = ROOT / "reports"
PREPROCESS_VERSION = "preprocess-v1.0.0"
MISSING = "__MISSING__"
DOMAIN = {
    "status": list(STATUSES), "failure_code": list(FAILURE_CODES),
    "root_cause": list(ROOT_CAUSES), "payment_method": list(PAYMENT_METHODS),
    "checkout_stage": list(CHECKOUT_STAGES), "is_subscription": ["false","true"],
    "customer_payment_history": [*HISTORY_BANDS, MISSING],
    "recovery_action": list(ACTIONS),
    "day_of_week_utc": ["Monday","Tuesday","Wednesday","Thursday","Friday","Saturday","Sunday"],
}
RANGES = {
    "amount_paise": (1000,20_000_000,True), "attempt_count": (0,2,True),
    "days_overdue": (1,30,True), "diagnosis_confidence": (.5,1,False),
    "frustration_score": (0,1,False), "previous_recovery_attempts": (0,None,True),
    "hour_of_day_utc": (0,23,True),
}
OPTIONAL_NUMERIC = ("days_overdue","frustration_score","previous_recovery_attempts")

def feature_frame(raw: pd.DataFrame) -> pd.DataFrame:
    """Explicitly select predictors; target, IDs and metadata never reach model."""
    absent = set(FEATURE_COLUMNS) - set(raw.columns)
    if absent:
        raise ValueError(f"Missing predictor columns: {sorted(absent)}")
    return raw[list(FEATURE_COLUMNS)].copy()

def normalize_features(x: pd.DataFrame) -> pd.DataFrame:
    """Require exact feature contract. Validate raw units/types and known enums.

    Unknown enum values and invalid fields fail closed for later safe deferral;
    optional missing values are preserved. No inferred 0 for absent history.
    """
    if not isinstance(x,pd.DataFrame) or not x.columns.is_unique or set(x.columns) != set(FEATURE_COLUMNS):
        raise ValueError("Input must be a DataFrame with exactly the 16 model features")
    if x.empty:
        raise ValueError("Empty inference batch")
    result = pd.DataFrame(index=x.index)
    for name in NUMERIC_FEATURES:
        series = x[name]
        present = series.dropna()
        if any(isinstance(v,(bool,np.bool_)) for v in present):
            raise ValueError(f"Boolean is not valid for numeric {name}")
        try:
            s = pd.to_numeric(series, errors="raise").astype(float)
        except (TypeError,ValueError) as exc:
            raise ValueError(f"Invalid numeric {name}") from exc
        if name not in OPTIONAL_FEATURES and s.isna().any():
            raise ValueError(f"Missing required {name}")
        values = s.dropna().to_numpy()
        lo,hi,integer = RANGES[name]
        if (not np.isfinite(values).all() or (values<lo).any()
                or (hi is not None and (values>hi).any())
                or (integer and not np.equal(values,np.floor(values)).all())):
            raise ValueError(f"Invalid range or type for {name}")
        result[name] = s
    for name in CATEGORICAL_FEATURES:
        s = x[name].astype(object).copy()
        if name == "is_subscription":
            def bool_value(v):
                if isinstance(v,(bool,np.bool_)):
                    return "true" if v else "false"
                raise ValueError("is_subscription must be a boolean")
            if s.isna().any():
                raise ValueError("Missing required is_subscription")
            s = s.map(bool_value)
        else:
            if name not in OPTIONAL_FEATURES and s.isna().any():
                raise ValueError(f"Missing required {name}")
            # Reserved missing sentinel is not a valid supplied category.
            allowed = set(DOMAIN[name]) - {MISSING}
            if not s.dropna().isin(allowed).all():
                raise ValueError(f"Unknown category for {name}")
        result[name] = s.where(s.notna(), np.nan)
    return result[list(FEATURE_COLUMNS)]

def same_names(_transformer, input_features):
    return np.asarray(input_features,dtype=object)

def hour_cycle(x):
    h = np.asarray(x,dtype=float).reshape(-1)
    angle = 2*np.pi*h/24
    return np.column_stack([np.sin(angle),np.cos(angle)])

def hour_names(_transformer, _input_features):
    return np.array(["hour_sin","hour_cos"],dtype=object)

def make_preprocessor() -> Pipeline:
    """Always construct an unfitted instance for each CV fold/training pipeline."""
    cat = Pipeline([
        ("impute",SimpleImputer(strategy="constant", fill_value=MISSING)),
        # Domains are fixed by the input schema, not learned from held-out rows.
        ("encode",OneHotEncoder(categories=[DOMAIN[c] for c in CATEGORICAL_FEATURES],
                                handle_unknown="error", sparse_output=False, dtype=np.float64)),
    ])
    columns = ColumnTransformer([
        ("amount_log",Pipeline([("log",FunctionTransformer(np.log1p,feature_names_out="one-to-one")),
                                ("scale",StandardScaler())]),["amount_paise"]),
        ("basic",StandardScaler(),["attempt_count","diagnosis_confidence"]),
        ("overdue",Pipeline([("impute",SimpleImputer(strategy="constant",fill_value=0)),("scale",StandardScaler())]),["days_overdue"]),
        ("frustration",Pipeline([("impute",SimpleImputer(strategy="median",keep_empty_features=True)),("scale",StandardScaler())]),["frustration_score"]),
        ("history_count",Pipeline([("impute",SimpleImputer(strategy="median",keep_empty_features=True)),
                                   ("log",FunctionTransformer(np.log1p,feature_names_out="one-to-one")),
                                   ("scale",StandardScaler())]),["previous_recovery_attempts"]),
        ("missing",MissingIndicator(features="all",error_on_new=False),list(OPTIONAL_NUMERIC)),
        ("cycle",FunctionTransformer(hour_cycle,feature_names_out=hour_names),["hour_of_day_utc"]),
        ("category",cat,list(CATEGORICAL_FEATURES)),
    ], remainder="drop", sparse_threshold=0, verbose_feature_names_out=True)
    return Pipeline([("contract",FunctionTransformer(normalize_features,feature_names_out=same_names)),
                     ("columns",columns)])

def prepare(artifact_dir: Path = ARTIFACTS, reports: Path = REPORTS) -> dict:
    train = load_partition("train")
    valid = load_partition("validation")
    train_x, valid_x = feature_frame(train), feature_frame(valid)
    pipe = make_preprocessor()
    transformed_train = pipe.fit_transform(train_x)  # exclusively fit on train
    transformed_val = pipe.transform(valid_x)      # validation transform, no label use
    names = pipe.get_feature_names_out().tolist()
    if (not np.isfinite(transformed_train).all() or not np.isfinite(transformed_val).all()
            or transformed_train.shape[1] != len(names) or transformed_val.shape[1] != len(names)
            or len(names)!=len(set(names))):
        raise AssertionError("Invalid transformed matrix")
    artifact_dir.mkdir(exist_ok=True,parents=True)
    reports.mkdir(exist_ok=True,parents=True)
    path = artifact_dir / "preprocessor.joblib"
    joblib.dump(pipe,path,compress=3)
    restored = joblib.load(path)  # trusted local file just created
    probe = valid_x.iloc[:100]
    np.testing.assert_array_equal(restored.transform(probe),pipe.transform(probe))
    col = pipe.named_steps["columns"].named_transformers_
    meta = {
        "version":PREPROCESS_VERSION,"dataset_version":DATASET_VERSION,
        "split_manifest_sha256":sha256_file(SPLIT_DIR/"split_manifest.json"),
        "artifact":path.name,"artifact_sha256":sha256_file(path),
        "python":platform.python_version(),"scikit_learn":sklearn.__version__,
        "numpy":np.__version__,"pandas":pd.__version__,"joblib":joblib.__version__,
        "fit_partition":"train","raw_features":list(FEATURE_COLUMNS),"transformed_features":names,
        "train_shape":list(transformed_train.shape),"validation_shape":list(transformed_val.shape),
        "test_transformed":False,"scenario_transformed":False,
        "finite_train":bool(np.isfinite(transformed_train).all()),
        "finite_validation":bool(np.isfinite(transformed_val).all()),
        "serialization_probe_rows":len(probe),"serialization_transforms_identical":True,
        "train_fit_statistics":{
            "log_amount_mean":float(col["amount_log"].named_steps["scale"].mean_[0]),
            "basic_mean":col["basic"].mean_.tolist(),
            "frustration_median":float(col["frustration"].named_steps["impute"].statistics_[0]),
            "prior_recovery_count_median":float(col["history_count"].named_steps["impute"].statistics_[0]),
        },
        "training_use":"Rebuild an unfitted make_preprocessor() within each model CV fold; reference artifact only."
    }
    (reports/"preprocessing_manifest.json").write_text(json.dumps(meta,indent=2)+"\n")
    return meta

if __name__ == "__main__":
    # Use canonical import names for pickle/joblib portability across processes.
    from src.preprocess import prepare as canonical_prepare
    print(json.dumps(canonical_prepare(),indent=2))
