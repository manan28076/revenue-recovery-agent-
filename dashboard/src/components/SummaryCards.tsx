import type { ReportData } from "../types";
import {Icon, type IconName} from "./Icon";
export const formatInr=(paise:number)=>"₹"+(paise/100).toLocaleString("en-IN",{maximumFractionDigits:2});
function Card({label,value,hint,icon,accent=false}:{label:string;value:string;hint:string;icon:IconName;accent?:boolean}){
  return <article className={"summary-card"+(accent?" accent-card":"")}><div className="metric-top"><div className="summary-label">{label}</div><span className="metric-icon"><Icon name={icon}/></span></div><div className="summary-value">{value}</div><p>{hint}</p></article>;
}
export function SummaryCards({report}:{report:ReportData}){
  const recovered=report.outcome_breakdown.recovered||0;
  const pending=report.outcome_breakdown.pending||0;
  const used=report.intervention_budget_used??0,limit=report.intervention_budget_limit??0;
  return <>
    <div className="summary-grid">
      <Card icon="layers" label="Audited failures" value={report.total_events.toLocaleString("en-IN")} hint={pending.toLocaleString("en-IN")+" awaiting synthetic confirmation"}/>
      <Card icon="wallet" label="Synthetic amount at risk" value={formatInr(report.total_amount_at_risk)} hint="Committed synthetic decisions"/>
      <Card icon="trend" label="Expected net value" value={formatInr(report.total_expected_net_value)} hint="Estimated at decision time" accent/>
      <Card icon="check" label="Simulated recovery" value={formatInr(report.total_simulated_recovery)} hint={recovered.toLocaleString("en-IN")+" simulated recovered outcomes"}/>
    </div>
    <div className="summary-secondary">
      <article className="summary-card actual-card"><div><div className="summary-label"><Icon name="shield" size={16}/> Actual funds recovered</div><p>Simulation only. No real funds collected.</p></div><div className="summary-value">{formatInr(report.total_verified_revenue_recovered)}</div></article>
      <article className="summary-card budget-card"><div className="budget-head"><div className="summary-label">Intervention budget reserved</div><strong>{formatInr(used)} / {formatInr(limit)}</strong></div><div className="budget-track" aria-label="Synthetic intervention budget used">{limit>0&&<div style={{width:Math.min(100,Math.max(0,used/limit*100))+"%"}}/>}</div><p>Synthetic allocation · no actual spend</p></article>
    </div>
  </>;
}
