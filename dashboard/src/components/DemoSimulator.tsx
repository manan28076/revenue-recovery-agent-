import { useEffect, useRef, useState } from "react";

import {Icon} from "./Icon";
import {API_BASE,getSecret} from "../api";
const STORAGE_KEY = "active_simulation_intent_v2";
type Intent={key:string;failureCode:string;jobId?:string};
type FailedJob={transactionId:string;attemptCount:number;maxAttempts:number;lastError:string|null;updatedAt:string};
const failureLabels:Record<string,string>={ml_unavailable:"ML service unavailable",ml_invalid:"Invalid ML response",circuit_open:"ML circuit open",database_unavailable:"Database unavailable",lease_expired:"Worker lease expired",internal_error:"Internal processing failure",legacy_unresolved:"Legacy request requires review"};

const validId=(id:unknown):id is string=>typeof id==="string" && /^sim_[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);

function storedIntent():Intent|null{
  try{
    const v=JSON.parse(sessionStorage.getItem(STORAGE_KEY)??"null");
    return v && typeof v.key==="string" && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v.key) &&
      ["checkout_abandoned","insufficient_funds","card_declined","invoice_overdue","fraud_suspected"].includes(v.failureCode) &&
      (v.jobId===undefined||validId(v.jobId))?v:null;
  }catch{return null;}
}
function rememberIntent(intent:Intent|null){
  if(intent)sessionStorage.setItem(STORAGE_KEY,JSON.stringify(intent));else sessionStorage.removeItem(STORAGE_KEY);
}
function sleep(ms:number,signal:AbortSignal){
  return new Promise<void>((resolve,reject)=>{
    if(signal.aborted){reject(new Error("Status check stopped."));return;}
    const timer=setTimeout(()=>{signal.removeEventListener("abort",abort);resolve();},ms);
    const abort=()=>{clearTimeout(timer);reject(new Error("Status check stopped."));};
    signal.addEventListener("abort",abort,{once:true});
  });
}

interface DemoSimulatorProps {
  onRefresh: () => void;
  onComplete?: () => void;
  pollIntervalMs?: number;
  pollLimit?: number;
  compact?: boolean;
  onOpen?: () => void;
}

export function DemoSimulator({ onRefresh, onComplete, pollIntervalMs=750, pollLimit=80, compact=false, onOpen }: DemoSimulatorProps) {
  const [running, setRunning] = useState(false);
  const [phase,setPhase]=useState<"idle"|"submitting"|"queued"|"processing"|"retry_wait"|"completed"|"failed"|"uncertain">("idle");
  const [intent,setIntent]=useState<Intent|null>(storedIntent);
  const jobId=intent?.jobId??null;
  const [step,setStep]=useState<string|null>(()=>storedIntent()?"A previous simulation request can be resumed.":null);
  const [errorDetails,setErrorDetails]=useState<string|null>(null);
  const [activeTxn,setActiveTxn]=useState<string|null>(null);
  const [failureType,setFailureType]=useState(()=>storedIntent()?.failureCode??"checkout_abandoned");
  const active=useRef<AbortController|null>(null);
  const [failedJobs,setFailedJobs]=useState<FailedJob[]|null>(null);
  const [historyError,setHistoryError]=useState<string|null>(null);
  const [loadingHistory,setLoadingHistory]=useState(false);
  const historyController=useRef<AbortController|null>(null);
  useEffect(()=>()=>historyController.current?.abort(),[]);
  async function loadFailedJobs(){
    if(historyController.current)return;
    const ctrl=new AbortController();historyController.current=ctrl;setLoadingHistory(true);setHistoryError(null);
    const timeout=setTimeout(()=>ctrl.abort(),10000);
    try{
      const response=await fetch(API_BASE+"/api/simulation-jobs/failed",{headers:{Authorization:"Bearer "+getSecret()},cache:"no-store",redirect:"error",signal:ctrl.signal});
      if(!response.ok)throw new Error("Failed-job history unavailable.");
      const body=await response.json();
      if(!Array.isArray(body.jobs))throw new Error("Invalid failed-job history.");
      setFailedJobs(body.jobs.filter((j:any)=>validId(j.transactionId)&&Number.isInteger(j.attemptCount)&&Number.isInteger(j.maxAttempts)));
    }catch(err){setHistoryError((err as Error).message||"History unavailable.");}
    finally{clearTimeout(timeout);historyController.current=null;setLoadingHistory(false);}
  }
  useEffect(()=>()=>{const controller=active.current;active.current=null;controller?.abort();},[]);
  function track(value:Intent|null){
    rememberIntent(value);setIntent(value);
    if(value?.jobId)setActiveTxn(value.jobId);
  }
  function finish(body:any,id:string){
    const audit=body.result?.auditEntry;
    if(body.jobId!==id||body.transactionId!==id||body.result?.transactionId!==id||audit?.transaction_id!==id||audit?.execution_mode!=="simulation")
      throw new Error("Unexpected simulation result.");
    const predicted=(audit.predicted_recovery_amount??0)/100;
    setStep(audit.outcome==="pending"
      ? `Simulation complete: ${audit.action_taken}. Predicted value: ₹${predicted.toLocaleString("en-IN")} (unconfirmed estimate; no payment or message sent).`
      : `Simulation complete: ${audit.outcome} · ${audit.action_taken}.`);
    setPhase("completed");track(null);onRefresh();onComplete?.();
  }
  async function poll(id:string,signal:AbortSignal){
    for(let attempt=0;attempt<pollLimit;attempt++){
      const res=await fetch(API_BASE+"/api/simulation-jobs/"+encodeURIComponent(id),{
        headers:{Authorization:"Bearer "+getSecret()},signal,cache:"no-store",redirect:"error"
      });
      if(!res.ok)throw new Error(res.status===404?"Job not found or expired; inspect the simulation audit before submitting another.":"Job status unavailable; check again.");
      const body=await res.json();
      if(body.jobId!==id || body.transactionId!==id)throw new Error("Unexpected job identity.");
      if(body.status==="queued"){setPhase("queued");setStep("Queued — waiting for the background worker.");}
      else if(body.status==="processing"){setPhase("processing");setStep("Processing — running the ML recovery simulation.");}
      else if(body.status==="retry_wait"){
        setPhase("retry_wait");
        const attempt=Number.isInteger(body.attemptCount)?body.attemptCount:0;
        const max=Number.isInteger(body.maxAttempts)?body.maxAttempts:0;
        const next=new Date(body.nextAttemptAt);
        setStep(`Retry scheduled (attempt ${attempt} of ${max} finished). ${Number.isFinite(next.getTime())?"Next eligible at "+next.toLocaleTimeString()+".":""}`);
      }else if(body.status==="failed"){
        track(null);
        setPhase("failed");setStep("Simulation job failed.");
        setErrorDetails(`The worker could not finish${Number.isInteger(body.attemptCount)?" after "+body.attemptCount+" attempt(s)":""}. No external payment action was performed.`);
        return;
      }else if(body.status==="completed"){
        finish(body,id);
        return;
      }else if(body.status==="submission_unconfirmed"){
        throw new Error("Queue record missing. Retry the same submission.");
      }else throw new Error("Unrecognized simulation job state.");
      if(attempt+1<pollLimit)await sleep(pollIntervalMs,signal);
    }
    throw new Error("Status check timed out. The background job may still be running; check it again.");
  }
  async function handleSimulateFlow(checkOnly=false) {
    if(active.current)return;
    const controller=new AbortController();
    active.current=controller;
    const timer=setTimeout(()=>controller.abort(),Math.max(15000,pollIntervalMs*pollLimit+10000));
    setRunning(true);setErrorDetails(null);
    let current=intent;
    try{
      if(!current){
        current={key:crypto.randomUUID(),failureCode:failureType};
        // Persist before issuing POST. If storage is unavailable, do not submit.
        track(current);
      }
      if(!checkOnly||!current.jobId){
        setPhase("submitting");setStep("Submitting synthetic failure event...");
        const res=await fetch(API_BASE+"/api/simulation-jobs",{
          method:"POST",redirect:"error",headers:{"Content-Type":"application/json",Authorization:"Bearer "+getSecret(),"Idempotency-Key":current.key},
          body:JSON.stringify({failureCode:current.failureCode}),signal:controller.signal
        });
        const body=await res.json();
        if(validId(body.jobId)){
          if(current.jobId&&current.jobId!==body.jobId)throw new Error("Unexpected job identity.");
          current={...current,jobId:body.jobId};track(current);
        }
        if(res.status===200&&body.status==="completed"&&current.jobId){finish(body,current.jobId);return;}
        if(res.status===200&&body.status==="failed"&&current.jobId&&body.transactionId===current.jobId){
          track(null);setPhase("failed");setStep("Simulation job failed.");setErrorDetails("This original request has reached a terminal failure. No external payment action was performed.");return;
        }
        if(res.status!==202||!["queued","processing","retry_wait"].includes(body.status)||!current.jobId||body.transactionId!==current.jobId)
          throw new Error(body.error||"Submission unavailable. Retry the same submission.");
        setPhase(body.status==="processing"?"processing":body.status==="retry_wait"?"retry_wait":"queued");
        setStep(body.status==="processing"?"Processing — running the ML recovery simulation.":body.status==="retry_wait"?"Retry scheduled by the worker.":"Queued — waiting for the background worker.");
      }
      if(current.jobId)await poll(current.jobId,controller.signal);
    }catch(err){
      if(active.current===controller){
        setPhase("uncertain");setErrorDetails((err as Error).message||"Status check unavailable.");
        setStep("Request not confirmed — retry the same submission or check status.");
      }
    }finally{
      clearTimeout(timer);
      if(active.current===controller){active.current=null;setRunning(false);}
    }
  }

  const state=running?"running":errorDetails?"error":step?.startsWith("Simulation complete")?"success":"idle";
  return (
    <section className={"panel simulator"+(compact?" simulator-compact":"")}>
      <div className="section-heading"><div className="sim-heading"><span className="sim-heading-icon"><Icon name="play" size={20}/></span><div><h2>Recovery simulator</h2><p>{compact?"Run another synthetic failure from Overview.":"Submit a synthetic failure to the background ML worker."}</p></div></div>{compact?<button className="text-button" onClick={onOpen}>Open simulator <Icon name="arrow" size={16}/></button>:<span className="scope-tag">Sandbox</span>}</div>
      {!compact&&<><div className="sim-controls">
        <div className="sim-field">
          <label htmlFor="failure-scenario">Payment Failure Scenario</label>
          <select
            id="failure-scenario"
            value={failureType}
            onChange={(e) => setFailureType(e.target.value)}
            disabled={running||!!intent}
          >
            <option value="checkout_abandoned">Checkout Abandoned (UPI)</option>
            <option value="insufficient_funds">Insufficient Funds (Card)</option>
            <option value="card_declined">Card Declined (Issuer)</option>
            <option value="invoice_overdue">Invoice Overdue (B2B)</option>
            <option value="fraud_suspected">Fraud Suspected (High Risk)</option>
          </select>
        </div>

        <button onClick={()=>void handleSimulateFlow(false)} disabled={running} className="primary">
          {running ? "Checking job..." : intent ? "Retry same submission" : "Run recovery simulation"}
        </button>
        {jobId&&!running&&<button onClick={()=>void handleSimulateFlow(true)}>Check job status</button>}
        {intent&&!running&&<button onClick={()=>{track(null);setPhase("idle");setStep("Tracking cleared. A running job is not cancelled.");setErrorDetails(null);}} >Clear tracking</button>}
      </div>

      <div className="sim-history">
        <button className="quiet-button" disabled={loadingHistory} onClick={()=>void loadFailedJobs()}>
          {loadingHistory?"Loading failed jobs...":failedJobs?"Refresh failed jobs":"View failed jobs"}
        </button>
        {historyError&&<p role="alert" style={{color:"var(--ledger-red)",fontSize:"0.8rem"}}>{historyError}</p>}
        {failedJobs&&<div style={{marginTop:"10px",maxHeight:"220px",overflow:"auto"}}>
          {failedJobs.length===0?<p style={{fontSize:"0.85rem",color:"var(--paper-muted)"}}>No terminal failed jobs.</p>:<table style={{width:"100%",fontSize:"0.8rem",textAlign:"left",color:"var(--paper)"}}>
            <thead><tr><th>Job ID</th><th>Attempts</th><th>Last failure</th></tr></thead>
            <tbody>{failedJobs.map(job=><tr key={job.transactionId}><td style={{fontFamily:"var(--font-mono)",wordBreak:"break-all"}}>{job.transactionId}</td><td>{job.attemptCount}/{job.maxAttempts}</td><td>{failureLabels[job.lastError??""]??"Unknown failure"}</td></tr>)}</tbody>
          </table>}
        </div>}
      </div>

      </>}
      {phase!=="idle"&&<div className="job-progress" aria-label="Simulation job lifecycle">{(["submitting","queued","processing","completed"] as const).map((stage,index)=>{const labels=["Submit","Queue","Worker","Complete"];const current=phase==="retry_wait"?"processing":phase;const stages=["submitting","queued","processing","completed"];const currentIndex=stages.indexOf(current);const tone=currentIndex<0?"unknown":index<currentIndex||phase==="completed"?"done":index===currentIndex?"active":"waiting";return <div className={"job-stage "+tone} key={stage}><span>{tone==="done"?<Icon name="check" size={15}/>:tone==="active"&&running?<span className="spinner small"/>:index+1}</span><strong>{labels[index]}</strong></div>;})}</div>}
      {step && (
        <div role="status" aria-live="polite" className={"sim-status "+state}>
          <span className="sim-status-text">
            {step} {errorDetails ? `(${errorDetails})` : ""}
          </span>
          {(jobId||activeTxn) && <span className="sim-job-id">Job ID: {jobId||activeTxn}</span>}
        </div>
      )}
    </section>
  );
}
