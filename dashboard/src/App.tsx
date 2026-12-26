import { useCallback, useEffect, useRef, useState } from "react";
import { SummaryCards } from "./components/SummaryCards";
import { ModelEvidence } from "./components/ModelEvidence";
import { OutcomeChart, RootCauseChart, ActionChart } from "./components/Charts";
import { AuditLogTable } from "./components/AuditLogTable";
import { DemoSimulator } from "./components/DemoSimulator";
import { ActionBreakdown } from "./components/ActionBreakdown";
import { DecisionLog } from "./components/DecisionLog";
import { OperationsPanel } from "./components/OperationsPanel";
import { Icon } from "./components/Icon";
import type { ReportData, AuditLogRow } from "./types";
import { API_BASE, apiFetch, getSecret, setSecret } from "./api";

const TABS = [
  { id: "overview", label: "Overview", icon: "overview", description: "Monitor synthetic recovery performance and recent decisions." },
  { id: "audit", label: "Audit trail", icon: "audit", description: "Inspect every decision, its evidence and recorded outcome." },
  { id: "human_review", label: "Human Review", icon: "review", description: "Review escalated and failed synthetic cases." },
  { id: "operations", label: "Operations", icon: "operations", description: "Monitor the worker, queue and dependency health." },
  { id: "evidence", label: "Model evidence", icon: "evidence", description: "Evaluate the frozen model and compare recovery policies." },
] as const;
type Tab=typeof TABS[number]["id"];
type AuditSelection={outcome:string;transaction:string};
const emptySelection:AuditSelection={outcome:"all",transaction:""};
function Brand(){return <div className="brand"><span className="brand-mark" aria-hidden="true"><Icon name="trend" size={23}/></span><div><strong>Recovery</strong><small>Payment intelligence</small></div></div>;}

function LoginIllustration(){
  return <div className="login-flow" aria-label="Recovery workflow: synthetic failure, model and policy, audited decision">
    <div className="flow-node"><div className="flow-icon"><Icon name="wallet" size={22}/></div><div><strong>Payment failure</strong><small>Synthetic event</small></div><Icon name="arrow" className="flow-arrow"/></div>
    <div className="flow-connector"><span/></div>
    <div className="flow-node flow-active"><div className="flow-icon"><Icon name="cpu" size={22}/></div><div><strong>Recovery engine</strong><small>Diagnosis, ML scoring &amp; policy</small></div><Icon name="layers" className="flow-arrow"/></div>
    <div className="flow-connector"><span/></div>
    <div className="flow-node"><div className="flow-icon"><Icon name="audit" size={22}/></div><div><strong>Audited decision</strong><small>Traceable outcome &amp; review</small></div><Icon name="check" className="flow-arrow"/></div>
  </div>;
}

export default function App() {
  const [report, setReport] = useState<ReportData | null>(null);
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>("overview");
  const [selection,setSelection]=useState<AuditSelection>(emptySelection);
  const [draft,setDraft]=useState("");
  const [adminSecret,setAdminSecret]=useState(()=>getSecret());
  const [role,setRole]=useState<"operator"|"viewer"|null>(null);
  const [updated,setUpdated]=useState<Date|null>(null);
  const [warming,setWarming]=useState(false);
  const [retryPaused,setRetryPaused]=useState(false);
  const request=useRef<AbortController|null>(null);
  const pendingRefresh=useRef(false);
  const hasSnapshot=useRef(false);
  const initialStarted=useRef(0);
  const paused=useRef(false);
  const fetchData=useCallback(async (manual=false):Promise<void>=>{
    const token=adminSecret;
    if(!token||token!==getSecret())return;
    if(paused.current&&!manual)return;
    if(request.current){pendingRefresh.current=true;return;}
    if(manual&&paused.current){
      paused.current=false;setRetryPaused(false);initialStarted.current=Date.now();setError(null);setWarming(false);
    }
    const ctrl=new AbortController();request.current=ctrl;
    // Give the hosted server more time on first connection; regular polling remains bounded.
    const warmup=Boolean(API_BASE&&!hasSnapshot.current);
    const remaining=Math.max(1000,90000-(Date.now()-initialStarted.current));
    const timeout=setTimeout(()=>ctrl.abort(),warmup?Math.min(30000,remaining):12000);
    const current=()=>request.current===ctrl&&token===getSecret();
    setLoading(true);
    try {
      const [session,reportRes,logsRes]=await Promise.all([
        apiFetch("/api/session",{signal:ctrl.signal}),apiFetch("/api/report",{signal:ctrl.signal}),apiFetch("/api/audit-log",{signal:ctrl.signal})
      ]);
      if(!current())return;
      if([session,reportRes,logsRes].some(r=>r.status===401||r.status===403)){
        setSecret("");setRole(null);setReport(null);setLogs([]);setUpdated(null);setWarming(false);setRetryPaused(false);setError("Access token rejected.");return;
      }
      if(!session.ok||!reportRes.ok||!logsRes.ok)throw new Error("API request failed");
      const [sessionData,newReport,newLogs]=await Promise.all([session.json(),reportRes.json(),logsRes.json()]);
      if(!current())return;
      if(!["operator","viewer"].includes(sessionData.role)||newReport.scope!=="synthetic_simulation"||!Array.isArray(newLogs))throw new Error("Invalid session or report");
      hasSnapshot.current=true;
      setRole(sessionData.role);setReport(newReport);setLogs(newLogs);setUpdated(new Date());setError(null);setWarming(false);setRetryPaused(false);
    }catch{
      if(current()){
        if(warmup&&Date.now()-initialStarted.current<90000){
          setWarming(true);setError(null);
        }else{
          if(!hasSnapshot.current&&warmup){paused.current=true;setRetryPaused(true);}
          setWarming(false);
          setError(API_BASE?"Simulation API unavailable. Check the service and try again.":"Local simulation API unavailable. Check the API and database.");
        }
      }
    }finally{
      clearTimeout(timeout);
      if(request.current===ctrl){
        request.current=null;setLoading(false);
        if(pendingRefresh.current&&token===getSecret()){pendingRefresh.current=false;void fetchData();}
      }
    }
  },[adminSecret]);
  useEffect(()=>{
    setSecret(adminSecret);
    hasSnapshot.current=false;paused.current=false;initialStarted.current=Date.now();
    setRole(null);setReport(null);setLogs([]);setError(null);setUpdated(null);setWarming(false);setRetryPaused(false);
    if(!adminSecret)return;
    void fetchData();
    const interval=setInterval(()=>void fetchData(),5000);
    return ()=>{clearInterval(interval);const ctrl=request.current;request.current=null;pendingRefresh.current=false;ctrl?.abort();};
  },[adminSecret,fetchData]);
  function signOut(){
    setSecret("");const ctrl=request.current;request.current=null;pendingRefresh.current=false;ctrl?.abort();
    setAdminSecret("");setDraft("");setRole(null);setReport(null);setLogs([]);setLoading(false);setError(null);setUpdated(null);setWarming(false);setRetryPaused(false);setActiveTab("overview");setSelection(emptySelection);
  }
  function navigate(id:Tab){setSelection(emptySelection);setActiveTab(id);}
  function inspect(outcome:string,transaction=""){setSelection({outcome,transaction});setActiveTab("audit");}
  const reviewRows=logs.filter(l=>l.outcome==="escalated"||l.outcome==="failed");
  const tab=TABS.find(t=>t.id===activeTab)!;

  if(!role)return <div className="login-shell">
    <div className="login-brand"><Brand/><div className="login-intro"><h1>Recover revenue.<br/>Understand every decision.</h1><p>Explore the complete lifecycle of a synthetic payment failure, from diagnosis to an auditable recovery decision.</p><LoginIllustration/></div><p className="login-footer"><Icon name="shield" size={16}/> Simulation environment · no real payments or messages</p></div>
    <main className="login-main"><div className="login-card"><div className="environment"><span/> {API_BASE?"Cloud demo":"Local workspace"}</div><h2>Connect to your workspace</h2><p>Enter your {API_BASE?"demo":"local"} operator or viewer access token.</p>
      <form onSubmit={e=>{e.preventDefault();const token=draft.trim();if(token===adminSecret){setSecret(token);void fetchData(true);}else{setSecret(token);setAdminSecret(token);}setDraft("");}}>
        <label htmlFor="access-token">{API_BASE?"Demo access token":"Local access token"}</label><div className="token-field"><Icon name="lock"/><input id="access-token" type="password" placeholder="Operator or viewer token" autoComplete="off" value={draft} onChange={e=>setDraft(e.target.value)}/></div>
        <button type="submit" className="primary connect-button" disabled={!draft.trim()||loading}>{loading?"Connecting…":"Connect"}<Icon name="arrow"/></button>
        {adminSecret&&<div className="login-actions">{retryPaused&&<button type="button" onClick={()=>void fetchData(true)}>Retry connection</button>}<button type="button" className="quiet-button" onClick={signOut}>Disconnect</button></div>}
      </form>
      {adminSecret&&!error&&(loading||warming)&&<div className="connection-progress" role="status"><span className="spinner"/><div><strong>{warming?"Waiting for the demo server":"Connecting to workspace"}</strong><p>{API_BASE?"The hosted service may be waking up. We’ll automatically retry for up to 90 seconds.":"Checking your access and loading the current report."}</p></div></div>}
      {error&&<p role="alert" className="notice error">{error}</p>}
      <div className="access-options"><div><Icon name="shield"/><div><strong>Operator</strong><small>Run simulations and review decisions</small></div></div><div><Icon name="audit"/><div><strong>Viewer</strong><small>Inspect reports and evidence (read-only)</small></div></div></div>
      <p className="login-note"><Icon name="lock" size={14}/> Access tokens stay in this browser session.</p>
      <a className="walkthrough-link" href="/demo.html"><Icon name="audit" size={17}/><span>View recorded walkthrough <small>No access token required</small></span><Icon name="arrow" size={17}/></a>
    </div></main>
  </div>;

  return <div className="workspace">
    <aside className="sidebar"><Brand/><div className="nav-caption">Workspace</div><nav aria-label="Dashboard navigation">
      {TABS.map(t=><button key={t.id} className={"nav-item"+(activeTab===t.id?" active":"")} aria-label={t.label} aria-current={activeTab===t.id?"page":undefined} onClick={()=>navigate(t.id)}><span className="nav-symbol"><Icon name={t.icon}/></span><span>{t.label}</span>{t.id==="human_review"&&reviewRows.length>0&&<span className="nav-count" title={reviewRows.length+" cases requiring review"}>{reviewRows.length}</span>}</button>)}
    </nav><div className="sidebar-bottom"><div className="sandbox-note"><div className="environment"><Icon name="shield" size={16}/> Synthetic mode</div><p>No external payments or messages.</p></div><div className="account"><span className="account-icon">{role==="operator"?"O":"V"}</span><div><strong>{role==="operator"?"Operator":"Viewer"}</strong><small>{API_BASE?"Cloud demo":"Local session"}</small></div><button className="disconnect" onClick={signOut} title="Disconnect"><Icon name="logout" size={17}/><span className="sr-only">Disconnect</span></button></div></div></aside>
    <main className="main-content">
      <header className="topbar"><div className="breadcrumb">Workspace <span>/</span> <strong>{tab.label}</strong></div><div className="topbar-actions"><span className="role-tag">{role==="operator"?"Operator access":"Viewer · read-only"}</span><span className={"freshness"+(error?" stale":"")} title="Report and audit refresh every five seconds"><i/>{error?"Stale data":updated?"Updated "+updated.toLocaleTimeString("en-IN",{hour:"2-digit",minute:"2-digit",second:"2-digit"}):"Awaiting data"}</span><button className="refresh-button" disabled={loading} onClick={()=>void fetchData(true)}><Icon name="refresh" className={loading?"rotating":undefined} size={16}/>{loading?"Refreshing…":"Refresh"}</button></div></header>
      <div className="page-content">
        <div className="page-heading"><div><h1>{tab.label}</h1><p>{tab.description}</p></div><span className="scope-tag"><Icon name="shield" size={14}/> Simulation</span></div>
        {error&&<p role="alert" className="notice error">{error} {updated?"Showing last successful snapshot.":""}</p>}
        {activeTab==="overview"&&report&&<SummaryCards report={report}/>}
        {role==="operator"&&<div className="simulator-slot" hidden={activeTab!=="overview"&&activeTab!=="audit"}><DemoSimulator onRefresh={fetchData} onComplete={()=>inspect("all")} compact={activeTab==="audit"} onOpen={()=>navigate("overview")}/></div>}
        {activeTab==="overview"&&report&&<>
          <div className="chart-grid"><OutcomeChart data={report.outcome_breakdown} onSelect={outcome=>inspect(outcome)}/><RootCauseChart data={report.root_cause_breakdown}/><ActionChart data={report.action_breakdown}/></div>
          <DecisionLog logs={logs} onViewAll={()=>navigate("audit")} onInspect={id=>inspect("all",id)}/><ActionBreakdown report={report}/>
        </>}
        {activeTab==="audit"&&<AuditLogTable key={selection.outcome+"|"+selection.transaction} rows={logs} onRefresh={fetchData} canMutate={role==="operator"} initialOutcome={selection.outcome} initialTransaction={selection.transaction}/>}
        {activeTab==="human_review"&&<><div className="review-summary"><div><span>Awaiting human review</span><strong>{reviewRows.length.toLocaleString("en-IN")}</strong></div><div><span>Escalated</span><strong>{reviewRows.filter(r=>r.outcome==="escalated").length}</strong></div><div><span>Failed</span><strong>{reviewRows.filter(r=>r.outcome==="failed").length}</strong></div></div><AuditLogTable rows={reviewRows} onRefresh={fetchData} canMutate={role==="operator"} reviewMode/></>}
        {activeTab==="operations"&&<OperationsPanel adminSecret={adminSecret}/>}
        {activeTab==="evidence"&&<ModelEvidence/>}
      </div>
    </main>
  </div>;
}
