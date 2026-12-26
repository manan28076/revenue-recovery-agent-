import {useEffect,useState} from "react";
import {apiFetch} from "../api";

type Evidence={scope:string;model_version:string;artifact_sha256:string;selected_candidate:string;
  heldout:{rows:number;roc_auc:number;average_precision:number;log_loss:number;brier_score:number;ece:number};
  total_policy_events:number;scenarios:{scenario:string;events:number;retry_expected_net_paise:number;legacy_expected_net_paise:number;
    ml_expected_net_paise:number;lift_vs_retry:number;lift_vs_legacy:number;paired_simulation_interval_paise:number[]}[]};
const inr=(paise:number)=>"₹"+(paise/100).toLocaleString("en-IN",{maximumFractionDigits:0});
const percent=(n:number)=>(n>=0?"+":"")+(100*n).toFixed(2)+"%";
const scenarioName=(s:string)=>s.replaceAll("_"," ").replace(/^./,c=>c.toUpperCase());
export function ModelEvidence(){
  const [data,setData]=useState<Evidence|null>(null),[error,setError]=useState(false);
  const [scenario,setScenario]=useState("");
  const chosen=data?.scenarios.find(s=>s.scenario===scenario)??data?.scenarios[0];
  const values=chosen?[{label:"Guarded retry",value:chosen.retry_expected_net_paise,tone:"retry"},{label:"Legacy heuristic",value:chosen.legacy_expected_net_paise,tone:"legacy"},{label:"Locked ML",value:chosen.ml_expected_net_paise,tone:"ml"}]:[];
  const max=Math.max(1,...values.map(v=>Math.abs(v.value)));
  const hasNegative=values.some(v=>v.value<0);
  useEffect(()=>{
    const controller=new AbortController();
    apiFetch("/api/model-evidence",{signal:controller.signal}).then(r=>{if(!r.ok)throw new Error();return r.json();})
      .then(d=>{if(d.scope!=="offline_synthetic_benchmark"||!d.heldout||!Array.isArray(d.scenarios))throw new Error();setData(d);})
      .catch(()=>{if(!controller.signal.aborted)setError(true);});
    return ()=>controller.abort();
  },[]);
  return <section className="baseline-eval" aria-label="Locked ML evaluation">
    <h3>Locked ML evaluation</h3>
    <p className="baseline-eval-note">Offline synthetic evidence, separate from interactive simulation results. No actual recovered funds or production performance claim.</p>
    {error?<p role="alert">Frozen model evidence unavailable.</p>:!data?<p>Loading evidence…</p>:<>
      <p className="dim">{data.selected_candidate.replaceAll("__"," + ")} · {data.model_version}</p>
      <div className="summary-grid evidence-grid">
        {[[data.heldout.rows.toLocaleString("en-IN"),"Held-out synthetic rows"],[data.heldout.roc_auc.toFixed(4),"ROC-AUC"],
          [data.heldout.average_precision.toFixed(4),"Average precision"],[data.heldout.log_loss.toFixed(4),"Log loss"],[data.heldout.brier_score.toFixed(4),"Brier score"],[data.heldout.ece.toFixed(4),"Calibration error (ECE)"],
          [data.total_policy_events.toLocaleString("en-IN"),"Fresh policy simulation events"]].map(([value,label])=><div className="summary-card" key={label}><div className="summary-value">{value}</div><div className="summary-label">{label}</div></div>)}
      </div>
      <div className="evidence-chart-heading"><h3>Expected net value by scenario</h3>{chosen&&<label>Scenario<select value={chosen.scenario} onChange={e=>setScenario(e.target.value)}>{data.scenarios.map(s=><option key={s.scenario} value={s.scenario}>{scenarioName(s.scenario)}</option>)}</select></label>}</div>
      <p className="dim">Capped synthetic simulations; all policies share the same constraints. Lift is relative to guarded retry, not revenue observed in real transactions.</p>
      {chosen&&<div className="evidence-visual" aria-label="Selected scenario expected net value comparison">{values.map(v=><div className="evidence-bar-row" key={v.label}><span>{v.label}</span><div className={"evidence-track"+(hasNegative?" diverging":"")} aria-hidden="true"><i className={v.tone} style={{width:Math.abs(v.value)/max*(hasNegative?50:100)+"%",left:hasNegative&&v.value>=0?"50%":hasNegative?undefined:"0",right:hasNegative&&v.value<0?"50%":undefined}}/></div><strong>{inr(v.value)}</strong></div>)}</div>}
      <div className="table-container evidence-table"><table className="baseline-table">
        <thead><tr><th>Scenario</th><th>Events</th><th>Guarded retry</th><th>Legacy heuristic</th><th>Locked ML</th><th>ML lift vs retry</th></tr></thead>
        <tbody>{data.scenarios.map(row=><tr key={row.scenario}><td>{scenarioName(row.scenario)}</td><td>{row.events.toLocaleString("en-IN")}</td><td>{inr(row.retry_expected_net_paise)}</td><td>{inr(row.legacy_expected_net_paise)}</td><td>{inr(row.ml_expected_net_paise)}</td><td>{percent(row.lift_vs_retry)}{row.paired_simulation_interval_paise[0]<=0&&row.paired_simulation_interval_paise[1]>=0?" *":""}</td></tr>)}</tbody>
      </table></div>
      <p className="baseline-eval-note">* The paired simulated difference interval spans zero; improvement is not guaranteed. The simulator family is related to training and is not independent real-merchant validation.</p>
      <p className="dim evidence-hash" title={data.artifact_sha256}>Artifact SHA-256: {data.artifact_sha256.slice(0,16)}…</p>
    </>}
  </section>;
}
