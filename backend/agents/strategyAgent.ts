import { ClassificationResult, PaymentEvent, StrategyDecision, ProbabilityEvidence } from "../types";
import { estimateInterventionCost } from "./classifierAgent";
import { estimateRecoveryProbability } from "./probabilityEstimator";
import { MAX_RETRIES, MAX_DAILY_INTERVENTION_SPEND } from "./recoveryPolicy";
import { prisma } from "../db/prismaClient";
import { ACTION_CONTRACT, createMlProbabilityProvider, eligibleRecoveryActions, ProbabilityProvider, validateScores } from "../services/mlProbabilityClient";

// Legacy baseline is opt-in via dependency injection for offline historical comparisons only.
// Never invoked as fallback for a failed ML request.
export const legacyOfflineProbabilityProvider:ProbabilityProvider = async (event,c,actions) => ({
  source:"legacy_offline",model_version:"legacy-heuristic-v1",
  predictions:actions.map(action=>({action,probability:estimateRecoveryProbability(event,c,action)})),
});
const defer=(event:PaymentEvent,reasoning:string,evidence?:ProbabilityEvidence):StrategyDecision=>({
  transaction_id:event.transaction_id,action:"escalate_human",reasoning,probability_evidence:evidence,
});

export async function decideAction(event:PaymentEvent,c:ClassificationResult, provider:ProbabilityProvider,
  at=new Date(),strictInference=false):Promise<StrategyDecision>{
  if(event.failure_code==="fraud_suspected" || c.root_cause==="unrecoverable_fraud")
    return defer(event,"Hard rule: suspected fraud; escalating without requesting ML scores.");
  if(event.attempt_count>=MAX_RETRIES) return defer(event,"Hard rule: retry ceiling reached.");
  if(!Number.isFinite(c.diagnosis_confidence)||c.diagnosis_confidence<.5||c.diagnosis_confidence>1)
    return defer(event,"Invalid or low diagnosis confidence; escalating.");
  if((event.failure_code==="invoice_overdue"||c.root_cause==="receivable_overdue")&&(event.days_overdue??0)>30)
    return defer(event,"Invoice past automated-nudge window; escalating.");
  const actions=eligibleRecoveryActions(event,c);
  if(!actions.length || c.transaction_id!==event.transaction_id) return defer(event,"Invalid or unsupported recovery context.");
  try{
    const scores=await provider(event,c,actions,at);
    validateScores(scores,actions);
    const candidates=actions.map(action=>{
      const probability=scores.predictions.find(x=>x.action===action)!.probability;
      const amount=Math.round(event.amount*(action==="nudge_with_discount"?.85:1));
      const intervention_cost=scores.source==="ml_synthetic"?ACTION_CONTRACT[action].cost_paise:estimateInterventionCost(action);
      const expected_recovery_value=Math.round(amount*probability);
      return {action,probability,intervention_cost,expected_recovery_value,expected_net_value:expected_recovery_value-intervention_cost};
    });
    const evidence:ProbabilityEvidence={source:scores.source,model_version:scores.model_version,
      ...(scores.artifact_sha256?{artifact_sha256:scores.artifact_sha256}:{}),
      predicted_at:at.toISOString(),candidates,
      ...(scores.source==="ml_synthetic" && scores.inference_request?{inference_request:scores.inference_request}:{})};
    const best=candidates.reduce((a,b)=>b.expected_net_value>a.expected_net_value?b:a);
    if(best.expected_net_value<=0){
      return {transaction_id:event.transaction_id,action:"no_action",reasoning:"No intervention yielded a positive expected net value.",
        probability_evidence:evidence,expected_net_value:0};
    }
    return {transaction_id:event.transaction_id,action:best.action,
      reasoning:`Simulation: selected ${best.action} by maximum expected net value (₹${(best.expected_net_value/100).toFixed(2)}).`,
      recovery_probability:best.probability,expected_recovery_value:best.expected_recovery_value,
      intervention_cost:best.intervention_cost,expected_net_value:best.expected_net_value,
      probability_evidence:evidence,retry_number:best.action==="retry_payment"?event.attempt_count+1:undefined};
  }catch(err){
    if(strictInference)throw err;
    return defer(event,"ML probability unavailable or invalid; escalating safely without a guessed score.");
  }
}

export async function getBudgetStats(){
  const today=new Date();today.setHours(0,0,0,0);
  const result=await prisma.auditLogEntry.aggregate({_sum:{interventionCost:true},
    where:{createdAt:{gte:today},actionTaken:{in:Object.keys(ACTION_CONTRACT)}}});
  return {used:result._sum.interventionCost||0,limit:MAX_DAILY_INTERVENTION_SPEND};
}

export async function decideBatch(events:PaymentEvent[], classifications:ClassificationResult[],
  provider:ProbabilityProvider=createMlProbabilityProvider()):Promise<StrategyDecision[]>{
  // Intentionally sequential within one batch to account for allocated estimated costs.
  // Cross-instance atomic reservations are not implemented in this simulation checkpoint.
  let budget;
  try{budget=await getBudgetStats();}
  catch{return events.map(e=>defer(e,"Budget state unavailable; no automated action."));}
  let used=budget.used;
  const classByTxn=new Map(classifications.map(c=>[c.transaction_id,c]));
  const out:StrategyDecision[]=[];
  const counts=new Map<string,number>();
  events.forEach(e=>counts.set(e.transaction_id,(counts.get(e.transaction_id)??0)+1));
  const at=new Date();
  for(const event of events){
    const c=classByTxn.get(event.transaction_id);
    if(counts.get(event.transaction_id)!>1 || !c){
      out.push(defer(event,!c?"No classification found; escalating rather than guessing.":"Duplicate transaction in batch."));continue;
    }
    if(used>=MAX_DAILY_INTERVENTION_SPEND){out.push(defer(event,"Daily intervention spend cap reached."));continue;}
    const decision=await decideAction(event,c,provider,at);
    if(decision.intervention_cost!==undefined && used+decision.intervention_cost>MAX_DAILY_INTERVENTION_SPEND){
      out.push(defer(event,"Daily intervention spend cap reached.",decision.probability_evidence));continue;
    }
    used+=decision.intervention_cost??0;
    out.push(decision);
  }
  return out;
}
