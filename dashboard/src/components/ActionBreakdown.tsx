import type { ReportData } from "../types";
import {humanizeAction} from "../labels";
import {formatInr} from "./SummaryCards";
export function ActionBreakdown({report}:{report:ReportData}){
 const entries=Object.entries(report.action_recovered_breakdown||{}).sort((a,b)=>b[1]-a[1]);
 const total=entries.reduce((s,[,value])=>s+value,0);
 return <section className="panel action-breakdown"><div className="section-heading"><div><h2>Simulated recovery by action</h2><p>Recorded synthetic outcomes, not estimates or real funds.</p></div></div><div className="recovery-breakdown">{entries.length?entries.map(([action,amount])=><div key={action} className="bar-row"><div><span>{humanizeAction(action)}</span><strong>{formatInr(amount)}</strong></div><div className="bar-track"><span style={{width:total>0?amount/total*100+"%":"0%"}}/></div></div>):<p className="dim">No simulated recovered outcomes yet.</p>}</div></section>;
}
