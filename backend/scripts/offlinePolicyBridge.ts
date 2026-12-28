/** Offline bridge: run actual deployed TS decision logic on precomputed frozen scores.
 * No labels, simulator truth, gateway, database, or HTTP inference passed here.
 */
import { readFileSync,writeFileSync } from "node:fs";
import assert from "node:assert/strict";
import { decideAction,decideBatch,legacyOfflineProbabilityProvider } from "../agents/strategyAgent";
import { prisma } from "../db/prismaClient";
import { MAX_DAILY_INTERVENTION_SPEND } from "../agents/recoveryPolicy";
import { ACTION_CONTRACT,eligibleRecoveryActions,MODEL_SHA256,MODEL_VERSION,ProbabilityProvider } from "../services/mlProbabilityClient";
import { PaymentEvent,ClassificationResult,RecoveryAction,StrategyDecision } from "../types";
type Input={event:PaymentEvent,classification:ClassificationResult,scores:{action:RecoveryAction,probability:number}[]};
const mode=(d:StrategyDecision)=>({action:d.action,cost:d.intervention_cost??0});
async function main(){
  const [input,output]=process.argv.slice(2);
  const rows:Input[]=JSON.parse(readFileSync(input,"utf8"));
  const byId=new Map(rows.map(r=>[r.event.transaction_id,r]));
  const provider:ProbabilityProvider=async(e,c,a)=>{
    const r=byId.get(e.transaction_id)!;
    assert.deepEqual(r.scores.map(x=>x.action),a,"Python and TS eligibility differ");
    return {source:"ml_synthetic",model_version:MODEL_VERSION,artifact_sha256:MODEL_SHA256,predictions:r.scores};
  };
  // All policies share identical eligibility, order, cost and per-day budget.
  // Retry baseline does not use any learned probability or outcome.
  const groups=new Map<string,Input[]>();
  for(const r of rows){
    const key=r.event.timestamp.slice(0,10);
    groups.set(key,[...(groups.get(key)??[]),r]);
  }
  // Start each virtual day at zero spend (mocked database; no connection).
  (prisma.auditLogEntry as any).aggregate=async()=>({_sum:{interventionCost:0}});
  const result:Record<string,any>[]=[];
  for(const daily of groups.values()){
    const events=daily.map(r=>r.event), classes=daily.map(r=>r.classification);
    const cappedML=await decideBatch(events,classes,provider);
    const cappedLegacy=await decideBatch(events,classes,legacyOfflineProbabilityProvider);
    let retrySpent=0;
    for(let i=0;i<daily.length;i++){
      const {event,classification,scores}=daily[i];
      const eligibility=eligibleRecoveryActions(event,classification);
      assert.deepEqual(scores.map(x=>x.action),eligibility);
      const at=new Date(event.timestamp);
      const uncappedML=await decideAction(event,classification,provider,at);
      const uncappedLegacy=await decideAction(event,classification,legacyOfflineProbabilityProvider,at);
      const retryCost=ACTION_CONTRACT.retry_payment.cost_paise;
      const retry=eligibility.length?{action:"retry_payment",cost:retryCost}:{action:"escalate_human",cost:0};
      const retryCapped=retry.action==="retry_payment" && retrySpent+retry.cost<=MAX_DAILY_INTERVENTION_SPEND?retry:{action:"escalate_human",cost:0};
      retrySpent+=retryCapped.cost;
      result.push({id:event.transaction_id,capped:{ml:mode(cappedML[i]),legacy:mode(cappedLegacy[i]),retry:retryCapped},
        uncapped:{ml:mode(uncappedML),legacy:mode(uncappedLegacy),retry}});
    }
  }
  assert.equal(result.length,rows.length);
  writeFileSync(output,JSON.stringify(result));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
