"""Stage 5 post-selection evaluation. Never fit or select on holdouts."""
from __future__ import annotations
import json
import numpy as np
import pandas as pd
from threadpoolctl import threadpool_limits
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

from .calibration import probability_report
from .config import TARGET, SCENARIOS
from .preprocess import REPORTS, feature_frame
from .split_data import SPLIT_DIR, RAW_MANIFEST, RAW, load_partition, sha256_file
from .validate_data import read_dataset
from .train_models import load_trusted_model
from .model_metrics import positive_probability
from .select_calibrated_model import LOCK, SELECTION, read_json, write_json, load_final_model

STARTED=REPORTS/"stage5_holdout_started.json"
RESULT=REPORTS/"stage5_holdout_metrics.json"
N_BOOT=400
BOOT_SEED=20261231
VARIANTS=("dummy","raw_selected_family","final")
DATASETS=("standard_test",*(s.name for s in SCENARIOS if s.name!="standard"))
PALETTE={"dummy":"#94a3b8","raw_selected_family":"#08818c","final":"#bb7835"}
LABEL={"dummy":"Dummy prior","raw_selected_family":"Raw XGBoost / selected family","final":"Selected calibrated model"}

def group_bootstrap(y, scores, groups, seed=BOOT_SEED, repeats=N_BOOT):
    """Percentile intervals by resampling customer clusters, not independent rows."""
    y=np.asarray(y,dtype=float)
    p={k:np.asarray(v,dtype=float) for k,v in scores.items()}
    _, ix=np.unique(groups,return_inverse=True)
    n_groups=int(ix.max())+1
    counts=np.bincount(ix)
    totals={}
    for name,q in p.items():
        # Match sklearn's log-loss machine-precision clipping.
        eps=np.finfo(float).eps
        clipped=np.clip(q,eps,1-eps)
        loss=-(y*np.log(clipped)+(1-y)*np.log1p(-clipped))
        totals[name]=np.stack([np.bincount(ix,weights=loss),
                               np.bincount(ix,weights=(q-y)**2)])
    rng=np.random.default_rng(seed)
    draw={k:np.zeros((repeats,2)) for k in p}
    for i in range(repeats):
        chosen=rng.integers(0,n_groups,n_groups)
        denominator=counts[chosen].sum()
        for name,agg in totals.items():
            draw[name][i]=agg[:,chosen].sum(axis=1)/denominator
    def interval(x):
        return [float(v) for v in np.quantile(x,[.025,.975])]
    return {"method":"95% percentile customer-cluster bootstrap, paired across predictors",
            "repeats":repeats,"seed":seed,"customers":n_groups,
            "metrics":{name:{"log_loss":interval(v[:,0]),"brier_score":interval(v[:,1])} for name,v in draw.items()},
            "paired_final_minus_raw":{"log_loss":interval(draw["final"][:,0]-draw["raw_selected_family"][:,0]),
                                       "brier_score":interval(draw["final"][:,1]-draw["raw_selected_family"][:,1])},
            "paired_final_minus_dummy":{"log_loss":interval(draw["final"][:,0]-draw["dummy"][:,0]),
                                         "brier_score":interval(draw["final"][:,1]-draw["dummy"][:,1])}}

def load_scenario(name, manifest):
    info=manifest["scenarios"][name]
    path=RAW.parent/info["file"]
    if sha256_file(path)!=info["sha256"]:
        raise ValueError("Robustness dataset integrity failure")
    df=read_dataset(path)
    if (len(df)!=info["config"]["rows"] or not df.scenario.eq(name).all()
        or not df.data_source.eq("synthetic").all() or not df.transaction_id.is_unique):
        raise ValueError("Invalid robustness scenario")
    return df

def subgroup_reports(df,p):
    out={}
    for col in ("recovery_action","failure_code","payment_method"):
        records=[]
        for group,sub in df.groupby(col,sort=True):
            m=probability_report(sub[TARGET].to_numpy(),p[sub.index.to_numpy()])
            records.append({"group":str(group),"n":m["n"],"positive_count":m["positive_count"],
                                "observed_rate":m["positive_rate"],"mean_predicted":m["mean_predicted_probability"],
                                "log_loss":m["log_loss"],"brier_score":m["brier_score"],"roc_auc":m["roc_auc"],
                                "ece":m["ece_10_equal_width_bins"],
                                "small_sample_warning":m["n"]<100 or min(m["positive_count"],m["n"]-m["positive_count"])<20})
        out[col]=records
    return out

def evaluate_locked():
    model,lock=load_final_model()
    lock_sha=sha256_file(LOCK)
    if RESULT.exists():
        report=read_json(RESULT)
        if report["selection_lock_sha256"]!=lock_sha:raise ValueError("Holdout results belong to another selection")
        for d in report["datasets"].values():
            if sha256_file(SPLIT_DIR/d["predictions_file"])!=d["predictions_sha256"]:
                raise ValueError("Saved holdout predictions differ")
        print("Reusing frozen holdout results; no refitting or reselection.")
        return report
    marker={"selection_lock_sha256":lock_sha,"selected_candidate":lock["selected_candidate"],
            "purpose":"Post-lock evaluation only. If interrupted, resume the same frozen model."}
    if STARTED.exists():
        if read_json(STARTED)!=marker:raise ValueError("Different holdout evaluation already started")
    else:
        with STARTED.open("x") as f:json.dump(marker,f,indent=2);f.write("\n")
    dummy,dm=load_trusted_model("dummy")
    if dm["artifact_sha256"]!=lock["dummy_source"]["artifact_sha256"]:raise ValueError("Dummy changed")
    manifest=read_json(RAW_MANIFEST)
    assignments=pd.read_csv(SPLIT_DIR/"split_assignments.csv")
    previously_seen=set(assignments.loc[assignments.partition.ne("test"),"customer_id"])
    seen=set(previously_seen)
    result={}
    print("Opening final test and stress datasets after checking locked model hash:",lock_sha,flush=True)
    for i,name in enumerate(DATASETS):
        df=load_partition("test",allow_test=True) if name=="standard_test" else load_scenario(name,manifest)
        df=df.reset_index(drop=True)
        if seen & set(df.customer_id):raise ValueError("Holdout groups overlap other datasets")
        seen.update(df.customer_id)
        x=feature_frame(df);y=df[TARGET].to_numpy()
        with threadpool_limits(limits=2):
            preds={"dummy":positive_probability(dummy,x),
                   "raw_selected_family":positive_probability(model.base_model,x),
                   "final":positive_probability(model,x)}
        reports={k:probability_report(y,v) for k,v in preds.items()}
        frame=df[["transaction_id","customer_id",TARGET,"recovery_action"]].copy()
        for k,v in preds.items():frame[k]=v
        path=SPLIT_DIR/f"stage5_predictions_{name}.csv"
        frame.to_csv(path,index=False,float_format="%.17g",lineterminator="\n")
        result[name]={"rows":len(df),"customers":int(df.customer_id.nunique()),"observed_recovery_rate":float(y.mean()),
                      "metrics":reports,"final_subgroups":subgroup_reports(df,preds["final"]),
                      "predictions_file":path.name,"predictions_sha256":sha256_file(path),
                      "bootstrap":group_bootstrap(y,preds,df.customer_id.to_numpy(),seed=BOOT_SEED+i)}
        m=reports["final"]
        print(f"{name}: n={len(df)}, observed={y.mean():.4f}, predicted={m['mean_predicted_probability']:.4f}, log loss={m['log_loss']:.6f}, Brier={m['brier_score']:.6f}, AUC={m['roc_auc']:.6f}",flush=True)
    report={"selection_lock_sha256":lock_sha,"selected_candidate":lock["selected_candidate"],
            "model_artifact_sha256":lock["artifact_sha256"],
            "scope":"Standard unseen-customer synthetic test and four independently seeded shifted synthetic holdouts; no post-test fitting or selection",
            "datasets":result,"total_rows":sum(v["rows"] for v in result.values()),
            "total_customers":sum(v["customers"] for v in result.values()),
            "limitations":"Synthetic assumptions. Shift and calibration errors are descriptive; bootstrap captures sampling uncertainty within the simulated clustered data, not simulator uncertainty or real performance. Reduced discount scenario changes discount response, not the literal fixed 15% offer. No revenue or action-policy evaluation.",
            "selection_changed":False}
    write_json(RESULT,report)
    return report

def visualize(selection, holdouts=None):
    plt.rcParams.update({"font.size":10,"axes.spines.top":False,"axes.spines.right":False,"axes.titleweight":"semibold","figure.facecolor":"white"})
    files=[]
    def save(fig,name):
        fig.tight_layout()
        fig.savefig(REPORTS/name,dpi=150,bbox_inches="tight")
        plt.close(fig);files.append(name)
    def reliability(ax,m,label,color,ls="-"):
        bins=[b for b in m["reliability_bins"] if b["n"]]
        ax.plot([b["mean_predicted"] for b in bins],[b["observed_rate"] for b in bins],
                marker="o",markersize=4,label=label,color=color,linestyle=ls,linewidth=1.5)
    def setup_reliability(ax,title):
        ax.plot([0,1],[0,1],linestyle="--",color="#9ca3af",label="Ideal",linewidth=1)
        ax.set(xlim=(0,1),ylim=(0,1),xlabel="Mean predicted probability",ylabel="Observed recovery rate",title=title)
    fig,axes=plt.subplots(1,2,figsize=(11,4.5))
    colors={"identity":"#94a3b8","platt":"#087f8c","isotonic":"#bb7835"}
    for ax,family in zip(axes,("logistic_regression","xgboost")):
        setup_reliability(ax,family.replace("_"," ").title())
        for row in selection["candidates"]:
            if row["family"]==family:
                reliability(ax,row["validation_metrics"],row["method"],colors[row["method"]])
        ax.legend(frameon=False,loc="upper left")
    fig.suptitle("Validation reliability · 10 equal-width bins; occupied bins only",fontweight="bold")
    save(fig,"stage5_01_validation_reliability.png")
    fig,axes=plt.subplots(1,2,figsize=(11,4.5))
    cand=[r for r in selection["candidates"] if r["eligible_for_selection"]]
    labels=[r["family"].replace("logistic_regression","Logistic").replace("xgboost","XGB")+"\n"+r["method"] for r in cand]
    for ax,metric in zip(axes,("log_loss","brier_score")):
        values=[r["validation_metrics"][metric] for r in cand]
        bars=ax.bar(labels,values,color=["#bb7835" if r["candidate"]==selection["selected_candidate"] else "#94a3b8" for r in cand])
        ax.bar_label(bars,fmt="%.5f",padding=3,fontsize=8)
        ax.set_ylim(0,max(values)*1.18);ax.set_title(metric.replace("_"," ").title()+" (lower is better)")
    fig.suptitle("Validation comparison · highlighted candidate locked before holdout",fontweight="bold")
    save(fig,"stage5_02_validation_selection.png")
    if holdouts is None:return files
    datasets=holdouts["datasets"]
    fig,axes=plt.subplots(2,3,figsize=(13,8.4))
    for name,ax in zip(DATASETS,axes.ravel()):
        setup_reliability(ax,name.replace("_"," ").title())
        for k in ("raw_selected_family","final"):
            reliability(ax,datasets[name]["metrics"][k],"Raw" if k=="raw_selected_family" else "Final",PALETTE[k])
        ax.legend(frameon=False,loc="upper left",fontsize=8)
    axes.ravel()[-1].axis("off")
    fig.suptitle("Frozen model reliability on five post-selection populations",fontweight="bold",fontsize=13)
    save(fig,"stage5_03_holdout_reliability.png")
    fig,axes=plt.subplots(1,2,figsize=(12,4.8));index=np.arange(len(DATASETS))
    names=[n.replace("_","\n") for n in DATASETS]
    for ax,metric in zip(axes,("log_loss","brier_score")):
        for j,k in enumerate(VARIANTS):
            vals=[datasets[n]["metrics"][k][metric] for n in DATASETS]
            bars=ax.bar(index+(j-1)*.23,vals,color=PALETTE[k],width=.23,
                        label={"dummy":"Dummy","raw_selected_family":"Raw","final":"Final"}[k])
            ax.bar_label(bars,fmt="%.3f",padding=2,fontsize=7)
        ax.set_xticks(index,names);ax.set_title(metric.replace("_"," ").title()+" ↓")
        ax.set_ylim(0,max(d["metrics"][k][metric] for d in datasets.values() for k in VARIANTS)*1.23)
        ax.legend(frameon=False,loc="upper center",ncol=3,fontsize=8)
    fig.suptitle("Holdout probability error · no adaptation to scenario shifts",fontweight="bold")
    save(fig,"stage5_04_holdout_error.png")
    fig,ax=plt.subplots(figsize=(10,4.6))
    observed=[datasets[n]["observed_recovery_rate"] for n in DATASETS]
    predicted=[datasets[n]["metrics"]["final"]["mean_predicted_probability"] for n in DATASETS]
    for j,(v,label,color) in enumerate(((observed,"Observed","#087f8c"),(predicted,"Final mean predicted","#bb7835"))):
        b=ax.bar(index+(j-.5)*.32,v,width=.32,label=label,color=color)
        ax.bar_label(b,labels=[f"{x:.1%}" for x in v],padding=3,fontsize=9)
    ax.set_xticks(index,names);ax.set_ylim(0,max(observed+predicted)*1.25)
    ax.set_ylabel("Recovery probability");ax.legend(frameon=False,ncol=2,loc="upper center")
    ax.set_title("Mean predicted versus observed recovery · distribution shift")
    save(fig,"stage5_05_holdout_bias.png")
    return files

if __name__=="__main__":
    h=evaluate_locked()
    print("Saved charts:",visualize(read_json(SELECTION),h))
