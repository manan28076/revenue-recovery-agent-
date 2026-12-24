import {MODEL_SHA256,MODEL_VERSION,ACTION_CONTRACT} from "./mlProbabilityClient";
import {ProbabilityEvidence} from "../types";

export const EXPLANATION_METHOD="xgboost_tree_shap_grouped_raw_margin_v1";
export const RAW_FEATURES=["amount_paise","attempt_count","days_overdue","diagnosis_confidence","frustration_score","previous_recovery_attempts","hour_of_day_utc","status","failure_code","root_cause","payment_method","checkout_stage","is_subscription","customer_payment_history","recovery_action","day_of_week_utc"] as const;
type ExplanationRow={action:string;base_raw_margin:number;raw_margin:number;raw_probability:number;calibrated_probability:number;contributions:{feature:string;value:number}[]};
export class ExplanationUnavailable extends Error{
 constructor(public readonly status:number,message:string){super(message);}
}
const finite=(x:unknown):x is number=>typeof x==="number"&&Number.isFinite(x);
const probability=(x:unknown):x is number=>finite(x)&&x>=0&&x<=1;
function invalid():never{throw new ExplanationUnavailable(503,"Explanation unavailable or inconsistent with the original prediction.");}
export async function explainStoredDecision(value:unknown,opts:{fetcher?:typeof fetch;baseUrl?:string;timeoutMs?:number}={}){
 const e=value as ProbabilityEvidence;
 if(!e||e.source!=="ml_synthetic"||e.model_version!==MODEL_VERSION||e.artifact_sha256!==MODEL_SHA256||!e.inference_request)
   throw new ExplanationUnavailable(404,"No decision-time ML feature snapshot is available for this record.");
 const req=e.inference_request as any;
 if(!req||typeof req!=="object"||Object.keys(req).length!==5||req.mode!=="simulation"||req.currency!=="INR"||req.discount_percent!==15||
    !Array.isArray(req.actions)||!Array.isArray(e.candidates)||req.actions.length<1||req.actions.length>4||
    e.candidates.length!==req.actions.length||new Set(req.actions).size!==req.actions.length||
    req.actions.some((a:unknown)=>typeof a!=="string"||!Object.prototype.hasOwnProperty.call(ACTION_CONTRACT,a)||e.candidates.filter(c=>c.action===a&&probability(c.probability)).length!==1)||
    !req.context||typeof req.context!=="object"||Object.keys(req.context).length!==15||
    Object.keys(req.context).some(k=>k==="recovery_action"||!RAW_FEATURES.includes(k as any)))invalid();
 const url=new URL(opts.baseUrl??process.env.ML_SERVICE_URL??"http://127.0.0.1:8001");
 if(url.protocol!=="http:"||!["127.0.0.1","localhost","[::1]"].includes(url.hostname)||url.username||url.password)invalid();
 const timeout=opts.timeoutMs??Number(process.env.ML_TIMEOUT_MS??"2500");
 if(!Number.isInteger(timeout)||timeout<1||timeout>30000)invalid();
 const ctrl=new AbortController();
 let timer:ReturnType<typeof setTimeout>;
 const deadline=new Promise<never>((_,reject)=>{timer=setTimeout(()=>{reject(new ExplanationUnavailable(503,"Model explanation timed out."));ctrl.abort();},timeout);});
 const fetcher=opts.fetcher??fetch;
 const exchange=async()=>{
   const response=await fetcher(new URL("/v1/explain",url),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(req),signal:ctrl.signal,redirect:"error"});
   if(!response.ok)invalid();
   const data=await response.json();
   if(data?.model_version!==e.model_version||data.artifact_sha256!==e.artifact_sha256||
    data.family!=="xgboost"||data.calibration_method!=="platt"||data.mode!=="simulation"||
    data.data_source!=="synthetic"||data.method!==EXPLANATION_METHOD||data.units!=="uncalibrated_log_odds"||
    !Array.isArray(data.explanations)||data.explanations.length!==req.actions.length)invalid();
   const rows=data.explanations as ExplanationRow[];
   if(new Set(rows.map(r=>r?.action)).size!==rows.length)invalid();
   for(const row of rows){
     const candidate=e.candidates.find(c=>c.action===row?.action);
     if(!candidate||!req.actions.includes(row.action)||!finite(row.base_raw_margin)||!finite(row.raw_margin)||
       !probability(row.raw_probability)||!probability(row.calibrated_probability)||
       Math.abs(candidate.probability-row.calibrated_probability)>1e-8||
       Math.abs(1/(1+Math.exp(-row.raw_margin))-row.raw_probability)>2e-6||
       !Array.isArray(row.contributions)||row.contributions.length!==RAW_FEATURES.length||
       new Set(row.contributions.map(c=>c?.feature)).size!==RAW_FEATURES.length||
       row.contributions.some(c=>!c||!RAW_FEATURES.includes(c.feature as any)||!finite(c.value))||
       Math.abs(row.base_raw_margin+row.contributions.reduce((s,c)=>s+c.value,0)-row.raw_margin)>5e-5)invalid();
   }
   return {method:EXPLANATION_METHOD,units:"uncalibrated_log_odds",model_version:e.model_version,
    artifact_sha256:e.artifact_sha256,predicted_at:e.predicted_at,
    explanations:rows.map(r=>({action:r.action,base_raw_margin:r.base_raw_margin,raw_margin:r.raw_margin,
      raw_probability:r.raw_probability,calibrated_probability:r.calibrated_probability,
      contributions:r.contributions.map(c=>({feature:c.feature,value:c.value}))}))};
 };
 try{return await Promise.race([exchange(),deadline]);}
 catch(err){if(err instanceof ExplanationUnavailable)throw err;invalid();}
 finally{clearTimeout(timer!);ctrl.abort();}
}
