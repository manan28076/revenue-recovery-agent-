import type { ReportData } from "../types";
export const formatInr=(paise:number)=>"₹"+(paise/100).toLocaleString("en-IN",{maximumFractionDigits:2});
function Card({label,value,hint,accent=false}:{label:string;value:string;hint:string;accent?:boolean}){
  return <article className={"summary-card"+(accent?" accent-card":"")}><div className="summary-label">{label}</div><div className="summary-value">{value}</div><p>{hint}</p></article>;
}
export function SummaryCards({report}:{report:ReportData}){
  const recovered=report.outcome_breakdown.recovered||0;
  const pending=report.outcome_breakdown.pending||0;
  const used=report.intervention_budget_used??0,limit=report.intervention_budget_limit??0;
  return <>
    <div className="summary-grid">
      <Card label="Audited failures" value={report.total_events.toLocaleString("en-IN")} hint={pending.toLocaleString("en-IN")+" awaiting synthetic confirmation"}/>
      <Card label="Synthetic amount at risk" value={formatInr(report.total_amount_at_risk)} hint="Committed synthetic decisions"/>
      <Card label="Expected net value" value={formatInr(report.total_expected_net_value)} hint="Estimated at decision time" accent/>
      <Card label="Simulated recovery" value={formatInr(report.total_simulated_recovery)} hint={recovered.toLocaleString("en-IN")+" simulated recovered outcomes"}/>
    </div>
    <div className="summary-secondary">
      <article className="summary-card actual-card"><div><div className="summary-label">Actual funds recovered</div><p>Simulation only. No real funds collected.</p></div><div className="summary-value">{formatInr(report.total_verified_revenue_recovered)}</div></article>
      <article className="summary-card budget-card"><div className="budget-head"><div className="summary-label">Intervention budget reserved</div><strong>{formatInr(used)} / {formatInr(limit)}</strong></div><div className="budget-track" aria-label="Synthetic intervention budget used">{limit>0&&<div style={{width:Math.min(100,Math.max(0,used/limit*100))+"%"}}/>}</div><p>Synthetic allocation · no actual spend</p></article>
    </div>
  </>;
}
