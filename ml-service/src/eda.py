"""Training-only exploratory analysis of synthetic standard recovery events."""
from pathlib import Path
import json

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from matplotlib.ticker import FuncFormatter
import numpy as np
import pandas as pd

from .config import FEATURE_COLUMNS, TARGET, NUMERIC_FEATURES
from .split_data import load_partition, SPLIT_DIR, sha256_file

ROOT = Path(__file__).resolve().parents[1]
REPORTS = ROOT / "reports"
TEAL = "#087f8c"
DARK = "#263b4a"
GOLD = "#be8541"

LABELS = {
    "retry_payment":"Retry link", "send_nudge":"Reminder link",
    "nudge_with_discount":"15% discount link","reschedule_mandate":"Mandate link",
    "card_declined":"Card declined","insufficient_funds":"Insufficient funds",
    "checkout_abandoned":"Abandoned checkout","mandate_failed":"Mandate failed",
    "invoice_overdue":"Overdue invoice","network_error":"Network error",
}
def label(v):
    return LABELS.get(str(v), str(v).replace("_"," ").capitalize())

def rate_table(df: pd.DataFrame, group) -> pd.DataFrame:
    # Group only the train partition. No statistical claim beyond the simulator.
    table = df.groupby(group, observed=True, dropna=False)[TARGET].agg(["size","sum","mean"])
    return table.rename(columns={"size":"attempts","sum":"successes","mean":"recovery_rate"})

def records(table):
    return json.loads(table.reset_index().to_json(orient="records",double_precision=10))

def run_eda(reports: Path = REPORTS) -> dict:
    df = load_partition("train")
    reports.mkdir(parents=True,exist_ok=True)
    x=df[list(FEATURE_COLUMNS)]
    n=len(df)
    tables={c:rate_table(df,c) for c in ("recovery_action","failure_code","payment_method",
                                        "attempt_count","discount_percent","hour_of_day_utc")}
    labels = df[TARGET].value_counts().sort_index()
    missing = x.isna().sum()
    amount = df.amount_paise/100
    corr = df[[*NUMERIC_FEATURES,TARGET]].corr(numeric_only=True)
    meta = {
        "scope":"standard training partition only; synthetic descriptive observations, not customer evidence",
        "split_manifest_sha256":sha256_file(SPLIT_DIR/"split_manifest.json"),
        "rows":n,"features":len(FEATURE_COLUMNS),"unique_customers":int(df.customer_id.nunique()),
        "duplicate_transactions":int(df.transaction_id.duplicated().sum()),
        "label_counts":{str(k):int(v) for k,v in labels.items()},
        "recovery_rate":float(df[TARGET].mean()),
        "missing_counts":{k:int(v) for k,v in missing.items()},
        "amount_inr_quantiles":{str(k):float(v) for k,v in amount.quantile([0,.25,.5,.75,.95,1]).items()},
        "amount_mean_inr":float(amount.mean()),
        "rate_tables":{k:records(v) for k,v in tables.items()},
        "action_failure_matrix":records(rate_table(df,["failure_code","recovery_action"])),
        "numeric_correlation":json.loads(corr.to_json(double_precision=8)),
        "figures":["stage3_01_amount_target.png","stage3_02_action_failure.png","stage3_03_quality_retry.png","stage3_04_numeric_correlation.png"],
    }
    # Styling for consistent readable notebook outputs.
    plt.rcParams.update({"font.size":10,"axes.spines.top":False,"axes.spines.right":False,
                         "axes.titleweight":"semibold","figure.facecolor":"white"})
    fig,axes=plt.subplots(1,2,figsize=(11,4.2),gridspec_kw={"width_ratios":[1.4,1]})
    axes[0].hist(amount,bins=np.geomspace(amount.min(),amount.max(),45),color=TEAL,edgecolor="white",linewidth=.35)
    axes[0].set_xscale("log")
    axes[0].set_xlabel("Transaction amount (INR, log scale)")
    axes[0].set_ylabel("Attempts")
    med=amount.median()
    axes[0].axvline(med,color=GOLD,lw=2,label=f"Median INR {med:,.0f}")
    axes[0].legend(frameon=False,loc="upper right")
    axes[0].set_title("Skewed transaction amounts")
    b=axes[1].bar(["Not recovered","Recovered"],[labels.get(0,0),labels.get(1,0)],color=[DARK,TEAL])
    axes[1].bar_label(b,labels=[f"{v:,}\n({v/n:.1%})" for v in [labels.get(0,0),labels.get(1,0)]],padding=4)
    axes[1].set_ylim(0,max(labels)*1.2)
    axes[1].set_ylabel("Attempts")
    axes[1].set_title("Binary target distribution")
    fig.suptitle(f"Synthetic training partition · {n:,} rows",fontsize=14,fontweight="bold")
    fig.tight_layout()
    fig.savefig(reports/meta["figures"][0],dpi=150,bbox_inches="tight")
    plt.close(fig)

    fig,axes=plt.subplots(1,2,figsize=(12,4.9),gridspec_kw={"width_ratios":[1,1.12]})
    for ax, key, title in [(axes[0],"recovery_action","Recovery by assigned action"),
                           (axes[1],"failure_code","Recovery by failed-payment category")]:
        t=tables[key].sort_values("recovery_rate")
        bars=ax.barh([label(v) for v in t.index],100*t.recovery_rate,color=TEAL)
        ax.bar_label(bars,labels=[f"{r:.1%}  (n={int(c):,})" for r,c in zip(t.recovery_rate,t.attempts)],padding=4,fontsize=8.5)
        ax.set_xlim(0,max(70,100*t.recovery_rate.max()+26))
        ax.xaxis.set_major_formatter(FuncFormatter(lambda v,p:f"{v:.0f}%"))
        ax.set_xlabel("Observed synthetic recovery rate")
        ax.set_title(title)
    fig.suptitle("Training data only · descriptive rates, not causal real-world effects",fontsize=13,fontweight="bold")
    fig.tight_layout()
    fig.savefig(reports/meta["figures"][1],dpi=150,bbox_inches="tight")
    plt.close(fig)

    fig,axes=plt.subplots(1,2,figsize=(11,4.1),gridspec_kw={"width_ratios":[1.4,1]})
    miss=(100*missing/n).loc[lambda s:s>0].sort_values()
    misslabels={"days_overdue":"Days overdue","frustration_score":"Frustration score","customer_payment_history":"Customer history","previous_recovery_attempts":"Prior recovery count"}
    bars=axes[0].barh([misslabels.get(v,label(v)) for v in miss.index],miss,color=GOLD)
    axes[0].bar_label(bars,labels=[f"{v:.1f}%" for v in miss],padding=4)
    axes[0].set_xlim(0,105)
    axes[0].set_title("Optional feature missingness")
    axes[0].set_xlabel("Missing share (%)")
    t=tables["attempt_count"]
    bars=axes[1].bar(t.index.astype(str),100*t.recovery_rate,color=TEAL)
    axes[1].bar_label(bars,labels=[f"{r:.1%}\nn={int(c):,}" for r,c in zip(t.recovery_rate,t.attempts)],padding=3,fontsize=8)
    axes[1].set_ylim(0,max(55,100*t.recovery_rate.max()+12))
    axes[1].set_title("Recovery by prior attempt count")
    axes[1].set_xlabel("Attempt count at prediction")
    axes[1].set_ylabel("Recovery rate (%)")
    fig.suptitle("Train-only feature quality",fontsize=14,fontweight="bold")
    fig.tight_layout()
    fig.savefig(reports/meta["figures"][2],dpi=150,bbox_inches="tight")
    plt.close(fig)

    short={"amount_paise":"Amount","attempt_count":"Attempts","days_overdue":"Overdue days",
           "diagnosis_confidence":"Diagnosis conf.","frustration_score":"Frustration",
           "previous_recovery_attempts":"Prior recovery","hour_of_day_utc":"Hour (UTC)",TARGET:"Outcome"}
    fig,ax=plt.subplots(figsize=(8.4,6.8))
    im=ax.imshow(corr.to_numpy(),vmin=-1,vmax=1,cmap="RdBu_r",aspect="equal")
    axislabels=[short[k] for k in corr.index]
    ax.set_xticks(range(len(axislabels)),axislabels,rotation=32,ha="right")
    ax.set_yticks(range(len(axislabels)),axislabels)
    for i in range(len(corr)):
        for j in range(len(corr)):
            v=corr.iloc[i,j]
            ax.text(j,i,f"{v:.2f}" if np.isfinite(v) else "—",ha="center",va="center",
                color="white" if np.isfinite(v) and abs(v)>.62 else "#263b4a",fontsize=8.5)
    fig.colorbar(im,ax=ax,shrink=.75,label="Pearson correlation")
    ax.set_title("Training-only numeric correlation\nPairwise-complete observations",fontsize=13,pad=14)
    fig.tight_layout()
    fig.savefig(reports/meta["figures"][3],dpi=150,bbox_inches="tight")
    plt.close(fig)
    (reports/"stage3_eda_summary.json").write_text(json.dumps(meta,indent=2)+"\n")
    return meta

if __name__=="__main__":
    summary=run_eda()
    print(f"Training-only EDA: {summary['rows']:,} rows, synthetic recovery rate {summary['recovery_rate']:.2%}")
    print("Figures:", summary["figures"])
