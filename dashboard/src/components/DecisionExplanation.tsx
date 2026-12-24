import {useEffect,useRef,useState} from "react";
import {apiFetch} from "../api";
import {humanizeAction} from "../labels";
import type {AuditLogRow} from "../types";

type Feature={feature:string;value:number};
type Explanation={action:string;base_raw_margin:number;raw_margin:number;raw_probability:number;calibrated_probability:number;contributions:Feature[]};
type ExplanationResponse={method:string;units:string;model_version:string;artifact_sha256:string;predicted_at:string;explanations:Explanation[]};
export const featureLabel=(key:string)=>({
  amount_paise:"Payment amount",attempt_count:"Retry count",days_overdue:"Days overdue",diagnosis_confidence:"Diagnosis confidence",
  frustration_score:"Frustration score",previous_recovery_attempts:"Prior recovery attempts",hour_of_day_utc:"Hour of day (UTC)",
  status:"Payment status",failure_code:"Failure code",root_cause:"Root cause",payment_method:"Payment method",
  checkout_stage:"Checkout stage",is_subscription:"Subscription",customer_payment_history:"Payment history",recovery_action:"Candidate action",
  day_of_week_utc:"Day of week (UTC)"
} as Record<string,string>)[key]??key.replaceAll("_"," ");
const signed=(v:number)=>(v>0?"+":"")+v.toFixed(4);
const percent=(v:number)=>(100*v).toFixed(2)+"%";
export function DecisionExplanation({row}:{row:AuditLogRow}){
  const [data,setData]=useState<ExplanationResponse|null>(null),[error,setError]=useState(""),[loading,setLoading]=useState(false),[selected,setSelected]=useState("");
  const controller=useRef<AbortController|null>(null);
  useEffect(()=>()=>controller.current?.abort(),[]);
  async function load(){
    if(controller.current)return;
    const ctrl=new AbortController();controller.current=ctrl;setLoading(true);setError("");
    const timeout=setTimeout(()=>ctrl.abort(),12000);
    try{
      const res=await apiFetch("/api/model-explanation/"+encodeURIComponent(row.transactionId),{signal:ctrl.signal});
      if(!res.ok)throw Error(res.status===404?"No original feature snapshot is available.":res.status===429?"Too many requests. Try later.":"Explanation temporarily unavailable.");
      const body=await res.json() as ExplanationResponse;
      if(body.method!=="xgboost_tree_shap_grouped_raw_margin_v1"||body.units!=="uncalibrated_log_odds"||body.model_version!==row.modelVersion||
        !Array.isArray(body.explanations)||!body.explanations.length||body.explanations.some(e=>!Array.isArray(e.contributions)||![e.base_raw_margin,e.raw_margin,e.raw_probability,e.calibrated_probability].every(Number.isFinite)||e.contributions.some(c=>typeof c.feature!=="string"||!Number.isFinite(c.value))))throw Error("Explanation response invalid.");
      if(!ctrl.signal.aborted){setData(body);setSelected(body.explanations.find(e=>e.action===row.actionTaken)?.action??body.explanations[0].action);}
    }catch(err){if(controller.current===ctrl)setError(ctrl.signal.aborted?"Explanation request timed out.":(err as Error).message);}
    finally{clearTimeout(timeout);if(controller.current===ctrl){controller.current=null;setLoading(false);}}
  }
  const value=data?.explanations.find(e=>e.action===selected);
  const ordered=value?[...value.contributions].sort((a,b)=>Math.abs(b.value)-Math.abs(a.value)):[];
  const max=Math.max(0,...ordered.map(c=>Math.abs(c.value)));
  return <section className="detail-block explain-panel" aria-label="ML prediction explanation">
    <div className="section-heading"><div><h3>Prediction explainability</h3><p>TreeSHAP · original model inputs</p></div>{row.explanationAvailable&&<button disabled={loading} onClick={()=>void load()}>{loading?"Loading explanation…":data?"Refresh explanation":"Explain prediction"}</button>}</div>
    {!row.explanationAvailable?<p className="dim">No saved prediction context for this record. Older decisions and cases handled without ML cannot be explained retroactively.</p>:!data&&!error?<p className="dim">Inspect the model’s positive and negative feature contributions for each eligible action.</p>:null}
    {error&&<p role="alert" className="notice error">{error}</p>}
    {data&&value&&<>
      <label className="explain-select">Candidate action<select value={selected} onChange={e=>setSelected(e.target.value)}>{data.explanations.map(e=><option key={e.action} value={e.action}>{humanizeAction(e.action)}{e.action===row.actionTaken?" (selected)":""}</option>)}</select></label>
      <div className="explain-metrics"><div><span>Calibrated recovery probability</span><strong>{percent(value.calibrated_probability)}</strong></div><div><span>Raw model probability</span><strong>{percent(value.raw_probability)}</strong></div><div><span>Base raw log-odds</span><strong>{signed(value.base_raw_margin)}</strong></div><div><span>Final raw log-odds</span><strong>{signed(value.raw_margin)}</strong></div></div>
      <p className="dim">Contributions sum from the base to the final raw log-odds. Positive increases the raw prediction; negative decreases it. These are not percentage points or causal effects. Calibration, monetary costs and budget rules are separate.</p>
      <div className="explain-bars" aria-label="Signed feature contributions">{ordered.map(c=><div className="explain-bar-row" key={c.feature}><span>{featureLabel(c.feature)}</span><div className="explain-track" aria-hidden="true"><div className={c.value<0?"negative":"positive"} style={{width:(max?Math.abs(c.value)/max*50:0)+"%"}}/></div><strong>{signed(c.value)}</strong></div>)}</div>
    </>}
  </section>;
}
