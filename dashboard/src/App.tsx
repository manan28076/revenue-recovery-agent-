import { useCallback, useEffect, useRef, useState } from "react";
import { SummaryCards } from "./components/SummaryCards";
import { ModelEvidence } from "./components/ModelEvidence";
import { OutcomeChart, RootCauseChart, ActionChart } from "./components/Charts";
import { AuditLogTable } from "./components/AuditLogTable";
import { DemoSimulator } from "./components/DemoSimulator";
import { ActionBreakdown } from "./components/ActionBreakdown";
import { DecisionLog } from "./components/DecisionLog";
import { OperationsPanel } from "./components/OperationsPanel";
import type { ReportData, AuditLogRow } from "./types";
import {API_BASE,apiFetch,getSecret,setSecret} from "./api";

const TABS = [
  { id: "overview", label: "Overview", symbol: "◫", description: "Recovery performance and decision activity" },
  { id: "audit", label: "Audit trail", symbol: "≡", description: "Inspect individual decisions and their reasoning" },
  { id: "human_review", label: "Human Review", symbol: "◇", description: "Escalated and failed synthetic cases" },
  { id: "operations", label: "Operations", symbol: "∿", description: "Worker, database and service health" },
  { id: "evidence", label: "Model evidence", symbol: "▥", description: "Frozen offline validation and policy benchmarks" },
] as const;
type Tab=typeof TABS[number]["id"];

function Brand(){return <div className="brand"><span className="brand-mark" aria-hidden="true"><i/><i/><i/></span><div><strong>Recovery</strong><small>Revenue intelligence</small></div></div>;}

export default function App() {
  const [report, setReport] = useState<ReportData | null>(null);
  const [logs, setLogs] = useState<AuditLogRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>("overview");
  const [draft,setDraft]=useState("");
  const [adminSecret,setAdminSecret]=useState(()=>getSecret());
  const [role,setRole]=useState<"operator"|"viewer"|null>(null);
  const [updated,setUpdated]=useState<Date|null>(null);
  const request=useRef<AbortController|null>(null);
  const pendingRefresh=useRef(false);
  const fetchData=useCallback(async ():Promise<void>=>{
    const token=adminSecret;
    if(!token||token!==getSecret())return;
    if(request.current){pendingRefresh.current=true;return;}
    const ctrl=new AbortController();request.current=ctrl;
    const timeout=setTimeout(()=>ctrl.abort(),12000);
    const current=()=>request.current===ctrl&&token===getSecret();
    setLoading(true);
    try {
      const [session,reportRes,logsRes]=await Promise.all([
        apiFetch("/api/session",{signal:ctrl.signal}),apiFetch("/api/report",{signal:ctrl.signal}),apiFetch("/api/audit-log",{signal:ctrl.signal})
      ]);
      if(!current())return;
      if([session,reportRes,logsRes].some(r=>r.status===401||r.status===403)){
        setSecret("");setRole(null);setReport(null);setLogs([]);setUpdated(null);setError("Access token rejected.");return;
      }
      if(!session.ok||!reportRes.ok||!logsRes.ok)throw new Error("API request failed");
      const [sessionData,newReport,newLogs]=await Promise.all([session.json(),reportRes.json(),logsRes.json()]);
      if(!current())return;
      if(!["operator","viewer"].includes(sessionData.role)||newReport.scope!=="synthetic_simulation"||!Array.isArray(newLogs))throw new Error("Invalid session or report");
      setRole(sessionData.role);setReport(newReport);setLogs(newLogs);setUpdated(new Date());setError(null);
    }catch{
      if(current())setError("Local simulation API unavailable. Check the API and database.");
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
    setRole(null);setReport(null);setLogs([]);setError(null);setUpdated(null);
    if(!adminSecret)return;
    void fetchData();
    const interval=setInterval(fetchData,5000);
    return ()=>{clearInterval(interval);const ctrl=request.current;request.current=null;pendingRefresh.current=false;ctrl?.abort();};
  },[adminSecret,fetchData]);
  function signOut(){
    setSecret("");const ctrl=request.current;request.current=null;pendingRefresh.current=false;ctrl?.abort();
    setAdminSecret("");setDraft("");setRole(null);setReport(null);setLogs([]);setLoading(false);setError(null);setUpdated(null);setActiveTab("overview");
  }
  const reviewRows=logs.filter(l=>l.outcome==="escalated"||l.outcome==="failed");
  const tab=TABS.find(t=>t.id===activeTab)!;

  if(!role)return <div className="login-shell">
    <div className="login-brand"><Brand/><div className="login-intro"><h1>Revenue recovery workspace</h1><p>A workspace for monitoring ML-powered recovery decisions, auditing outcomes, and testing synthetic payment failures.</p><div className="login-feature"><strong>Operators</strong> · Run simulations and review decisions</div><div className="login-feature"><strong>Viewers</strong> · Inspect reports, evidence and health</div></div><p className="login-footer">Simulation environment · no real payments</p></div>
    <main className="login-main"><div className="login-card"><div className="environment"><span/> {API_BASE?"CLOUD DEMO":"LOCAL WORKSPACE"}</div><h2>Connect to recovery</h2><p>Enter your {API_BASE?"demo":"local"} operator or viewer access token.</p>
      <form onSubmit={e=>{e.preventDefault();const token=draft.trim();if(token===adminSecret){setSecret(token);void fetchData();}else{setSecret(token);setAdminSecret(token);}setDraft("");}}>
        <label htmlFor="access-token">{API_BASE?"Demo access token":"Local access token"}</label><input id="access-token" type="password" placeholder="Operator or viewer token" autoComplete="off" value={draft} onChange={e=>setDraft(e.target.value)}/>
        <button type="submit" className="primary" disabled={!draft.trim()||loading}>{loading?"Connecting…":"Connect"}</button>
        {adminSecret&&<button type="button" onClick={signOut}>Disconnect</button>}
      </form>{error&&<p role="alert" className="notice error">{error}</p>}<p className="login-note">Tokens stay in this browser session. Viewer access is read-only.</p>
    </div></main>
  </div>;

  return <div className="workspace">
    <aside className="sidebar"><Brand/><div className="nav-caption">WORKSPACE</div><nav aria-label="Dashboard navigation">
      {TABS.map(t=><button key={t.id} className={"nav-item"+(activeTab===t.id?" active":"")} aria-label={t.label} aria-current={activeTab===t.id?"page":undefined} onClick={()=>setActiveTab(t.id)}><span aria-hidden="true" className="nav-symbol">{t.symbol}</span><span>{t.label}</span>{t.id==="human_review"&&reviewRows.length>0&&<span className="nav-count" title={reviewRows.length+" cases requiring review"}>{reviewRows.length}</span>}</button>)}
    </nav><div className="sidebar-bottom"><div className="environment"><span/> Synthetic mode</div><p>No external payments or messages.</p><div className="account"><span className="account-icon">{role==="operator"?"O":"V"}</span><div><strong>{role==="operator"?"Operator":"Viewer"}</strong><small>Local session</small></div></div><button className="disconnect" onClick={signOut}>Disconnect</button></div></aside>
    <main className="main-content">
      <header className="topbar"><div className="breadcrumb">Recovery console <span>/</span> {tab.label}</div><div className="topbar-actions"><span className="role-tag">{role==="operator"?"Operator access":"Viewer · read-only"}</span><span className={"freshness"+(error?" stale":"")} title="Report and audit refresh every five seconds"><i/>{error?"Stale data":updated?"Updated "+updated.toLocaleTimeString("en-IN",{hour:"2-digit",minute:"2-digit",second:"2-digit"}):"Awaiting data"}</span><button className="refresh-button" disabled={loading} onClick={()=>void fetchData()}>{loading?"Refreshing…":"Refresh"}</button></div></header>
      <div className="page-content">
        <div className="page-heading"><div><h1>{tab.label}</h1><p>{tab.description}</p></div><span className="scope-tag">Local simulation</span></div>
        {error&&<p role="alert" className="notice error">{error} {updated?"Showing last successful snapshot.":""}</p>}
        {activeTab==="overview"&&report&&<SummaryCards report={report}/>}
        {role==="operator"&&<div hidden={activeTab!=="overview"&&activeTab!=="audit"}><DemoSimulator onRefresh={fetchData} onComplete={()=>setActiveTab("audit")}/></div>}
        {activeTab==="overview"&&report&&<>
          <div className="chart-grid"><OutcomeChart data={report.outcome_breakdown}/><RootCauseChart data={report.root_cause_breakdown}/><ActionChart data={report.action_breakdown}/></div>
          <div className="panel-heading"><h2>Decision activity</h2><button onClick={()=>setActiveTab("audit")}>View audit trail</button></div>
          <DecisionLog logs={logs}/><ActionBreakdown report={report}/>
        </>}
        {activeTab==="audit"&&<AuditLogTable rows={logs} onRefresh={fetchData} canMutate={role==="operator"}/>}
        {activeTab==="human_review"&&<AuditLogTable rows={reviewRows} onRefresh={fetchData} canMutate={role==="operator"}/>}
        {activeTab==="operations"&&<OperationsPanel adminSecret={adminSecret}/>}
        {activeTab==="evidence"&&<ModelEvidence/>}
      </div>
    </main>
  </div>;
}
