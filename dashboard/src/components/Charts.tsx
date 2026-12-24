import {humanizeOutcome,humanizeRootCause,humanizeAction} from "../labels";
const COLORS:Record<string,string>={recovered:"#158574",pending:"#d1a04d",escalated:"#7b82af",failed:"#cc7569",skipped:"#9ba8b4"};
function entries(data:Record<string,number>){return Object.entries(data).filter(([,n])=>Number.isFinite(n)&&n>0).sort((a,b)=>b[1]-a[1]);}
function percent(n:number,total:number){return total?(n/total*100).toFixed(0)+"%":"0%";}
export function OutcomeChart({data}:{data:Record<string,number>}){
  const rows=entries(data),total=rows.reduce((a,[,n])=>a+n,0);
  let start=0;
  const arcs=rows.map(([key,n])=>{const a=start;start+=n/total*100;return (COLORS[key]||"#64748b")+" "+a+"% "+start+"%";});
  return <section className="chart-block"><h2>Recovery outcomes</h2><p>Share of audited failures</p>
    <div className="donut-row"><div className="donut" style={{background:total?"conic-gradient("+arcs.join(",")+")":"#e8edf0"}} aria-hidden="true"><div><strong>{total.toLocaleString("en-IN")}</strong><small>Decisions</small></div></div>
    <div className="chart-legend">{rows.length?rows.map(([key,n])=><div className="legend-item" key={key}><i style={{background:COLORS[key]||"#64748b"}}/><span>{humanizeOutcome(key)}</span><strong>{n}</strong></div>):<p className="dim">No outcomes yet.</p>}</div></div>
  </section>;
}
function Bars({data,title,subtitle,humanize,color}:{data:Record<string,number>;title:string;subtitle:string;humanize:(s:string)=>string;color:string}){
 const rows=entries(data),total=rows.reduce((a,[,n])=>a+n,0);
 return <section className="chart-block"><h2>{title}</h2><p>{subtitle}</p><div className="bar-list">{rows.length?rows.map(([key,n])=><div className="bar-row" key={key}><div><span>{humanize(key)}</span><strong>{n} <small>{percent(n,total)}</small></strong></div><div className="bar-track"><span style={{width:(n/total*100)+"%",background:color}}/></div></div>):<p className="dim">No decisions recorded yet.</p>}</div></section>;
}
export const RootCauseChart=({data}:{data:Record<string,number>})=><Bars data={data} title="Failure reasons" subtitle="Distribution by diagnosis" humanize={humanizeRootCause} color="#647d97"/>;
export const ActionChart=({data}:{data:Record<string,number>})=><Bars data={data} title="Recovery actions" subtitle="Selected by the policy" humanize={humanizeAction} color="#198b7e"/>;
