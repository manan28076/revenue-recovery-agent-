"""Recompute predictions on every frozen holdout, without fitting or changing the checkpoint."""
import argparse,json
from pathlib import Path
import numpy as np
import pandas as pd
from threadpoolctl import threadpool_limits
from .evaluate_holdouts import DATASETS,load_scenario
from .select_calibrated_model import load_final_model,LOCK
from .split_data import load_partition,sha256_file,SPLIT_DIR,RAW_MANIFEST
from .preprocess import feature_frame,REPORTS
from .model_metrics import positive_probability
from .calibration import probability_report
from .config import TARGET

def main():
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--report",type=Path,default=REPORTS/"phase2_stage7"/"model_reverification.json")
    args=p.parse_args()
    model,lock=load_final_model()
    prior=json.loads((REPORTS/"stage5_holdout_metrics.json").read_text())
    if prior["selection_lock_sha256"]!=sha256_file(LOCK):raise ValueError("Report selection mismatch")
    manifest=json.loads(RAW_MANIFEST.read_text())
    checks={}
    prior_customers=set(load_partition("train").customer_id)|set(load_partition("validation").customer_id)
    for name in DATASETS:
        data=load_partition("test",allow_test=True) if name=="standard_test" else load_scenario(name,manifest)
        evidence=prior["datasets"][name]
        path=SPLIT_DIR/evidence["predictions_file"]
        if sha256_file(path)!=evidence["predictions_sha256"]:raise ValueError("Frozen predictions changed")
        saved=pd.read_csv(path)
        pd.testing.assert_frame_equal(data[["transaction_id","customer_id",TARGET,"recovery_action"]].reset_index(drop=True),saved[["transaction_id","customer_id",TARGET,"recovery_action"]],check_dtype=False)
        if prior_customers.intersection(data.customer_id):raise ValueError("Customer group overlap")
        prior_customers.update(data.customer_id)
        with threadpool_limits(limits=2):
            computed=positive_probability(model,feature_frame(data))
        err=float(np.max(np.abs(computed-saved.final.to_numpy())))
        if err>1e-10:raise ValueError(f"Prediction disagreement {name}: {err}")
        metrics=probability_report(data[TARGET].to_numpy(),computed)
        names=["roc_auc","average_precision","log_loss","brier_score","ece_10_equal_width_bins"]
        for key in names:
            if abs(metrics[key]-evidence["metrics"]["final"][key])>1e-10:raise ValueError(f"Metric mismatch {name} {key}")
        checks[name]={"rows":len(data),"maximum_absolute_probability_difference":err,"metrics":{k:metrics[k] for k in names}}
        print(f"PASS {name}: {len(data)} predictions recomputed, maximum absolute difference {err:.3g}",flush=True)
    result={"scope":"unchanged frozen synthetic holdouts, no fitting or selection","model_artifact_sha256":lock["artifact_sha256"],
            "total_recomputed_predictions":sum(d["rows"] for d in checks.values()),"datasets":checks,"passed":True}
    args.report.parent.mkdir(parents=True,exist_ok=True)
    args.report.write_text(json.dumps(result,indent=2)+"\n")

if __name__=="__main__":main()
