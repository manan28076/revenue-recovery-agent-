import {Icon} from "./Icon";
import {DecisionExplanation} from "./DecisionExplanation";
import React, { useEffect, useMemo, useState } from "react";
import type { AuditLogRow } from "../types";
import { humanizeRootCause, humanizeAction, humanizeOutcome, humanizeRecoverySource } from "../labels";

import {apiFetch,API_BASE,getSecret} from "../api";

function formatInr(paise: number): string {
  return `₹${(paise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

interface OverrideAuditEntry {
  id: string;
  overrideAction: string;
  reason: string;
  previousOutcome: string;
  newOutcome: string;
  createdAt: string;
}

function DetailRow({ row, onRefresh, canMutate }: { row: AuditLogRow; onRefresh?: () => void; canMutate:boolean }) {
  const [actionStatus, setActionStatus] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [history, setHistory] = useState<OverrideAuditEntry[]>([]);
  const [historyError,setHistoryError]=useState(false);

  useEffect(() => {
    const ctrl=new AbortController();
    setHistoryError(false);
    apiFetch(`${API_BASE}/api/override-history/${row.transactionId}`, { signal:ctrl.signal })
      .then(res=>{if(!res.ok)throw Error("History unavailable");return res.json();})
      .then(data=>{if(!ctrl.signal.aborted){if(!Array.isArray(data))throw Error("History unavailable");setHistory(data);}})
      .catch(()=>{if(!ctrl.signal.aborted)setHistoryError(true);});
    return ()=>ctrl.abort();
  }, [row.transactionId, actionStatus]);

  async function handleWebhookSimulate(eventType: string, label: string) {
    if (!canMutate||loading) return;
    setLoading(true);
    try {
      const res = await apiFetch(`${API_BASE}/api/simulate-webhook-event`, {
        method: "POST",
        headers: { 
          "Content-Type": "application/json",
          "Authorization": `Bearer ${getSecret()}`
        },
        body: JSON.stringify({ transactionId: row.transactionId, eventType }),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(`HTTP ${res.status}: ${text}`);
      }
      setActionStatus(label);
      if (onRefresh) onRefresh();
    } catch (err) {
      console.error("Webhook simulation failed:", err);
      setActionStatus((err as Error).message || "Simulation failed");
    } finally {
      setLoading(false);
    }
  }

  async function handleOverride(overrideAction: string, label: string) {
    if (!canMutate||loading) return;
    if (overrideReason.trim().length < 5) {
      setActionStatus("Enter a reason (at least 5 characters) before taking an override action");
      return;
    }
    setLoading(true);
    try {
      const res = await apiFetch(`${API_BASE}/api/override`, {
        method: "POST",
        headers: { 
          "Content-Type": "application/json",
          "Authorization": `Bearer ${getSecret()}`
        },
        body: JSON.stringify({ transactionId: row.transactionId, overrideAction, reason: overrideReason.trim() }),
      });
      if (!res.ok) {
        const text = await res.text();
        throw new Error(res.status === 404 ? "Override endpoint unavailable." : `HTTP ${res.status}: ${text}`);
      }
      setActionStatus(label);
      setOverrideReason("");
      if (onRefresh) onRefresh();
    } catch (err) {
      console.error("Override failed:", err);
      setActionStatus((err as Error).message || "Action failed");
    } finally {
      setLoading(false);
    }
  }

  const reasonTooShort = overrideReason.trim().length < 5;

  return (
    <tr className="detail-row">
      <td colSpan={8}>
        <div className="detail-content">
          <div className="detail-identity"><div><span className="detail-label">Decision details</span><span className="mono">{row.transactionId}</span></div><span className={"outcome-pill "+row.outcome}><i/>{humanizeOutcome(row.outcome)}</span></div>
          <div className="detail-block">
            <span className="detail-label">Why this diagnosis</span>
            <p>{row.classifierReasoning}</p>
            <p style={{ fontSize: "0.78rem", color: "var(--paper-muted)" }}>
              Diagnosis confidence: {(row.diagnosisConfidence * 100).toFixed(0)}% · Recovery probability: {row.recoveryProbability == null ? "No selected-action probability" : row.probabilitySource === "ml_synthetic" ? `${(row.recoveryProbability * 100).toFixed(0)}% (ML · synthetic)` : `${(row.recoveryProbability * 100).toFixed(0)}% (legacy)`}
            </p>
            {row.modelVersion && <p style={{ fontSize: "0.78rem", color: "var(--paper-muted)" }}>Model: {row.modelVersion}{row.predictionAt ? ` · ${row.predictionAt}` : ""}</p>}
            {row.aiSource && (
              <p style={{ fontSize: "0.78rem", color: row.aiSource === 'gemini' ? "var(--ledger-green)" : "var(--ledger-amber)", marginTop: "4px" }}>
                Source: {row.aiSource === 'gemini' ? 'Gemini AI' : 'Deterministic Fallback'}
              </p>
            )}
          </div>
          <div className="detail-block">
            <span className="detail-label">Why this action</span>
            <p>{row.strategyReasoning}</p>
            {row.expectedRecoveryValue != null && row.interventionCost != null && row.expectedNetValue != null && (
              <div className="decision-equation"><div><small>Expected recovery value</small><strong>{formatInr(row.expectedRecoveryValue)}</strong></div><span>−</span><div><small>Intervention cost</small><strong>{formatInr(row.interventionCost)}</strong></div><span>=</span><div><small>Expected net value</small><strong>{formatInr(row.expectedNetValue)}</strong></div></div>
            )}
          </div>
          <div className="detail-block">
            <span className="detail-label">Original amount</span>
            <p>{formatInr(row.paymentEvent.amount)}</p>
            <p className="dim">Mode: {row.executionMode??"Legacy"} · External link disabled</p>
            {row.outcome==="recovered"&&<p>Simulated recovered amount: {formatInr(row.amountRecovered)}</p>}
          </div>
          {row.outcome === "pending" && (
            <div className="detail-block">
              <span className="detail-label">Predicted recovery (unconfirmed)</span>
              <p>{formatInr(row.predictedRecoveryAmount)} - synthetic estimate; never actual recovered funds</p>
            </div>
          )}
          <div className="detail-block">
            <span className="detail-label">Recovery source</span>
            <p>{humanizeRecoverySource(row.recoverySource)}</p>
          </div>

          <DecisionExplanation row={row}/>
          <div className="detail-block" style={{ width: "100%", marginTop: "12px", borderTop: "1px dashed var(--ink-border)", paddingTop: "12px" }}>
            <span className="detail-label" style={{ color: "var(--ledger-amber)" }}>Synthetic Outcome & Override Controls</span>
            <div style={{ display: "flex", gap: "8px", marginTop: "8px", flexWrap: "wrap", alignItems: "center" }}>
              <button
                style={{ ...btnStyle, background: "rgba(47, 143, 91, 0.2)", borderColor: "var(--ledger-green)" }}
                disabled={!canMutate||loading}
                onClick={() => handleWebhookSimulate("payment_link.paid", "Recorded synthetic paid outcome")}
              >
                Simulate paid outcome
              </button>
              <button
                style={{ ...btnStyle, background: "rgba(179, 73, 42, 0.2)", borderColor: "var(--ledger-red)" }}
                disabled={!canMutate||loading}
                onClick={() => handleWebhookSimulate("payment_link.expired", "Fired payment_link.expired webhook")}
              >
                Simulate expired outcome
              </button>
              <button
                style={{ ...btnStyle, background: "rgba(179, 73, 42, 0.2)", borderColor: "var(--ledger-red)" }}
                disabled={!canMutate||loading}
                onClick={() => handleWebhookSimulate("payment.failed", "Fired payment.failed webhook")}
              >
                Simulate failed outcome
              </button>
            </div>

            <div style={{ marginTop: "12px" }}>
              <span className="detail-label">
                Override reason <span style={{ color: "var(--ledger-red)" }}>(required before any override action below)</span>
              </span>
              <input
                type="text"
                aria-label="Override reason"
                disabled={!canMutate||loading}
                value={overrideReason}
                onChange={(e) => setOverrideReason(e.target.value)}
                placeholder="e.g. synthetic recovery outcome reviewed"
                style={{
                  width: "100%",
                  maxWidth: "480px",
                  marginTop: "4px",
                  background: "var(--ink-bg)",
                  border: `1px solid ${reasonTooShort ? "var(--ledger-red)" : "var(--ink-border)"}`,
                  borderRadius: "4px",
                  padding: "6px 10px",
                  color: "var(--paper)",
                  fontSize: "0.82rem",
                  fontFamily: "var(--font-body)",
                }}
              />
            </div>

            <div style={{ display: "flex", gap: "8px", marginTop: "10px", flexWrap: "wrap", alignItems: "center" }}>
              <button
                style={btnStyle}
                disabled={!canMutate||loading || reasonTooShort}
                onClick={() => handleOverride("manual_reminder", "Logged manual reminder")}
              >
                Log Reminder
              </button>
              <button
                style={btnStyle}
                disabled={!canMutate||loading || reasonTooShort}
                onClick={() => handleOverride("mark_uncollectible", "Marked uncollectible (skipped)")}
              >
                Mark Uncollectible
              </button>
              <button
                style={btnStyle}
                disabled={!canMutate||loading || reasonTooShort}
                onClick={() => handleOverride("mark_still_failed", "Marked as failed")}
              >
                Mark Failed
              </button>
              <button
                style={{ ...btnStyle, background: reasonTooShort ? "var(--ink-surface-raised)" : "rgba(47, 143, 91, 0.2)", borderColor: reasonTooShort ? "var(--ink-border)" : "var(--ledger-green)" }}
                disabled={!canMutate||loading || reasonTooShort}
                onClick={() => handleOverride("mark_recovered", "Marked as recovered (synthetic override)")}
              >
                Mark Recovered
              </button>
              {row.executionMode === "simulation" && <span style={{ fontSize: "0.8rem", color: "var(--paper-muted)" }}>Simulation only · no external payment links</span>}

              {actionStatus && (
                <span role="status" className="detail-status">
                  {actionStatus}
                </span>
              )}
            </div>
          </div>

          {historyError&&<p role="alert" className="notice error">Override history unavailable. Try reopening this decision.</p>}
          {history.length > 0 && (
            <div className="detail-block" style={{ width: "100%", marginTop: "12px", borderTop: "1px dashed var(--ink-border)", paddingTop: "12px" }}>
              <span className="detail-label" style={{ color: "var(--ledger-amber)" }}>
                Override audit trail ({history.length})
              </span>
              <div style={{ marginTop: "8px", display: "flex", flexDirection: "column", gap: "6px" }}>
                {history.map((h) => (
                  <div key={h.id} style={{ fontSize: "0.78rem", color: "var(--paper-muted)", fontFamily: "var(--font-mono)" }}>
                    <span style={{ color: "var(--paper)" }}>{h.overrideAction}</span>
                    {" - "}"{h.reason}"{" "}
                    <span>({h.previousOutcome} → {h.newOutcome}, {new Date(h.createdAt).toLocaleString("en-IN")})</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </td>
    </tr>
  );
}

const btnStyle: React.CSSProperties = {fontSize:"0.8rem"};
const PAGE_SIZE=10;
export function AuditLogTable({ rows, onRefresh,canMutate=false,initialOutcome="all",initialTransaction="",reviewMode=false }: { rows: AuditLogRow[]; onRefresh?: () => void;canMutate?:boolean;initialOutcome?:string;initialTransaction?:string;reviewMode?:boolean }) {
  const [expanded,setExpanded]=useState<string|null>(initialTransaction||null);
  const [query,setQuery]=useState(initialTransaction);
  const [exactTransaction,setExactTransaction]=useState(initialTransaction);
  const [outcome,setOutcome]=useState(initialOutcome);
  const [page,setPage]=useState(0);
  const filtered=useMemo(()=>rows.filter(r=>{
    const needle=query.trim().toLowerCase();
    return (outcome==="all"||r.outcome===outcome)&&(exactTransaction?r.transactionId===exactTransaction:!needle||[r.transactionId,r.rootCause,humanizeRootCause(r.rootCause),r.actionTaken,humanizeAction(r.actionTaken),humanizeOutcome(r.outcome)].some(v=>v.toLowerCase().includes(needle)));
  }),[rows,query,outcome,exactTransaction]);
  const pageCount=Math.max(1,Math.ceil(filtered.length/PAGE_SIZE));
  const currentPage=Math.min(page,pageCount-1);
  const visible=filtered.slice(currentPage*PAGE_SIZE,(currentPage+1)*PAGE_SIZE);
  useEffect(()=>{if(page>=pageCount)setPage(pageCount-1);},[page,pageCount]);
  const reset=()=>{setPage(0);setExpanded(null);};
  return <section className="audit-table-wrap panel">
    <div className="section-heading"><div><h2>{reviewMode?"Review queue":"Decision records"}</h2><p>{reviewMode?"Inspect escalated or failed cases before recording an override.":"Selected-action probabilities are ML estimates, not actual recovery rates."}</p></div><span className="record-count">{rows.length.toLocaleString("en-IN")} records</span></div>
    <div className="table-tools"><label>Search decisions<div className="search-field"><Icon name="search" size={16}/><input type="search" placeholder="Transaction ID, reason or action" value={query} onChange={e=>{setQuery(e.target.value);setExactTransaction("");reset();}}/></div></label><label>Outcome<select value={outcome} onChange={e=>{setOutcome(e.target.value);reset();}}><option value="all">All outcomes</option>{["pending","recovered","failed","escalated","skipped"].map(v=><option key={v} value={v}>{humanizeOutcome(v)}</option>)}</select></label>{(query||outcome!=="all")&&<button onClick={()=>{setQuery("");setExactTransaction("");setOutcome("all");reset();}}>Clear filters</button>}</div>
    <p className="table-scroll-hint">Scroll horizontally to see all decision fields.</p><div className="table-container" role="region" aria-label="Decision records table" tabIndex={0}><table className="audit-table"><thead><tr><th aria-label="Expand"></th><th>Transaction</th><th>Root cause</th><th>Selected action</th><th className="num-cell">Recovery probability</th><th className="num-cell">Expected net value</th><th className="num-cell">Recovered / predicted</th><th>Outcome</th></tr></thead>
      <tbody>{visible.map(r=>{
        const isOpen=expanded===r.transactionId;
        return <React.Fragment key={r.transactionId}><tr className={"audit-row"+(isOpen?" expanded":"")} onClick={()=>setExpanded(isOpen?null:r.transactionId)}>
          <td className="expand-arrow"><button type="button" aria-label={isOpen?"Collapse decision details":"Expand decision details"} aria-expanded={isOpen} onClick={e=>{e.stopPropagation();setExpanded(isOpen?null:r.transactionId);}}>{isOpen?"−":"+"}</button></td>
          <td className="txn-cell"><span className="mono" title={r.transactionId}>{r.transactionId}</span><small>{r.executionMode==="simulation"?"Simulation":r.executionMode??"Legacy"} · {formatInr(r.paymentEvent.amount)}</small></td>
          <td>{humanizeRootCause(r.rootCause)}</td><td>{humanizeAction(r.actionTaken)}</td>
          <td className="num-cell"><div className="probability-cell">{r.recoveryProbability==null?"—":<><span>{(r.recoveryProbability*100).toFixed(0)+"%"+(r.probabilitySource==="ml_synthetic"?"":" (legacy)")}</span><span className="probability-track" aria-hidden="true"><i style={{width:Math.max(0,Math.min(100,r.recoveryProbability*100))+"%"}}/></span></>}</div></td>
          <td className="num-cell">{r.expectedNetValue==null?"—":formatInr(r.expectedNetValue)}</td>
          <td className="num-cell">{r.outcome==="recovered"?formatInr(r.amountRecovered):r.outcome==="pending"?"~"+formatInr(r.predictedRecoveryAmount):"—"}</td>
          <td><span className={"outcome-pill "+r.outcome}><i/>{humanizeOutcome(r.outcome)}</span></td>
        </tr>{isOpen&&<DetailRow row={r} onRefresh={onRefresh} canMutate={canMutate}/>}</React.Fragment>;
      })}{visible.length===0&&<tr><td colSpan={8} className="empty-state">{rows.length?"No decisions match these filters.":reviewMode?<div className="empty-review"><span><Icon name="check" size={24}/></span><strong>Review queue is clear</strong><p>Escalated and failed cases will appear here.</p></div>:"No synthetic decisions yet."}</td></tr>}</tbody></table></div>
    <div className="table-footer"><span>{filtered.length?currentPage*PAGE_SIZE+1:0}–{Math.min((currentPage+1)*PAGE_SIZE,filtered.length)} of {filtered.length} decisions</span><div><button disabled={currentPage===0} onClick={()=>{setExpanded(null);setPage(currentPage-1);}}>Previous</button><span>Page {currentPage+1} of {pageCount}</span><button disabled={currentPage+1>=pageCount} onClick={()=>{setExpanded(null);setPage(currentPage+1);}}>Next</button></div></div>
  </section>;
}
