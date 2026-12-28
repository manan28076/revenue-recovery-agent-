"""Paired, fresh-seed synthetic one-step policy comparison (no live financial actions)."""
from __future__ import annotations
from dataclasses import replace
from datetime import timedelta
import json
import os
from pathlib import Path
import subprocess
import tempfile
from collections import Counter
import numpy as np
import pandas as pd
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from threadpoolctl import threadpool_limits
from .config import ACTIONS, FEATURE_COLUMNS, SCENARIOS, eligible_actions
from .generate_data import create_customers, context, outcome_probability, START, iso
from .model_metrics import positive_probability
from .select_calibrated_model import load_final_model, LOCK, sha256_file

ROOT=Path(__file__).resolve().parents[1]
REPORTS=ROOT/"reports"
POLICIES=("retry","legacy","ml")
REGIMES=("capped","uncapped")
N_WORLDS=5
N_EVENTS=2000
N_CUSTOMERS=450
N_DRAWS=100
DAILY_CAP=100000
SEED_BASE=931000  # separate namespace, independent of all previous datasets

def make_world(scenario,seed,n=N_EVENTS,customers=N_CUSTOMERS):
    # Three independent streams: contexts, neutral reference history and evaluation outcomes.
    cfg=replace(scenario,seed=seed,rows=n,customers=customers)
    sequences=np.random.SeedSequence(seed).spawn(3)
    rng,history_rng,outcome_rng=[np.random.default_rng(s) for s in sequences]
    pool=create_customers(rng,customers)
    now=START
    rows=[];truth=[]
    for i in range(n):
        now+=timedelta(seconds=int(rng.exponential(120))+1)
        ci=int(rng.integers(customers));customer=pool[ci];customer.advance(now)
        row,cause,frustration=context(rng,customer,now,cfg)
        actions=eligible_actions(row)
        # Independent of both evaluated model and legacy estimator.
        probs={a:outcome_probability({**row,"recovery_action":a},cause,frustration,customer,cfg) for a in actions}
        tx=f"bench_{seed}_{i:05d}"
        # Deliberately do not use policy outcomes to shape subsequent contexts;
        # this is one-step policy evaluation conditional on a neutral history.
        if actions:
            a=str(history_rng.choice(actions))
            y=int(history_rng.random()<probs[a])
            customer.pending.append((now+timedelta(hours=168),y));customer.previous_actions+=1
        rows.append({"id":tx,"customer":ci,"date":iso(now),"context":row,"eligible":actions})
        truth.append(probs)
    return rows,truth,outcome_rng

def build_public_inputs(model,rows):
    """Oracle probabilities never enter scoring features or the Node bridge."""
    features=[{**r["context"],"recovery_action":a} for r in rows for a in r["eligible"]]
    with threadpool_limits(limits=2):
        probabilities=positive_probability(model,pd.DataFrame(features,columns=FEATURE_COLUMNS)) if features else np.array([])
    public=[];index=0
    for r in rows:
        q=r["context"];actions=r["eligible"]
        e={"transaction_id":r["id"],"customer_id":f"fixture_{r['customer']}","amount":q["amount_paise"],
           "currency":"INR","timestamp":r["date"],**{k:q[k] for k in ("status","failure_code","payment_method","checkout_stage","is_subscription","attempt_count","days_overdue","customer_payment_history","previous_recovery_attempts")}}
        c={"transaction_id":r["id"],"root_cause":q["root_cause"],"diagnosis_confidence":q["diagnosis_confidence"],
           "frustration_score":q["frustration_score"],"reasoning":"synthetic pre-action context"}
        # Node heuristic uses nullish coalescing consistently with original.
        public.append({"event":e,"classification":c,"scores":[{"action":a,"probability":float(probabilities[index+j])} for j,a in enumerate(actions)]})
        index+=len(actions)
    assert index==len(probabilities)
    return public

def ts_decisions(public):
    with tempfile.TemporaryDirectory() as tmp:
        inp=Path(tmp)/"input.json";out=Path(tmp)/"output.json"
        inp.write_text(json.dumps(public,allow_nan=False))
        subprocess.run(["node","--import","tsx","backend/scripts/offlinePolicyBridge.ts",str(inp),str(out)],
                       cwd=ROOT.parent,env={**os.environ,"GEMINI_API_KEY":"fixture-only"},check=True,timeout=120)
        return json.loads(out.read_text())

def evaluate_choices(rows,truth,decisions,u,regime,policy):
    """Only the independent oracle probabilities and common U generate successes."""
    assert len(rows)==len(truth)==len(decisions)==u.shape[1]
    amounts=np.zeros(len(rows),dtype=np.int64);costs=np.zeros(len(rows),dtype=np.int64);p=np.zeros(len(rows));selected=np.zeros(len(rows),dtype=bool)
    counts=Counter();daily=Counter()
    for i,(r,oracle,d) in enumerate(zip(rows,truth,decisions)):
        assert d["id"]==r["id"]
        choice=d[regime][policy];a=choice["action"];cost=choice["cost"];counts[a]+=1
        if a not in ACTIONS:
            assert a in ("no_action","escalate_human") and cost==0;continue
        assert a in r["eligible"] and a in oracle,("ineligible",r["id"],a)
        assert cost==ACTIONS[a]["cost_paise"]
        amounts[i]=int(np.floor(r["context"]["amount_paise"]*(1-ACTIONS[a]["discount_percent"]/100)+.5))
        p[i]=oracle[a];costs[i]=cost;selected[i]=True;daily[r["date"][:10]]+=cost
    if regime=="capped":assert all(x<=DAILY_CAP for x in daily.values())
    successes=(u<p[None,:]) & selected[None,:]
    # Pure simulated currency-denominated accounting; no actual charge or transfer.
    revenue=successes@amounts
    total_cost=int(costs.sum())
    net=revenue-total_cost
    return {"actions":dict(counts),"acted":int(selected.sum()),"spend_paise":total_cost,
            "expected_gross_paise":float(p@amounts),"expected_net_paise":float(p@amounts-total_cost),
            "mc_mean_net_paise":float(net.mean()),"mc_mean_recoveries":float(successes.sum(axis=1).mean()),
            "max_day_spend_paise":max(daily.values(),default=0)},net

def interval(x):return [float(y) for y in np.quantile(x,[.025,.975])]

def run():
    model,lock=load_final_model();lock_sha=sha256_file(LOCK)
    worlds=[];aggregates={}
    for si,scenario in enumerate(SCENARIOS):
        totals={reg:{p:{"net":np.zeros(N_DRAWS),"expected":0.,"cost":0,"acted":0,"recoveries":0.,"actions":Counter()} for p in POLICIES} for reg in REGIMES}
        eligible=0;risk=0
        for wi in range(N_WORLDS):
            seed=SEED_BASE+si*100+wi
            rows,truth,rng=make_world(scenario,seed)
            eligible+=sum(bool(r["eligible"]) for r in rows);risk+=sum(r["context"]["amount_paise"] for r in rows)
            public=build_public_inputs(model,rows)
            decisions=ts_decisions(public)
            u=rng.random((N_DRAWS,len(rows))) # paired common event uniforms across policies and actions
            world={"scenario":scenario.name,"seed":seed,"events":len(rows),"eligible":sum(bool(r["eligible"]) for r in rows),"policies":{}}
            for regime in REGIMES:
                world["policies"][regime]={}
                for name in POLICIES:
                    m,net=evaluate_choices(rows,truth,decisions,u,regime,name)
                    world["policies"][regime][name]=m
                    t=totals[regime][name];t["net"]+=net;t["expected"]+=m["expected_net_paise"];t["cost"]+=m["spend_paise"];t["acted"]+=m["acted"]
                    t["recoveries"]+=m["mc_mean_recoveries"];t["actions"].update(m["actions"])
            worlds.append(world)
            print(f"{scenario.name} seed {seed}: {len(rows)} incoming, {world['eligible']} eligible",flush=True)
        scenario_report={"events":N_WORLDS*N_EVENTS,"eligible":eligible,"blocked":N_WORLDS*N_EVENTS-eligible,"at_risk_paise":risk,"regimes":{}}
        for regime in REGIMES:
            tot=totals[regime]
            m={}
            for name,t in tot.items():
                m[name]={"expected_net_paise":t["expected"],"mc_mean_net_paise":float(t["net"].mean()),
                         "mc_net_95pct_simulation_interval_paise":interval(t["net"]),"spend_paise":t["cost"],
                         "acted":t["acted"],"mc_mean_recoveries":t["recoveries"],"actions":dict(t["actions"])}
            comparisons={}
            for baseline in ("retry","legacy"):
                difference=tot["ml"]["net"]-tot[baseline]["net"]
                exp_delta=tot["ml"]["expected"]-tot[baseline]["expected"]
                per_world=[w["policies"][regime]["ml"]["expected_net_paise"]-w["policies"][regime][baseline]["expected_net_paise"] for w in worlds if w["scenario"]==scenario.name]
                comparisons[baseline]={"expected_difference_paise":float(exp_delta),
                   "expected_relative_lift":float(exp_delta/tot[baseline]["expected"]) if tot[baseline]["expected"]>0 else None,
                   "mc_mean_difference_paise":float(difference.mean()),
                   "paired_mc_95pct_simulation_interval_paise":interval(difference),
                   "independent_world_expected_difference_range_paise":[float(min(per_world)),float(max(per_world))],
                   "worlds_ml_expected_better":sum(x>0 for x in per_world)}
            scenario_report["regimes"][regime]={"policies":m,"ml_vs":comparisons}
        aggregates[scenario.name]=scenario_report
    report={"scope":"fresh synthetic one-step policy comparison, no real payments or model selection",
      "selection_lock_sha256":lock_sha,"artifact_sha256":lock["artifact_sha256"],"seed_base":SEED_BASE,
      "worlds_per_scenario":N_WORLDS,"incoming_per_world":N_EVENTS,"customers_per_world":N_CUSTOMERS,"outcome_draws_per_world":N_DRAWS,
      "incoming_total":len(SCENARIOS)*N_WORLDS*N_EVENTS,"budget_paise_per_virtual_day":DAILY_CAP,
      "method":"Common event uniforms across policies and actions, latent simulator success independent of ML/legacy scores; exact conditional expected net plus paired Monte Carlo. Fixed randomized reference history, no longitudinal policy feedback. Same eligibility/amount/cost and chronological cap for all. Guarded retry always acts when eligible/budget permits; zero realized recovery and zero automated cost for skips/escalations (human effort/outcomes not modeled). Capped primary, uncapped diagnostic.",
      "limits":"Same synthetic family as training; fresh contexts and outcome random seeds, not external validation, no causal real merchant revenue evidence. Monte Carlo percentile intervals conditional on generated worlds, not confidence intervals or model uncertainty. No policy tuned on these results.",
      "scenarios":aggregates,"worlds":worlds}
    assert sha256_file(LOCK)==lock_sha
    (REPORTS/"stage7_policy_benchmark.json").write_text(json.dumps(report,indent=2,allow_nan=False)+"\n")
    visualize(report)
    return report

def visualize(report):
    names=list(report["scenarios"]);labels=[n.replace("_","\n") for n in names]
    colors={"retry":"#94a3b8","legacy":"#087f8c","ml":"#bb7835"}
    fig,axes=plt.subplots(1,2,figsize=(13,4.8))
    x=np.arange(len(names));width=.24
    for ax,regime in zip(axes,REGIMES):
        for j,p in enumerate(POLICIES):
            vals=[report["scenarios"][n]["regimes"][regime]["policies"][p]["expected_net_paise"]/100/1e6 for n in names]
            ax.bar(x+(j-1)*width,vals,width=width,label={"retry":"Guarded retry","legacy":"Legacy heuristic","ml":"ML + ENV"}[p],color=colors[p])
        ax.set_xticks(x,labels);ax.set_ylabel("Simulated expected net (million INR)");ax.set_title("Equal daily spend cap" if regime=="capped" else "No spend cap (diagnostic)");ax.legend(frameon=False,fontsize=8)
    fig.suptitle("Fresh synthetic policy comparison · same outcome generator and costs",fontweight="bold")
    fig.tight_layout();fig.savefig(REPORTS/"stage7_policy_net.png",dpi=150,bbox_inches="tight");plt.close(fig)
    fig,ax=plt.subplots(figsize=(10,4.5))
    for i,base in enumerate(("retry","legacy")):
        vals=[100*report["scenarios"][n]["regimes"]["capped"]["ml_vs"][base]["expected_relative_lift"] for n in names]
        b=ax.bar(x+(i-.5)*.34,vals,.34,label="vs "+base,color=colors[base]);ax.bar_label(b,fmt="%.1f%%",padding=3,fontsize=8)
    ax.axhline(0,color="#64748b",linewidth=.8);ax.set_xticks(x,labels);ax.set_ylabel("Expected relative difference (%)");ax.set_title("ML policy vs. baselines · equal simulated daily cap");ax.legend(frameon=False);ax.margins(y=.18)
    fig.tight_layout();fig.savefig(REPORTS/"stage7_policy_lift.png",dpi=150,bbox_inches="tight");plt.close(fig)
if __name__=="__main__":run()
