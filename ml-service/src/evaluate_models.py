"""Stage 4: compare frozen, uncalibrated models on validation only."""
from pathlib import Path
import json

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import pandas as pd
from sklearn.metrics import roc_curve, precision_recall_curve
from threadpoolctl import threadpool_limits

from .config import TARGET
from .split_data import load_partition, SPLIT_DIR, sha256_file
from .preprocess import feature_frame, REPORTS
from .train_models import FAMILIES, load_trusted_model
from .model_metrics import metrics, positive_probability

ROOT=Path(__file__).resolve().parents[1]
DISPLAY={"dummy":"Dummy prior","logistic_regression":"Logistic regression","xgboost":"XGBoost"}
COLORS={"dummy":"#94a3b8","logistic_regression":"#087f8c","xgboost":"#be8541"}

def grouped_metrics(y,p,groups):
    """Descriptive subgroup probability metrics with undefined AUC represented as null."""
    result=[]
    for category in sorted(pd.Series(groups).dropna().unique().tolist(),key=str):
        mask=np.asarray(groups)==category
        m=metrics(y[mask],p[mask])
        result.append({"value":str(category),"n":m["n"],
                       "positive_count":m["positive_count"],"positive_rate":m["positive_rate"],
                       "mean_predicted_probability":m["mean_predicted_probability"],
                       "roc_auc":m["roc_auc"],"average_precision":m["average_precision"],
                       "brier_score":m["brier_score"],"log_loss":m["log_loss"],
                       "small_sample_warning":m["n"]<100 or min(m["positive_count"],m["n"]-m["positive_count"])<20})
    return result

def visualize(y,predictions,results,subgroups,reports):
    plt.rcParams.update({"font.size":10,"axes.spines.top":False,"axes.spines.right":False,
                         "axes.titleweight":"semibold","figure.facecolor":"white"})
    names=[DISPLAY[f] for f in FAMILIES]
    colors=[COLORS[f] for f in FAMILIES]
    files=["stage4_01_probability_metrics.png","stage4_02_roc_pr.png",
           "stage4_03_confusion_matrices.png","stage4_04_action_subgroup_brier.png"]
    fig,axes=plt.subplots(1,2,figsize=(10.6,4.3))
    for ax,metric,title in zip(axes,["log_loss","brier_score"],["Log loss ↓","Brier score ↓"]):
        values=[results[f][metric] for f in FAMILIES]
        bars=ax.bar(names,values,color=colors,width=.62)
        ax.bar_label(bars,labels=[f"{x:.4f}" for x in values],padding=4)
        ax.set_ylim(0,max(values)*1.18)
        ax.set_title(title)
        ax.set_ylabel("Lower is better")
        ax.tick_params(axis="x",labelrotation=16)
    fig.suptitle(f"Uncalibrated probability quality · validation only (n={len(y):,})",fontweight="bold",fontsize=13)
    fig.tight_layout();fig.savefig(reports/files[0],dpi=150,bbox_inches="tight");plt.close(fig)

    fig,axes=plt.subplots(1,2,figsize=(10.2,4.4))
    axes[0].plot([0,1],[0,1],color="#9ca3af",linestyle="--",linewidth=1,label="Chance")
    axes[1].axhline(float(np.mean(y)),color="#9ca3af",linestyle="--",linewidth=1,label=f"Prevalence {np.mean(y):.1%}")
    for f,p in predictions.items():
        false_positive,true_positive,_=roc_curve(y,p)
        precision,recall,_=precision_recall_curve(y,p)
        axes[0].plot(false_positive,true_positive,color=COLORS[f],linewidth=1.8,
                     label=f"{DISPLAY[f]} ({results[f]['roc_auc']:.3f})")
        axes[1].step(recall[::-1],precision[::-1],where="pre",color=COLORS[f],linewidth=1.65,
                     label=f"{DISPLAY[f]} (AP {results[f]['average_precision']:.3f})")
    axes[0].set(xlabel="False-positive rate",ylabel="True-positive rate",title="ROC curve",xlim=(0,1),ylim=(0,1.03))
    axes[1].set(xlabel="Recall",ylabel="Precision",title="Precision–recall curve",xlim=(0,1),ylim=(0,1.03))
    axes[0].legend(loc="lower right",frameon=False,fontsize=8)
    axes[1].legend(loc="upper right",frameon=False,fontsize=8)
    fig.suptitle("Uncalibrated ranking performance · synthetic validation outcomes",fontweight="bold",fontsize=13)
    fig.tight_layout();fig.savefig(reports/files[1],dpi=150,bbox_inches="tight");plt.close(fig)

    fig,axes=plt.subplots(1,3,figsize=(11.6,3.9))
    vmax=max(max(np.asarray(results[f]["confusion_matrix"]).ravel()) for f in FAMILIES)
    for ax,f in zip(axes,FAMILIES):
        values=np.asarray(results[f]["confusion_matrix"])
        ax.imshow(values,cmap="Blues",vmin=0,vmax=vmax)
        for i in range(2):
            for j in range(2):
                ax.text(j,i,f"{values[i,j]:,}",ha="center",va="center",fontsize=13,
                        color="white" if values[i,j]>.55*vmax else "#263b4a")
        ax.set_xticks([0,1],["No recovery","Recovery"],rotation=15)
        ax.set_yticks([0,1],["No recovery","Recovery"])
        ax.set_xlabel("Predicted")
        ax.set_title(DISPLAY[f])
    axes[0].set_ylabel("Observed")
    fig.suptitle("Validation confusion matrices · illustrative 0.5 threshold",fontweight="bold",fontsize=13)
    fig.tight_layout();fig.savefig(reports/files[2],dpi=150,bbox_inches="tight");plt.close(fig)

    a=pd.DataFrame(subgroups["dummy"]["recovery_action"])
    actions=a.value.tolist()
    action_labels={"retry_payment":"Retry link","send_nudge":"Reminder link",
                   "nudge_with_discount":"15% discount","reschedule_mandate":"Mandate link"}
    fig,ax=plt.subplots(figsize=(9,4.5))
    indices=np.arange(len(actions));width=.23
    for i,f in enumerate(FAMILIES):
        records=pd.DataFrame(subgroups[f]["recovery_action"]).set_index("value").reindex(actions)
        bars=ax.bar(indices+(i-1)*width,records.brier_score,width=width,color=COLORS[f],label=DISPLAY[f])
        ax.bar_label(bars,fmt="%.3f",padding=2,fontsize=7.5)
    ax.set_xticks(indices,[f"{action_labels.get(x,x)}\nn={int(a.loc[a.value==x,'n'].iloc[0]):,}" for x in actions])
    ax.set_ylabel("Brier score (lower is better)")
    ax.set_ylim(0,max(r["brier_score"] for f in FAMILIES for r in subgroups[f]["recovery_action"])*1.32)
    ax.legend(frameon=False,ncol=3,loc="upper center")
    ax.set_title("Probability error by eligible assigned action",fontsize=13,pad=14)
    fig.tight_layout();fig.savefig(reports/files[3],dpi=150,bbox_inches="tight");plt.close(fig)
    return files

def evaluate_validation(reports: Path=REPORTS) -> dict:
    val=load_partition("validation")
    x=feature_frame(val);y=val[TARGET].to_numpy(dtype=int)
    results={};predictions={};subgroups={};cv={};artifact_hashes={}
    amount_labels=["INR 10–499.99","INR 500–1,999.99","INR 2,000–9,999.99","INR 10,000+"]
    amount_band=pd.cut(val.amount_paise,bins=[0,50_000,200_000,1_000_000,np.inf],
                       labels=amount_labels,right=False).astype(object)
    for family in FAMILIES:
        model,meta=load_trusted_model(family)
        with threadpool_limits(limits=2):
            p=positive_probability(model,x)
        predictions[family]=p
        results[family]=metrics(y,p)
        cv[family]=meta["selected_oof_metrics"]
        artifact_hashes[family]=meta["artifact_sha256"]
        subgroups[family]={col:grouped_metrics(y,p,values) for col,values in (
            ("recovery_action",val.recovery_action.to_numpy()),("failure_code",val.failure_code.to_numpy()),
            ("payment_method",val.payment_method.to_numpy()),("amount_band",amount_band.to_numpy()))}
    predictions_frame=val[["transaction_id","customer_id",TARGET]].copy()
    for family,p in predictions.items():
        predictions_frame[family]=p
    dest=SPLIT_DIR/"stage4_validation_predictions.csv"
    predictions_frame.to_csv(dest,index=False,lineterminator="\n",float_format="%.17g")
    reports.mkdir(exist_ok=True,parents=True)
    summary={
        "scope":"Locked standard validation only; frozen uncalibrated pipelines fit/tuned on train",
        "validation_rows":len(val),"validation_customers":int(val.customer_id.nunique()),
        "validation_positive_rate":float(y.mean()),
        "validation_models":results,"train_oof_models":cv,"subgroups":subgroups,
        "threshold_note":"0.5 illustrates classification, not used for ENV. Average precision is primary PR summary; trapezoidal PR-AUC separately reported.",
        "lowest_validation_log_loss":min(FAMILIES,key=lambda f:results[f]["log_loss"]),
        "selection_status":"provisional uncalibrated comparison; final model/calibrator selected in Stage 5",
        "split_manifest_sha256":sha256_file(SPLIT_DIR/"split_manifest.json"),
        "artifact_sha256":artifact_hashes,"validation_predictions_file":dest.name,
        "validation_predictions_sha256":sha256_file(dest),
        "test_used":False,"robustness_used":False,
        "figures":visualize(y,predictions,results,subgroups,reports),
        "limitation":"Synthetic validation only, not real merchant accuracy, profit, or treatment effect. Subgroups are descriptive and eligibility differs."
    }
    (reports/"stage4_validation_metrics.json").write_text(json.dumps(summary,indent=2)+"\n")
    return summary

if __name__=="__main__":
    summary=evaluate_validation()
    for family,m in summary["validation_models"].items():
        print(f"{family}: validation log loss={m['log_loss']:.6f}, Brier={m['brier_score']:.6f}, ROC-AUC={m['roc_auc']:.6f}, AP={m['average_precision']:.6f}")
