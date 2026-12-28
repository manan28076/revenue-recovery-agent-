"""Offline global diagnostic for the frozen model; does not refit or tune."""
from pathlib import Path
import json
import numpy as np
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from .config import FEATURE_COLUMNS
from .explain_model import explain_frame, METHOD
from .select_calibrated_model import load_final_model
from .split_data import load_partition
from .preprocess import feature_frame, REPORTS

def generate(out=None):
    out=Path(out or REPORTS/"phase3_stage1")
    out.mkdir(parents=True,exist_ok=True)
    model,lock=load_final_model()
    validation=load_partition("validation")
    sample=validation.sample(n=min(1024,len(validation)), random_state=20261224)
    frame=feature_frame(sample)
    result=explain_frame(model,frame)
    values=result["contributions"]
    error=np.abs(result["base_raw_margin"]+values.sum(axis=1)-result["raw_margin"])
    ranking=sorted([{"feature":f,"mean_abs_grouped_shap":float(np.abs(values[:,i]).mean()),
                     "mean_signed_grouped_shap":float(values[:,i].mean())}
                    for i,f in enumerate(FEATURE_COLUMNS)],key=lambda r:-r["mean_abs_grouped_shap"])
    index=0
    local={"action":str(frame.iloc[index]["recovery_action"]),
           **{k:float(result[k][index]) for k in ("base_raw_margin","raw_margin","raw_probability","calibrated_probability")},
           "contributions":[{"feature":f,"value":float(values[index,i])} for i,f in enumerate(FEATURE_COLUMNS)]}
    report={"method":METHOD,"units":"uncalibrated_log_odds","model_version":lock["model_version"],
            "artifact_sha256":lock["artifact_sha256"],"scope":"synthetic_validation_diagnostic",
            "sample_seed":20261224,"sample_rows":len(sample),"validation_rows":len(validation),
            "raw_features":len(FEATURE_COLUMNS),"max_abs_additivity_error":float(error.max()),
            "importance":ranking,"example":local,
            "limitation":"Mean absolute sums of transformed-column TreeSHAP within each raw feature. This is not group Shapley recomputation, causal importance, probability-point change, or real-merchant validation. No model refit, selection, or holdout tuning."}
    (out/"global_explanation.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
    chart=ranking[::-1]
    fig,ax=plt.subplots(figsize=(9,7))
    ax.barh([r["feature"].replace("_"," ") for r in chart],[r["mean_abs_grouped_shap"] for r in chart],color="#168779")
    ax.set(xlabel="Mean absolute grouped TreeSHAP (raw log-odds)",title=f"Frozen model feature attribution | {len(sample):,} synthetic validation rows")
    ax.spines[["top","right"]].set_visible(False);fig.tight_layout();fig.savefig(out/"global_explanation.png",dpi=150);plt.close(fig)
    print(f"Explained {len(sample)} rows; {len(FEATURE_COLUMNS)} grouped features; maximum additive error {error.max():.8g}")
    print("Top five:",[(r["feature"],round(r["mean_abs_grouped_shap"],5)) for r in ranking[:5]])
    return report

if __name__=="__main__":
    generate()
