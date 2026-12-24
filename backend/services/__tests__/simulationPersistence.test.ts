import assert from "node:assert/strict";
import { test } from "node:test";
import { persistSimulationDecision, setSimulationOutcome, applySimulationOverride, SimulationConflict } from "../../db/simulationPersistence";
import { AuditLogEntry, PaymentEvent } from "../../types";

// Copy-on-write fixture verifies application transaction boundaries and CAS semantics.
// It is intentionally not represented as PostgreSQL execution.
function fixture() {
  let events = new Map<string,any>(), audits = new Map<string,any>(), history:any[]=[];
  let failAudit=false, failHistory=false, stale=false;
  const db:any = {$transaction:async(fn:any)=>{
    const e=structuredClone(events), a=structuredClone(audits), h=structuredClone(history);
    const tx={
      paymentEvent:{create:async({data}:any)=>{
        if(e.has(data.transactionId))throw new Error("unique");
        e.set(data.transactionId,data);return data;
      }},
      auditLogEntry:{
        create:async({data}:any)=>{
          if(failAudit)throw new Error("audit insert failed");
          const row={...data,revision:0,createdAt:new Date()};
          a.set(data.transactionId,row);return row;
        },
        findUnique:async({where}:any)=>a.has(where.transactionId)?{...a.get(where.transactionId),paymentEvent:e.get(where.transactionId)}:null,
        findUniqueOrThrow:async({where}:any)=>({...a.get(where.transactionId),paymentEvent:e.get(where.transactionId)}),
        updateMany:async({where,data}:any)=>{
          const row=a.get(where.transactionId);
          if(stale || !row || row.revision!==where.revision || row.executionMode!==where.executionMode)return {count:0};
          const blocked=["recoveryProbability","probabilityEvidence","predictionAt","probabilitySource","modelVersion","actionTaken","interventionCost"];
          for(const k of blocked)assert.ok(!(k in data),k+" must remain immutable");
          a.set(where.transactionId,{...row,...data,revision:row.revision+data.revision.increment});
          return {count:1};
        }
      },
      overrideAudit:{create:async({data}:any)=>{if(failHistory)throw new Error("history insert failed");h.push(data);return data;}}
    };
    const result=await fn(tx);
    events=e;audits=a;history=h;return result;
  }};
  return {db, get events(){return events},get audits(){return audits},get history(){return history},
    failAudit(){failAudit=true},failHistory(){failHistory=true},stale(){stale=true}};
}
const event:PaymentEvent={transaction_id:"sim_test",amount:100000,currency:"INR",status:"failed",
  failure_code:"card_declined",payment_method:"card",customer_id:"synthetic",attempt_count:1,
  checkout_stage:"n/a",timestamp:"2026-01-01T12:00:00.000Z",is_subscription:false};
const audit:AuditLogEntry={transaction_id:event.transaction_id,root_cause:"card_decline",diagnosis_confidence:.85,
  recovery_probability:.3,probability_source:"ml_synthetic",model_version:"fixture",prediction_at:event.timestamp,
  execution_mode:"simulation",classifier_reasoning:"fixture",strategy_reasoning:"fixture",action_taken:"retry_payment",
  outcome:"pending",amount_recovered:0,predicted_recovery_amount:30000,expected_recovery_value:30000,
  intervention_cost:800,expected_net_value:29200,timestamp:event.timestamp};
async function seeded(){const f=fixture();await persistSimulationDecision(event,audit,f.db);return f;}
test("paired event and audit commit, exact context and no real object",async()=>{
  const f=await seeded();
  assert.equal(f.events.size,1);assert.equal(f.audits.size,1);
  assert.equal(f.events.get(event.transaction_id).isRealRazorpayObject,false);
  assert.equal(f.events.get(event.transaction_id).createdAt.toISOString(),event.timestamp);
  assert.equal(f.audits.get(event.transaction_id).recoveryProbability,.3);
});
test("audit insert failure leaves no partial event in transaction fixture",async()=>{
  const f=fixture();f.failAudit();
  await assert.rejects(persistSimulationDecision(event,audit,f.db),/audit insert failed/);
  assert.equal(f.events.size,0);assert.equal(f.audits.size,0);
});
test("mismatched transaction and non-simulation decisions rejected",async()=>{
  const f=fixture();
  await assert.rejects(persistSimulationDecision(event,{...audit,transaction_id:"other"},f.db));
  await assert.rejects(persistSimulationDecision(event,{...audit,execution_mode:undefined},f.db));
  assert.equal(f.events.size,0);
});
test("new recovery decision never creates a recovered amount or link",async()=>{
  const f=fixture();
  await assert.rejects(persistSimulationDecision(event,{...audit,amount_recovered:100},f.db));
  await assert.rejects(persistSimulationDecision(event,{...audit,recovery_link_id:"not-a-real-link"},f.db));
});
test("unique transaction error does not overwrite stored evidence",async()=>{
  const f=await seeded();
  await assert.rejects(persistSimulationDecision(event,{...audit,recovery_probability:.8},f.db),/unique/);
  assert.equal(f.audits.get(event.transaction_id).recoveryProbability,.3);
});
test("successful outcome advances revision, preserves ML evidence, duplicate no-op",async()=>{
  const f=await seeded();
  const r=await setSimulationOutcome(event.transaction_id,"recovered",f.db);
  assert.equal(r.updated.revision,1);assert.equal(r.updated.recoveryProbability,.3);
  assert.equal(r.updated.recoverySource,"demo_confirmed");assert.equal(r.updated.amountRecovered,100000);
  assert.equal(r.updated.predictedRecoveryAmount,0);
  const again=await setSimulationOutcome(event.transaction_id,"recovered",f.db);
  assert.equal(again.updated.revision,1);assert.ok(again.note);
  await assert.rejects(setSimulationOutcome(event.transaction_id,"failed",f.db), (e:any)=>e instanceof SimulationConflict && e.status===409);
});
test("stale update returns a conflict and leaves snapshot untouched",async()=>{
  const f=await seeded();f.stale();
  await assert.rejects(setSimulationOutcome(event.transaction_id,"failed",f.db), (e:any)=>e.status===409);
  assert.equal(f.audits.get(event.transaction_id).revision,0);
});
test("simulation guards reject legacy, real and absent transactions",async()=>{
  const f=await seeded();
  await assert.rejects(setSimulationOutcome("missing","failed",f.db), (e:any)=>e.status===404);
  f.audits.get(event.transaction_id).executionMode=null;
  await assert.rejects(setSimulationOutcome(event.transaction_id,"failed",f.db), (e:any)=>e.status===409);
  f.audits.get(event.transaction_id).executionMode="simulation";f.events.get(event.transaction_id).isRealRazorpayObject=true;
  await assert.rejects(setSimulationOutcome(event.transaction_id,"failed",f.db), (e:any)=>e.status===409);
});
test("discount outcome uses original selected amount and preserves probability",async()=>{
  const f=fixture();await persistSimulationDecision(event,{...audit,action_taken:"nudge_with_discount"},f.db);
  const r=await setSimulationOutcome(event.transaction_id,"recovered",f.db);
  assert.equal(r.updated.amountRecovered,85000);assert.equal(r.updated.recoveryProbability,.3);
});
test("override and append-only history committed together, manual reminder does not change outcome",async()=>{
  const f=await seeded();
  const r=await applySimulationOverride(event.transaction_id,"mark_still_failed","simulation failure",f.db);
  assert.equal(r.revision,1);assert.equal(r.outcome,"failed");assert.equal(r.amountRecovered,0);
  const out=await applySimulationOverride(event.transaction_id,"manual_reminder","simulation note",f.db);
  assert.equal(out.revision,2);assert.equal(out.outcome,"failed");assert.equal(f.history.length,2);
  assert.equal(f.history[0].previousOutcome,"pending");assert.equal(f.history[0].newOutcome,"failed");
  assert.equal(f.history[1].previousOutcome,"failed");assert.equal(f.history[1].newOutcome,"failed");
});
test("failed override history insert rolls back outcome and revision in fixture",async()=>{
  const f=await seeded();f.failHistory();
  await assert.rejects(applySimulationOverride(event.transaction_id,"mark_recovered","fixture failure",f.db),/history insert failed/);
  assert.equal(f.audits.get(event.transaction_id).revision,0);assert.equal(f.audits.get(event.transaction_id).outcome,"pending");assert.equal(f.history.length,0);
});
test("stale human override writes no history",async()=>{
  const f=await seeded();f.stale();
  await assert.rejects(applySimulationOverride(event.transaction_id,"mark_recovered","fixture conflict",f.db),(e:any)=>e.status===409);
  assert.equal(f.history.length,0);
});
