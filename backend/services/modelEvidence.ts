import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {MODEL_SHA256,MODEL_VERSION} from "./mlProbabilityClient";

const finite=(v:unknown):number=>{
  if(typeof v!=="number"||!Number.isFinite(v))throw new Error("Invalid evidence metric");
  return v;
};
const positiveInt=(v:unknown):number=>{
  const n=finite(v);if(!Number.isSafeInteger(n)||n<=0)throw new Error("Invalid evidence count");return n;
};
const unit=(v:unknown):number=>{const n=finite(v);if(n<0||n>1)throw new Error("Invalid probability metric");return n;};
export function summarizeModelEvidence(lock:any,holdout:any,benchmark:any,lockHash:string){
  if(lock.model_version!==MODEL_VERSION||lock.artifact_sha256!==MODEL_SHA256||
    holdout.model_artifact_sha256!==MODEL_SHA256||benchmark.artifact_sha256!==MODEL_SHA256||
    holdout.selection_lock_sha256!==lockHash||benchmark.selection_lock_sha256!==lockHash||
    holdout.selected_candidate!==lock.selected_candidate||holdout.selection_changed!==false)
    throw new Error("Evidence release mismatch");
  const test=holdout.datasets.standard_test;
  const metric=test.metrics.final;
  const scenarios=Object.entries(benchmark.scenarios as Record<string,any>).map(([scenario,result])=>{
    const capped=result.regimes.capped;
    const retry=finite(capped.policies.retry.expected_net_paise);
    const legacy=finite(capped.policies.legacy.expected_net_paise);
    const ml=finite(capped.policies.ml.expected_net_paise);
    if(retry===0||legacy===0)throw new Error("Undefined reference lift");
    const interval=capped.ml_vs.retry.paired_mc_95pct_simulation_interval_paise;
    if(!Array.isArray(interval)||interval.length!==2||finite(interval[0])>finite(interval[1]))throw new Error("Invalid simulation interval");
    return {scenario,events:positiveInt(result.events),retry_expected_net_paise:retry,
      legacy_expected_net_paise:legacy,ml_expected_net_paise:ml,
      lift_vs_retry:(ml-retry)/Math.abs(retry),lift_vs_legacy:(ml-legacy)/Math.abs(legacy),
      paired_simulation_interval_paise:[finite(interval[0]),finite(interval[1])]};
  });
  const total=positiveInt(benchmark.incoming_total);
  if(!scenarios.some(s=>s.scenario==="standard")||scenarios.reduce((sum,s)=>sum+s.events,0)!==total)
    throw new Error("Evidence scenario totals mismatch");
  if(finite(metric.log_loss)<0)throw new Error("Invalid log loss");
  return {scope:"offline_synthetic_benchmark",model_version:lock.model_version,artifact_sha256:lock.artifact_sha256,
    selected_candidate:lock.selected_candidate,heldout:{rows:positiveInt(test.rows),roc_auc:unit(metric.roc_auc),
      average_precision:unit(metric.average_precision),log_loss:finite(metric.log_loss),brier_score:unit(metric.brier_score),
      ece:unit(metric.ece_10_equal_width_bins)},total_policy_events:total,scenarios};
}
export function readModelEvidence(directory=resolve(__dirname,"../../ml-service/reports")){
  const lock=readFileSync(join(directory,"stage5_selection_lock.json"));
  const holdout=JSON.parse(readFileSync(join(directory,"stage5_holdout_metrics.json"),"utf8"));
  const benchmark=JSON.parse(readFileSync(join(directory,"stage7_policy_benchmark.json"),"utf8"));
  return summarizeModelEvidence(JSON.parse(lock.toString("utf8")),holdout,benchmark,createHash("sha256").update(lock).digest("hex"));
}
