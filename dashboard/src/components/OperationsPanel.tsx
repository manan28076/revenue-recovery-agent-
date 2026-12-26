import {useCallback,useEffect,useRef,useState} from "react";
import "./OperationsPanel.css";
import {Icon, type IconName} from "./Icon";
import {API_BASE as API,getSecret} from "../api";
type Health={status:string;latencyMs?:number};
type Latency={samples:number;meanMs:number|null;p50Ms:number|null;p95Ms:number|null;maxMs:number|null};
type Worker={workerId:string;liveness:string;concurrency:number;lastSeenAt:string;lastScanAt:string|null;lastScanStatus:string|null;scanFailures:number;scanCount:number;publishRequests:number;telemetryDropped:number};
type Snapshot={observedAt:string;windowMinutes:number;overall:string;services:Record<string,Health>;queueEnabled:boolean;brokerCounts:Record<string,number>|null;modelVersion:string|null;apiTelemetry:{pending:number;dropped:number;inFlight:boolean};durable:null|{workflowCounts:Record<string,number>;due:{count:number;oldestDueMs:number|null};attemptCounts:{state:string;errorCode:string|null;count:number}[];latencies:(Latency&{kind:string;label:string;successes:number;failures:number})[];workflowLatency:Record<string,Latency>;breakerEvents:Record<string,number>;circuit:{state:string;failures:number;openUntil:string|null}|null;workers:Worker[];activeWorkers:number;workerListLimit:number;heartbeatStaleMs:number}};
const ms=(value:number|null|undefined)=>typeof value==="number"&&Number.isFinite(value)?value>=1000?(value/1000).toFixed(2)+" s":value.toFixed(1)+" ms":"—";
const num=(value:number|undefined|null)=>typeof value==="number"?value.toLocaleString("en-IN"):"—";
const time=(value:string|null|undefined)=>value?new Date(value).toLocaleTimeString():"—";
function statusTone(s:string){return ["ready","healthy","active","closed","ok"].includes(s)?"good":["unavailable","stale","open","mismatch","database_error","broker_error"].includes(s)?"bad":"neutral";}
function Status({value}:{value:string}){return <span className={"ops-chip "+statusTone(value)}>{value.replaceAll("_"," ")}</span>;}
function Metric({label,value,detail}:{label:string;value:string|number;detail?:string}){return <div className="ops-metric"><div className="ops-label">{label}</div><div className="ops-value">{value}</div>{detail&&<div className="ops-muted">{detail}</div>}</div>;}
export function OperationsPanel({adminSecret}:{adminSecret?:string}={}){
  const [data,setData]=useState<Snapshot|null>(null),[error,setError]=useState<string|null>(null),[loading,setLoading]=useState(false),[minutes,setMinutes]=useState(15);
  const pending=useRef<AbortController|null>(null);
  const load=useCallback(async()=>{
    if(pending.current)return;
    const controller=new AbortController();pending.current=controller;setLoading(true);
    const timeout=setTimeout(()=>controller.abort(),6000);
    try{
      const secret=adminSecret||getSecret();
      const response=await fetch(API+"/api/operations?minutes="+minutes,{headers:{Authorization:"Bearer "+secret},cache:"no-store",redirect:"error",signal:controller.signal});
      if(response.status===401||response.status===503)throw new Error(response.status===401?"Enter the access token to view operations.":"Operations snapshot unavailable.");
      if(!response.ok)throw new Error("Could not load operations.");
      const body=await response.json() as Snapshot;
      if(!body||typeof body.observedAt!=="string"||!body.services||!body.apiTelemetry||!("durable" in body))throw new Error("Invalid operations snapshot.");
      if(pending.current===controller&&!controller.signal.aborted){setData(body);setError(null);}
    }catch(e){if(pending.current===controller)setError(e instanceof Error?e.message:"Snapshot unavailable.");}
    finally{clearTimeout(timeout);if(pending.current===controller){pending.current=null;setLoading(false);}}
  },[minutes,adminSecret]);
  useEffect(()=>{
    setData(null);setError(null);void load();
    const timer=setInterval(()=>void load(),5000);
    return ()=>{clearInterval(timer);const active=pending.current;pending.current=null;active?.abort();};
  },[load]);
  const d=data?.durable;
  const serviceIcons:Record<string,IconName>={api:"server",postgres:"database",redis:"layers",ml:"cpu"};
  const measured=d?.latencies.filter(v=>typeof v.p95Ms==="number"&&Number.isFinite(v.p95Ms)&&v.p95Ms>=0).sort((a,b)=>(b.p95Ms??0)-(a.p95Ms??0)).slice(0,8)??[];
  const maxP95=Math.max(1,...measured.map(v=>v.p95Ms??0));
  return <section className="ops-panel" aria-label="System operations">
    <div className="ops-heading"><div><h2>System operations</h2><p className="ops-muted">Local simulation · live dependency checks and measured telemetry</p></div>
      <div className="ops-controls"><label>Activity window <select value={minutes} onChange={e=>setMinutes(Number(e.target.value))}><option value={15}>15 min</option><option value={60}>60 min</option></select></label>
      <button onClick={()=>void load()} disabled={loading}>{loading?"Checking…":"Refresh"}</button></div>
    </div>
    {error&&<p role="alert" className="error">{error}{data?" Last successful snapshot shown below; it may be stale.":""}</p>}
    {!data&&<p className="ops-muted" role="status">{loading?"Checking services…":"No snapshot available."}</p>}
    {data&&<>
      <div className="ops-status-line"><Status value={error?"stale":data.overall}/><span className="ops-muted">Checked {time(data.observedAt)} · refreshes every 5 s</span><span className="ops-muted">{data.queueEnabled?"Queue enabled":"Queue disabled"}</span></div>
      <div className="ops-services">
        {(["api","postgres","redis","ml"] as const).map(key=><div className="ops-box" key={key}><div className="ops-service-title"><strong><span className="ops-service-icon"><Icon name={serviceIcons[key]}/></span>{{api:"API",postgres:"PostgreSQL",redis:"Redis / BullMQ",ml:"ML model"}[key]}</strong><Status value={data.services[key]?.status??"unknown"}/></div><div className="ops-muted">{key==="api"?"Responded to health request":ms(data.services[key]?.latencyMs)+" check latency"}</div>{key==="ml"&&data.modelVersion&&<div className="ops-muted">{data.modelVersion}</div>}</div>)}
      </div>
      <h3>Durable workload <span className="ops-muted">all retained jobs</span></h3>
      {d?<div className="ops-grid">{(["queued","processing","retry_wait","completed","failed"] as const).map(key=><Metric key={key} label={key.replaceAll("_"," ")} value={num(d.workflowCounts[key])}/>)}<Metric label="Due to run" value={num(d.due.count)} detail={"Oldest overdue: "+ms(d.due.oldestDueMs)}/></div>:<p className="ops-muted">Database snapshot unavailable — workload values are unknown.</p>}
      <div className="ops-two">
        <div className="ops-box"><h3>Queue · live broker</h3>{data.brokerCounts?<div className="ops-grid">{["waiting","active","delayed","failed"].map(k=><Metric key={k} label={k} value={num(data.brokerCounts?.[k])}/>)}</div>:<p className="ops-muted">Broker not reachable — counts unavailable.</p>}</div>
        <div className="ops-box"><h3>ML circuit breaker</h3>{d?.circuit?<><div className="ops-status-line"><Status value={d.circuit.state}/><span className="ops-muted">{d.circuit.failures} consecutive failures</span></div>{d.circuit.openUntil&&<div className="ops-muted">Open until {time(d.circuit.openUntil)}</div>}<div className="ops-grid">{["open","half_open","closed","blocked"].map(k=><Metric key={k} label={k.replaceAll("_"," ")} value={num(d.breakerEvents[k]??0)}/>)}</div></>:<p className="ops-muted">Circuit state unavailable.</p>}</div>
      </div>
      <h3>Workers <span className="ops-muted">{d?num(d.activeWorkers)+" active":"unknown"}</span></h3>
      {d&&d.workers.length>0?<div className="ops-table-wrap"><table><thead><tr><th>Worker</th><th>Heartbeat</th><th>Concurrency</th><th>Last reconciliation</th><th>Scan errors</th><th>Telemetry dropped</th></tr></thead><tbody>{d.workers.map(w=><tr key={w.workerId}><td><code title={w.workerId}>{w.workerId.slice(0,8)}</code></td><td><Status value={w.liveness}/> <span className="ops-muted">{time(w.lastSeenAt)}</span></td><td>{w.concurrency}</td><td>{w.lastScanStatus?<Status value={w.lastScanStatus}/>:"—"} <span className="ops-muted">{time(w.lastScanAt)}</span></td><td>{w.scanFailures}/{w.scanCount}</td><td>{w.telemetryDropped}</td></tr>)}</tbody></table></div>:<p className="ops-muted">{d?"No worker heartbeat recorded.":"Worker state unavailable."}</p>}
      <h3>Measured latency <span className="ops-muted">last {data.windowMinutes} min</span></h3>
      <div className="ops-grid"><Metric label="Initial queue wait · p95" value={ms(d?.workflowLatency.queue_wait?.p95Ms)} detail={d?(d.workflowLatency.queue_wait?.samples??0)+" samples":"Samples unavailable"}/><Metric label="Completed job · p95" value={ms(d?.workflowLatency.completed_end_to_end?.p95Ms)} detail={d?(d.workflowLatency.completed_end_to_end?.samples??0)+" samples":"Samples unavailable"}/><Metric label="ML prediction · p95" value={ms(d?.latencies.find(x=>x.kind==="ml")?.p95Ms)} detail={d?(d.latencies.find(x=>x.kind==="ml")?.samples??0)+" calls":"Samples unavailable"}/><Metric label="API admission · p95" value={ms(d?.latencies.find(x=>x.label==="POST /api/simulation-jobs")?.p95Ms)}/></div>
      {measured.length>0&&<div className="ops-box latency-visual"><div className="section-heading"><div><h3>Slowest operations by p95</h3><p>Measured in the selected activity window · up to eight operations</p></div></div>{measured.map(v=><div className="latency-row" key={v.kind+v.label}><span>{v.kind==="http"?v.label:v.kind+" / "+v.label}</span><div className="bar-track" aria-hidden="true"><span style={{width:(v.p95Ms??0)/maxP95*100+"%"}}/></div><strong>{ms(v.p95Ms)}</strong></div>)}</div>}
      {d?.latencies.length?<div className="ops-table-wrap"><table><thead><tr><th>Operation</th><th>Samples</th><th>Failures</th><th>Median</th><th>p95</th><th>Max</th></tr></thead><tbody>{d.latencies.map(v=><tr key={v.kind+v.label}><td>{v.kind==="http"?v.label:v.kind+" / "+v.label}</td><td>{v.samples}</td><td>{v.failures}</td><td>{ms(v.p50Ms)}</td><td>{ms(v.p95Ms)}</td><td>{ms(v.maxMs)}</td></tr>)}</tbody></table></div>:<p className="ops-muted">No measured samples available for this window.</p>}
      <h3>Attempt outcomes <span className="ops-muted">last {data.windowMinutes} min</span></h3>
      {d?.attemptCounts.length?<div className="ops-grid">{d.attemptCounts.map(a=><Metric key={a.state+String(a.errorCode)} label={a.errorCode?.replaceAll("_"," ")??a.state} value={a.count}/>)}</div>:<p className="ops-muted">No attempts recorded in this window.</p>}
      <p className="ops-muted">API telemetry pending: {data.apiTelemetry.pending} · dropped since API start: {data.apiTelemetry.dropped}. Latency samples are best effort; workflow counts come from PostgreSQL.</p>
    </>}
  </section>;
}
