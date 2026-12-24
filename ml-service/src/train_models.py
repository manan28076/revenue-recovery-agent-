"""Stage 4 supervised training, using only the locked train partition.

Tune each model family using identical stratified, customer-grouped folds and
pooled out-of-fold log loss. Fit preprocessing fresh within every fold. Retain
selected candidates' train OOF probabilities for later calibration.
"""
from __future__ import annotations
import argparse
from pathlib import Path
import json
import time
import platform
from importlib.metadata import version
import hashlib

import joblib
import numpy as np
import pandas as pd
import sklearn
from sklearn.dummy import DummyClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.model_selection import StratifiedGroupKFold
from sklearn.pipeline import Pipeline
from threadpoolctl import threadpool_limits

from .config import DATASET_VERSION, FEATURE_COLUMNS, TARGET
from .split_data import SPLIT_DIR, load_partition, sha256_file
from .preprocess import ARTIFACTS, REPORTS, feature_frame, make_preprocessor, PREPROCESS_VERSION
from .model_metrics import metrics, positive_probability

ROOT=Path(__file__).resolve().parents[1]
MODEL_VERSION="stage4-uncalibrated-v1.0.0"
CV_SEED=20261229
N_FOLDS=4
FAMILIES=("dummy","logistic_regression","xgboost")
MODEL_SEED=20261230

# Predeclared, deliberately small search. No class weighting, oversampling,
# test inspection or early stopping on the validation/OOF fold. Fixed tree
# counts are tuned along with learning rate and regularization.
GRIDS={
    "dummy":[{"strategy":"prior"}],
    "logistic_regression":[{"C":c} for c in (.01,.1,1.0,10.0)],
    "xgboost":[
        {"max_depth":2,"n_estimators":180,"learning_rate":.07,"min_child_weight":5,"reg_lambda":3.0},
        {"max_depth":3,"n_estimators":180,"learning_rate":.07,"min_child_weight":5,"reg_lambda":3.0},
        {"max_depth":4,"n_estimators":180,"learning_rate":.07,"min_child_weight":7,"reg_lambda":3.0},
        {"max_depth":3,"n_estimators":300,"learning_rate":.035,"min_child_weight":7,"reg_lambda":4.0},
        {"max_depth":4,"n_estimators":300,"learning_rate":.035,"min_child_weight":10,"reg_lambda":5.0},
        {"max_depth":5,"n_estimators":150,"learning_rate":.07,"min_child_weight":10,"reg_lambda":5.0},
    ]
}

def make_model_pipeline(family: str, params: dict) -> Pipeline:
    if family=="dummy":
        estimator=DummyClassifier(**params)
    elif family=="logistic_regression":
        estimator=LogisticRegression(solver="lbfgs",max_iter=1000,random_state=MODEL_SEED,**params)
    elif family=="xgboost":
        from xgboost import XGBClassifier
        estimator=XGBClassifier(objective="binary:logistic",eval_metric="logloss",
            tree_method="hist",device="cpu",n_jobs=2,random_state=MODEL_SEED,
            subsample=.9,colsample_bytree=.9,verbosity=0,**params)
    else:
        raise ValueError("Unknown model family")
    return Pipeline([("preprocess",make_preprocessor()),("model",estimator)])

def fold_assignments(train: pd.DataFrame, seed: int=CV_SEED, n_splits: int=N_FOLDS) -> pd.DataFrame:
    if not train.transaction_id.is_unique:
        raise ValueError("Duplicate training transactions")
    splitter=StratifiedGroupKFold(n_splits=n_splits,shuffle=True,random_state=seed)
    y=train[TARGET].to_numpy()
    groups=train.customer_id.to_numpy()
    result=np.full(len(train),-1,dtype=int)
    for fold,(fit_idx,valid_idx) in enumerate(splitter.split(np.zeros(len(train)),y,groups)):
        if set(groups[fit_idx])&set(groups[valid_idx]):
            raise AssertionError("CV customer overlap")
        if len(set(y[fit_idx]))!=2 or len(set(y[valid_idx]))!=2:
            raise AssertionError("CV fold lacks one class")
        if np.any(result[valid_idx]!=-1):
            raise AssertionError("Duplicate OOF assignment")
        result[valid_idx]=fold
    if (result<0).any():
        raise AssertionError("Missing OOF assignment")
    frame=train[["transaction_id","customer_id"]].copy()
    frame["fold"]=result
    if frame.groupby("customer_id").fold.nunique().max()!=1:
        raise AssertionError("Customer split across CV folds")
    return frame

def lock_cv_folds(train: pd.DataFrame, out: Path=SPLIT_DIR, reports: Path=REPORTS):
    folds=fold_assignments(train)
    out.mkdir(exist_ok=True,parents=True);reports.mkdir(exist_ok=True,parents=True)
    path=out/"cv_fold_assignments.csv"
    encoded=folds.to_csv(index=False,lineterminator="\n").encode()
    if path.exists() and path.read_bytes()!=encoded:
        raise ValueError("Existing CV fold assignments differ; refuse to change locked folds")
    path.write_bytes(encoded)
    details={
        "method":"StratifiedGroupKFold on training labels; group=customer_id",
        "seed":CV_SEED,"n_folds":N_FOLDS,"train_rows":len(train),
        "split_manifest_sha256":sha256_file(SPLIT_DIR/"split_manifest.json"),
        "assignments_sha256":sha256_file(path),"customer_overlap":0,
        "folds":[{"fold":int(i),"rows":int(len(g)),"customers":int(g.customer_id.nunique()),
                  "positive_count":int(train.loc[g.index,TARGET].sum())}
                  for i,g in folds.groupby("fold",sort=True)]
    }
    meta_path=reports/"stage4_cv_folds.json"
    if meta_path.exists() and json.loads(meta_path.read_text())!=details:
        raise ValueError("Locked CV metadata differs")
    meta_path.write_text(json.dumps(details,indent=2)+"\n")
    return folds,details

def cv_candidate(family,params,x,y,folds):
    oof=np.full(len(y),np.nan)
    per_fold=[]
    start=time.perf_counter()
    for fold in sorted(np.unique(folds)):
        fit_mask=folds!=fold
        oof_mask=~fit_mask
        p=make_model_pipeline(family,params)
        # New preprocessing instance for every fold, including all learned imputation/scaling.
        with threadpool_limits(limits=2):
            p.fit(x.loc[fit_mask],y[fit_mask])
            predicted=positive_probability(p,x.loc[oof_mask])
        oof[oof_mask]=predicted
        m=metrics(y[oof_mask],predicted)
        per_fold.append({"fold":int(fold),"rows":int(sum(oof_mask)),
            "log_loss":m["log_loss"],"brier_score":m["brier_score"],"roc_auc":m["roc_auc"],
            "average_precision":m["average_precision"]})
    result=metrics(y,oof)
    return oof,{"params":params,"oof_metrics":result,"fold_metrics":per_fold,
                "mean_fold_log_loss":float(np.mean([m["log_loss"] for m in per_fold])),
                "std_fold_log_loss":float(np.std([m["log_loss"] for m in per_fold],ddof=0)),
                "elapsed_seconds":round(time.perf_counter()-start,3)}

def train_family(family: str) -> dict:
    if family not in FAMILIES:
        raise ValueError("Unknown family")
    train=load_partition("train")
    x=feature_frame(train);y=train[TARGET].to_numpy(dtype=int)
    assignments,cv_meta=lock_cv_folds(train)
    fold=assignments.fold.to_numpy()
    ARTIFACTS.mkdir(exist_ok=True,parents=True);REPORTS.mkdir(exist_ok=True,parents=True)
    progress=REPORTS/f"stage4_{family}_progress.log"
    logs=[]
    def log(message):
        print(message,flush=True);logs.append(message)
        progress.write_text("\n".join(logs)+"\n")
    log(f"{family}: {len(train):,} training rows, {train.customer_id.nunique():,} customers; {N_FOLDS} grouped folds")
    candidates=[];best_oof=None;best=None;best_index=None
    for index,params in enumerate(GRIDS[family]):
        start=time.perf_counter()
        oof,info=cv_candidate(family,params,x,y,fold)
        candidates.append(info)
        loss=info["oof_metrics"]["log_loss"]
        log(f"Candidate {index+1}/{len(GRIDS[family])} {params}: OOF log loss={loss:.6f}, Brier={info['oof_metrics']['brier_score']:.6f}, elapsed={time.perf_counter()-start:.2f}s")
        if best is None or loss<best["oof_metrics"]["log_loss"]:
            best=info;best_oof=oof.copy();best_index=index
    assert best is not None and best_oof is not None
    log(f"Selected candidate {best_index+1} by minimum pooled training OOF log loss; fitting on all training rows")
    model=make_model_pipeline(family,best["params"])
    start=time.perf_counter()
    with threadpool_limits(limits=2):
        model.fit(x,y)
    fit_seconds=round(time.perf_counter()-start,3)
    path=ARTIFACTS/f"{family}_v1.joblib"
    joblib.dump(model,path,compress=3)
    restored=joblib.load(path) # Trusted artifact created immediately above.
    probe=x.iloc[:100]
    np.testing.assert_array_equal(positive_probability(restored,probe),positive_probability(model,probe))
    oof_path=SPLIT_DIR/f"stage4_oof_{family}.csv"
    oof_frame=assignments.copy()
    oof_frame[TARGET]=y
    oof_frame["probability"]=best_oof
    oof_frame.to_csv(oof_path,index=False,lineterminator="\n",float_format="%.17g")
    native=None
    if family=="xgboost":
        native_path=ARTIFACTS/"xgboost_estimator_v1.ubj"
        model.named_steps["model"].save_model(native_path)
        native={"file":native_path.name,"sha256":sha256_file(native_path),
                "note":"Estimator only; use full joblib pipeline for raw features."}
    dependencies={"python":platform.python_version(),"scikit_learn":sklearn.__version__,
                  "numpy":np.__version__,"pandas":pd.__version__,"joblib":joblib.__version__}
    if family=="xgboost":
        import xgboost
        dependencies["xgboost"]=xgboost.__version__
    meta={
        "family":family,"model_version":MODEL_VERSION,"dataset_version":DATASET_VERSION,
        "preprocessing_version":PREPROCESS_VERSION,"dependencies":dependencies,
        "train_rows":len(train),"train_customers":int(train.customer_id.nunique()),
        "train_positive_rate":float(y.mean()),"fit_partition":"train",
        "split_manifest_sha256":sha256_file(SPLIT_DIR/"split_manifest.json"),
        "cv_assignment_sha256":cv_meta["assignments_sha256"],
        "selection_metric":"pooled training out-of-fold log loss (lower is better)",
        "candidate_count":len(candidates),"candidates":candidates,"selected_candidate_index":best_index,
        "selected_params":best["params"],"selected_oof_metrics":best["oof_metrics"],
        "artifact":path.name,"artifact_sha256":sha256_file(path),
        "native_estimator":native,"oof_file":oof_path.name,"oof_sha256":sha256_file(oof_path),
        "transformed_feature_names":model.named_steps["preprocess"].get_feature_names_out().tolist(),
        "raw_features":list(FEATURE_COLUMNS),"classifier_classes":[int(v) for v in model.classes_],
        "final_training_seconds":fit_seconds,"roundtrip_probe_rows":100,"roundtrip_identical":True,
        "test_used":False,"robustness_used":False,
        "calibration_status":"uncalibrated; training OOF predictions available for Stage 5",
        "notes":"No class balancing or outer-fold early stopping. Selected hyperparameters and OOF estimates use the same train CV, so held-out validation is required. Synthetic data only."
    }
    (REPORTS/f"stage4_{family}_training.json").write_text(json.dumps(meta,indent=2)+"\n")
    log(f"Saved {path.name}; final full-train fit {fit_seconds:.3f}s; 100-probe serialization verification passed")
    return meta

def load_trusted_model(family: str):
    if family not in FAMILIES:
        raise ValueError("Unknown family")
    meta=json.loads((REPORTS/f"stage4_{family}_training.json").read_text())
    path=ARTIFACTS/meta["artifact"]
    if (meta["family"]!=family or meta["model_version"]!=MODEL_VERSION
            or meta["artifact_sha256"]!=sha256_file(path)
            or meta["split_manifest_sha256"]!=sha256_file(SPLIT_DIR/"split_manifest.json")
            or meta["cv_assignment_sha256"]!=sha256_file(SPLIT_DIR/"cv_fold_assignments.csv")):
        raise ValueError("Model metadata/artifact hash mismatch")
    # Only load locally generated, trusted joblib files. SHA integrity does not
    # make untrusted pickle files safe.
    if family == "xgboost":
        from .portable_model import BASE_SHA, load_portable_base_model
        if meta["artifact_sha256"] == BASE_SHA:
            return load_portable_base_model(meta), meta
    return joblib.load(path),meta

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("family",choices=(*FAMILIES,"all"))
    args=parser.parse_args()
    # Canonical module names for pickle stability.
    from src.train_models import train_family as canonical_train
    for f in FAMILIES if args.family=="all" else (args.family,):
        canonical_train(f)

if __name__=="__main__":
    main()
