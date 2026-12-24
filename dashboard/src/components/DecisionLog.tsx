import type { AuditLogRow } from "../types";
import {humanizeAction,humanizeRootCause,humanizeOutcome} from "../labels";
import {formatInr} from "./SummaryCards";
export function DecisionLog({logs}:{logs:AuditLogRow[]}){
 return <section className="panel decision-log"><div className="section-heading"><div><h2>Recent synthetic decisions</h2><p>Latest {Math.min(5,logs.length)} audited records</p></div></div><div className="table-container"><table><thead><tr><th>Transaction</th><th>Failure reason</th><th>Selected action</th><th>Original amount</th><th>Expected net value</th><th>Outcome</th></tr></thead><tbody>{logs.slice(0,5).map(log=><tr key={log.transactionId}><td className="mono txn-cell">{log.transactionId}</td><td>{humanizeRootCause(log.rootCause)}</td><td>{humanizeAction(log.actionTaken)}</td><td>{formatInr(log.paymentEvent.amount)}</td><td>{log.expectedNetValue==null?"—":formatInr(log.expectedNetValue)}</td><td><span className={"outcome-pill "+log.outcome}><i/>{humanizeOutcome(log.outcome)}</span></td></tr>)}{!logs.length&&<tr><td colSpan={6} className="empty-state">No synthetic decisions yet.</td></tr>}</tbody></table></div></section>;
}
