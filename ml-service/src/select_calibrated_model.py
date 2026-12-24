"""Fit calibration on train OOF only; select once on validation, then lock artifact."""
from __future__ import annotations
import json
from pathlib import Path
import platform
import joblib
import numpy as np
import pandas as pd
from threadpoolctl import threadpool_limits
from .calibration import ProbabilityCalibrator, RecoveryProbabilityModel, METHODS, probability_report
from .config import TARGET, FEATURE_COLUMNS, DATASET_VERSION, ACTIONS
from .preprocess import ARTIFACTS, REPORTS, feature_frame, PREPROCESS_VERSION
from .split_data import SPLIT_DIR, load_partition, sha256_file
from .train_models import FAMILIES, load_trusted_model
from .model_metrics import positive_probability

MODEL_VERSION = "recovery-probability-v1.0.0"
LOCK = REPORTS / "stage5_selection_lock.json"
SELECTION = REPORTS / "stage5_validation_comparison.json"
FINAL = ARTIFACTS / "recovery_probability_v1.joblib"
VALIDATION_PREDICTIONS = SPLIT_DIR/"stage5_validation_predictions.csv"

def read_json(path):
    return json.loads(path.read_text())

def write_json(path, obj):
    path.write_text(json.dumps(obj,indent=2,allow_nan=False)+"\n")

def checked_oof(family, meta, train, folds):
    path = SPLIT_DIR/meta["oof_file"]
    if sha256_file(path) != meta["oof_sha256"]:
        raise ValueError("OOF checksum mismatch")
    oof = pd.read_csv(path,float_precision="round_trip")
    pd.testing.assert_frame_equal(oof[["transaction_id","customer_id","fold"]], folds)
    pd.testing.assert_frame_equal(oof[["transaction_id","customer_id",TARGET]],
                                  train[["transaction_id","customer_id",TARGET]])
    return oof

def load_final_model():
    lock = read_json(LOCK)
    if (lock["model_version"] != MODEL_VERSION or lock["dataset_version"] != DATASET_VERSION
        or lock["artifact"] != FINAL.name or lock["artifact_sha256"] != sha256_file(FINAL)
        or lock["selection_report_sha256"] != sha256_file(SELECTION)
        or lock["validation_predictions_sha256"] != sha256_file(VALIDATION_PREDICTIONS)
        or lock["split_manifest_sha256"] != sha256_file(SPLIT_DIR/"split_manifest.json")):
        raise ValueError("Final model integrity or selection lock mismatch")
    # Only load trusted local joblib artifacts. A hash is not a sandbox.
    from .portable_model import FINAL_SHA, load_portable_final_model
    # The released XGBoost snapshot has a native equivalent. Do not unpickle
    # its platform-specific booster or bypass portable integrity checks.
    if lock["artifact_sha256"] == FINAL_SHA:
        model = load_portable_final_model(lock)
    else:
        model = joblib.load(FINAL)
    if model.model_version != MODEL_VERSION or model.calibrator.method != lock["calibration_method"]:
        raise ValueError("Final wrapper metadata mismatch")
    return model,lock

def select_and_lock():
    if LOCK.exists():
        _, lock = load_final_model()
        print("Selection was already locked. Returning existing model without refitting.")
        return read_json(SELECTION), lock
    if (REPORTS/"stage5_holdout_metrics.json").exists() or (REPORTS/"stage5_holdout_started.json").exists():
        raise ValueError("Holdout opened; refusing reselection without a new experiment")
    train=load_partition("train")
    val=load_partition("validation")
    xv=feature_frame(val)
    yv=val[TARGET].to_numpy()
    yt=train[TARGET].to_numpy()
    if set(train.customer_id)&set(val.customer_id):
        raise ValueError("Training/validation group overlap")
    folds=pd.read_csv(SPLIT_DIR/"cv_fold_assignments.csv")
    stage4=read_json(REPORTS/"stage4_validation_metrics.json")
    stage4_path=SPLIT_DIR/stage4["validation_predictions_file"]
    if sha256_file(stage4_path)!=stage4["validation_predictions_sha256"]:
        raise ValueError("Stage 4 validation predictions checksum mismatch")
    raw_val=pd.read_csv(stage4_path,float_precision="round_trip")
    pd.testing.assert_frame_equal(raw_val[["transaction_id","customer_id",TARGET]],
                                  val[["transaction_id","customer_id",TARGET]])
    predictions=raw_val[["transaction_id","customer_id",TARGET]].copy()
    rows=[]; candidates={}; sources={}
    # Candidate families, calibration choices, primary score and tie break
    # are predefined. Dummy retained as baseline only (constant scores).
    for family in FAMILIES:
        base,meta=load_trusted_model(family)
        oof=checked_oof(family,meta,train,folds)
        with threadpool_limits(limits=2):
            pval=positive_probability(base,xv)
        np.testing.assert_allclose(pval,raw_val[family],atol=1e-10,rtol=1e-9)
        sources[family]={"artifact_sha256":meta["artifact_sha256"],"oof_sha256":meta["oof_sha256"]}
        for method in ("identity",) if family=="dummy" else METHODS:
            cal=ProbabilityCalibrator(method).fit(oof.probability.to_numpy(),yt)
            p=cal.predict(pval)
            name=family+"__"+method
            predictions[name]=p
            row={"candidate":name,"family":family,"method":method,
                 "eligible_for_selection":family!="dummy","calibrator":cal.describe(),
                 "validation_metrics":probability_report(yv,p)}
            rows.append(row)
            candidates[name]=RecoveryProbabilityModel(base,cal,MODEL_VERSION)
            print(f"{name}: validation log loss={row['validation_metrics']['log_loss']:.8f}, Brier={row['validation_metrics']['brier_score']:.8f}, ECE={row['validation_metrics']['ece_10_equal_width_bins']:.8f}",flush=True)
    ranked=sorted((r for r in rows if r["eligible_for_selection"]),
                 key=lambda r:(r["validation_metrics"]["log_loss"],
                               r["validation_metrics"]["brier_score"],r["candidate"]))
    winner=ranked[0]
    candidate=winner["candidate"]
    model=candidates[candidate]
    joblib.dump(model,FINAL,compress=3)
    restored=joblib.load(FINAL)
    np.testing.assert_array_equal(positive_probability(model,xv.iloc[:200]),
                                 positive_probability(restored,xv.iloc[:200]))
    predictions.to_csv(VALIDATION_PREDICTIONS,index=False,float_format="%.17g",lineterminator="\n")
    summary={"model_version":MODEL_VERSION,"fit_scope":"Stage 4 training OOF scores only; final base already fitted on all train",
             "validation_rows":len(val),"validation_customers":int(val.customer_id.nunique()),
             "calibration_fit_rows":len(train),"calibration_fit_customers":int(train.customer_id.nunique()),
             "selection_rule":"minimum validation log loss among non-dummy candidates; ties by Brier then candidate ID",
             "candidate_count":len(rows),"candidates":rows,"selected_candidate":candidate,
             "fit_sources":sources,"limitations":"OOF used for hyperparameter selection, not nested; calibration transfer from fold models to full-train models is approximate. Validation is selection data, not unbiased test. Synthetic only.",
             "test_used_for_selection":False,"robustness_used_for_selection":False}
    write_json(SELECTION,summary)
    lock={"model_version":MODEL_VERSION,"family":winner["family"],"calibration_method":winner["method"],
          "selected_candidate":candidate,"artifact":FINAL.name,"artifact_sha256":sha256_file(FINAL),
          "dataset_version":DATASET_VERSION,"preprocessing_version":PREPROCESS_VERSION,
          "raw_features":list(FEATURE_COLUMNS),"classes":[0,1],"action_contract":ACTIONS,
          "selection_report_sha256":sha256_file(SELECTION),
          "validation_predictions_sha256":sha256_file(VALIDATION_PREDICTIONS),
          "split_manifest_sha256":sha256_file(SPLIT_DIR/"split_manifest.json"),
          "stage4_source":sources[winner["family"]],"dummy_source":sources["dummy"],
          "selected_calibrator":winner["calibrator"],"dependencies":read_json(REPORTS/f"stage4_{winner['family']}_training.json")["dependencies"],
          "fit_partition":"train OOF","selection_partition":"validation",
          "holdout_evaluated_before_lock":False,"roundtrip_probe_rows":200,
          "roundtrip_exact":True,"scope":"Eligible synthetic action outcomes; not a real merchant model. No external actions.",
          "selection_policy":"Immutable checkpoint. Any post-holdout change requires new evaluation data."}
    # Exclusive create prevents accidental overwrite after holdout evaluation.
    with LOCK.open("x") as f:
        json.dump(lock,f,indent=2,allow_nan=False);f.write("\n")
    print("LOCKED:",candidate,"| artifact SHA-256:",lock["artifact_sha256"],flush=True)
    return summary,lock

if __name__=="__main__":
    from src.select_calibrated_model import select_and_lock as canonical
    canonical()
