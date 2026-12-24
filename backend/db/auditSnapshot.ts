import { AuditLogEntry as DbAuditRow, Prisma } from "./generated/client";
import { AuditLogEntry, ProbabilityEvidence } from "../types";

// Only creation/import of a new entry may write decision-time model fields.
// Subsequent outcome transitions intentionally omit those columns.
export function auditCreateFields(a:AuditLogEntry):Prisma.AuditLogEntryUncheckedCreateInput {
  return {
    transactionId:a.transaction_id,rootCause:a.root_cause,diagnosisConfidence:a.diagnosis_confidence,
    recoveryProbability:a.recovery_probability??null,probabilitySource:a.probability_source??null,
    modelVersion:a.model_version??null,predictionAt:a.prediction_at?new Date(a.prediction_at):null,
    probabilityEvidence:a.probability_evidence?JSON.parse(JSON.stringify(a.probability_evidence)):undefined,
    executionMode:a.execution_mode??null,classifierReasoning:a.classifier_reasoning,
    actionTaken:a.action_taken,strategyReasoning:a.strategy_reasoning,outcome:a.outcome,
    amountRecovered:a.amount_recovered,predictedRecoveryAmount:a.predicted_recovery_amount??0,
    recoverySource:a.recovery_source??null,expectedRecoveryValue:a.expected_recovery_value??null,
    interventionCost:a.intervention_cost??null,expectedNetValue:a.expected_net_value??null,
    recoveryLinkId:a.recovery_link_id??null,recoveryLinkUrl:a.recovery_link_url??null,aiSource:a.ai_source??null,
  };
}
export function fromStoredAudit(a:DbAuditRow):AuditLogEntry {
  return {
    transaction_id:a.transactionId,root_cause:a.rootCause as AuditLogEntry["root_cause"],
    diagnosis_confidence:a.diagnosisConfidence,recovery_probability:a.recoveryProbability,
    probability_source:(a.probabilitySource??"legacy_unknown") as AuditLogEntry["probability_source"],
    model_version:a.modelVersion??undefined,prediction_at:a.predictionAt?.toISOString(),
    probability_evidence:(a.probabilityEvidence??undefined) as unknown as ProbabilityEvidence|undefined,
    execution_mode:a.executionMode==="simulation"?"simulation":undefined,
    classifier_reasoning:a.classifierReasoning,action_taken:a.actionTaken as AuditLogEntry["action_taken"],
    strategy_reasoning:a.strategyReasoning,outcome:a.outcome as AuditLogEntry["outcome"],
    amount_recovered:a.amountRecovered,predicted_recovery_amount:a.predictedRecoveryAmount,
    recovery_source:(a.recoverySource??undefined) as AuditLogEntry["recovery_source"],
    expected_recovery_value:a.expectedRecoveryValue??undefined,intervention_cost:a.interventionCost??undefined,
    expected_net_value:a.expectedNetValue??undefined,timestamp:a.createdAt.toISOString(),
    recovery_link_id:a.recoveryLinkId??undefined,recovery_link_url:a.recoveryLinkUrl??undefined,
    ai_source:(a.aiSource??undefined) as AuditLogEntry["ai_source"],
  };
}
