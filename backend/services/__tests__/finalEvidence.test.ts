import {test} from "node:test";
import assert from "node:assert/strict";
import {readModelEvidence,summarizeModelEvidence} from "../modelEvidence";
import {simulationRecoveryTotals} from "../simulationReport";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {resolve} from "node:path";

test("frozen evidence derives expected lift from stored policy values and matches locked identity",()=>{
  const evidence=readModelEvidence();
  assert.equal(evidence.heldout.rows,7440);
  assert.equal(evidence.total_policy_events,50000);
  const s=evidence.scenarios.find(s=>s.scenario==="standard")!;
  assert.equal(s.events,10000);
  assert.equal(s.lift_vs_retry,(s.ml_expected_net_paise-s.retry_expected_net_paise)/s.retry_expected_net_paise);
  assert.ok(Math.abs(s.lift_vs_retry-.3422355875)<1e-9);
  assert.ok(evidence.scenarios.some(s=>s.paired_simulation_interval_paise[0]<0));
});
test("reject evidence with wrong release hash or missing metric rather than substitute a zero",()=>{
  const dir=resolve(__dirname,"../../../ml-service/reports");
  const raw=readFileSync(resolve(dir,"stage5_selection_lock.json"));
  const lock=JSON.parse(raw.toString()),holdout=JSON.parse(readFileSync(resolve(dir,"stage5_holdout_metrics.json"),"utf8")),benchmark=JSON.parse(readFileSync(resolve(dir,"stage7_policy_benchmark.json"),"utf8"));
  const hash=createHash("sha256").update(raw).digest("hex");
  assert.throws(()=>summarizeModelEvidence(lock,holdout,{...benchmark,artifact_sha256:"bad"},hash));
  holdout.datasets.standard_test.metrics.final.roc_auc=null;
  assert.throws(()=>summarizeModelEvidence(lock,holdout,benchmark,hash));
});
test("all simulated recovered states, including overrides and legacy-tagged rows, yield zero actual funds",()=>{
  const base={outcome:"recovered",amountRecovered:10000,recoverySource:"human_override",actionTaken:"retry_payment",executionMode:"simulation",paymentEvent:{amount:10000,isRealRazorpayObject:false}};
  const result=simulationRecoveryTotals([base,{...base,recoverySource:"demo_confirmed"},{...base,recoverySource:"webhook_confirmed"},
    {...base,outcome:"pending",amountRecovered:0},{...base,paymentEvent:{amount:10000,isRealRazorpayObject:true},executionMode:"legacy"}]);
  assert.equal(result.total_simulated_recovery,30000);
  assert.equal(result.simulated_recovered_count,3);
  assert.equal(result.simulated_recovery_rate,.75);
  assert.equal(result.total_verified_revenue_recovered,0);
  assert.equal(result.confirmed_payment_count,0);
  assert.equal(result.real_object_count,0);
  assert.equal(simulationRecoveryTotals([]).simulated_recovery_rate,0);
});
