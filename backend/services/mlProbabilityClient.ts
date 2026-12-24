import { ClassificationResult, PaymentEvent, RecoveryAction } from "../types";

export const MODEL_VERSION = "recovery-probability-v1.0.0";
export const MODEL_SHA256 = "67e5d59165f1e1c6658dc1f4a5e833ddd8f6426cf1880fdafbe2149b9cee529e";
export const ACTION_CONTRACT = {
  retry_payment: {discount_percent:0, expiry_hours:1, cost_paise:800},
  send_nudge: {discount_percent:0, expiry_hours:168, cost_paise:1500},
  nudge_with_discount: {discount_percent:15, expiry_hours:168, cost_paise:1500},
  reschedule_mandate: {discount_percent:0, expiry_hours:72, cost_paise:1000},
} as const;

export class MlProviderError extends Error {
  constructor(message:string,public readonly retryable:boolean){super(message);}
}

export interface ScoreResult {
  source: "ml_synthetic" | "legacy_offline";
  model_version: string;
  artifact_sha256?: string;
  inference_request?: ReturnType<typeof buildPredictionRequest>;
  predictions: {action: RecoveryAction; probability: number}[];
}
export type ProbabilityProvider = (event: PaymentEvent, classification: ClassificationResult,
  actions: RecoveryAction[], at: Date) => Promise<ScoreResult>;

export function eligibleRecoveryActions(event: PaymentEvent, c: ClassificationResult): RecoveryAction[] {
  if (event.failure_code === "fraud_suspected" || c.root_cause === "unrecoverable_fraud" ||
      !Number.isInteger(event.attempt_count) || event.attempt_count < 0 || event.attempt_count >= 3 ||
      !Number.isFinite(c.diagnosis_confidence) || c.diagnosis_confidence < .5 || c.diagnosis_confidence > 1 ||
      ((event.failure_code === "invoice_overdue" || c.root_cause === "receivable_overdue") &&
       event.days_overdue != null && event.days_overdue > 30)) return [];
  const actions: RecoveryAction[] = ["retry_payment","send_nudge","nudge_with_discount"];
  if (event.is_subscription === true && (event.failure_code === "mandate_failed" || c.root_cause === "mandate_failure"))
    actions.push("reschedule_mandate");
  return actions;
}

function within(n:unknown,lo:number,hi:number,integer=false):n is number {
  return typeof n==="number" && Number.isFinite(n) && n>=lo && n<=hi && (!integer || Number.isSafeInteger(n));
}

export function buildPredictionRequest(event:PaymentEvent,c:ClassificationResult,actions:RecoveryAction[],at:Date) {
  if (event.currency!=="INR" || c.transaction_id!==event.transaction_id ||
      !within(event.amount,1000,20_000_000,true) || !Number.isFinite(at.getTime()) ||
      typeof event.is_subscription!=="boolean") throw new Error("Unsupported inference context");
  const optional = (n: unknown,lo:number,hi:number,integer=false) => {
    if(n==null) return null;
    if(!within(n,lo,hi,integer)) throw new Error("Invalid optional feature");
    return n;
  };
  if (!eligibleRecoveryActions(event,c).length ||
      JSON.stringify(actions)!==JSON.stringify(eligibleRecoveryActions(event,c))) throw new Error("Ineligible actions");
  return {
    mode:"simulation",currency:"INR",discount_percent:15,actions,
    context:{
      amount_paise:event.amount,attempt_count:event.attempt_count,
      days_overdue:optional(event.days_overdue,1,30,true),
      diagnosis_confidence:c.diagnosis_confidence,
      frustration_score:optional(c.frustration_score,0,1),
      previous_recovery_attempts:optional(event.previous_recovery_attempts,0,Number.MAX_SAFE_INTEGER,true),
      hour_of_day_utc:at.getUTCHours(),day_of_week_utc:["Sunday","Monday","Tuesday","Wednesday","Thursday","Friday","Saturday"][at.getUTCDay()],
      status:event.status,failure_code:event.failure_code,root_cause:c.root_cause,
      payment_method:event.payment_method,checkout_stage:event.checkout_stage,
      is_subscription:event.is_subscription,customer_payment_history:event.customer_payment_history??null
    }
  };
}

export function validateScores(value:ScoreResult,actions:RecoveryAction[]):void {
  if (!value || !["ml_synthetic","legacy_offline"].includes(value.source) ||
      typeof value.model_version!=="string" || !value.model_version ||
      !Array.isArray(value.predictions) || value.predictions.length!==actions.length ||
      new Set(value.predictions.map(x=>x?.action)).size!==actions.length ||
      value.predictions.some(x=>!x || !actions.includes(x.action) || !within(x.probability,0,1))) {
    throw new Error("Invalid probability response");
  }
  if(value.source==="ml_synthetic" &&
     (value.model_version!==MODEL_VERSION || value.artifact_sha256!==MODEL_SHA256)) throw new Error("Unexpected model release");
}

export function createMlProbabilityProvider(opts:{baseUrl?:string;timeoutMs?:number;fetcher?:typeof fetch}={}):ProbabilityProvider {
  const baseUrl=opts.baseUrl??process.env.ML_SERVICE_URL??"http://127.0.0.1:8001";
  const timeoutMs=opts.timeoutMs??Number(process.env.ML_TIMEOUT_MS??"2500");
  const fetcher=opts.fetcher??fetch;
  return async (event,c,actions,at)=>{
    const request=buildPredictionRequest(event,c,actions,at);
    const url=new URL(baseUrl);
    if (!["http:","https:"].includes(url.protocol) || url.username || url.password ||
        !Number.isInteger(timeoutMs) || timeoutMs<1 || timeoutMs>30000) throw new MlProviderError("Invalid inference configuration",false);
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout>;
    const deadline=new Promise<never>((_,reject)=>{
      timer=setTimeout(()=>{reject(new MlProviderError("ML inference deadline exceeded",true));controller.abort();},timeoutMs);
    });
    const exchange=async():Promise<ScoreResult>=>{
      const response=await fetcher(new URL("/v1/predict",url),{
        method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify(request),
        signal:controller.signal,redirect:"error",
      });
      if(!response.ok) throw new MlProviderError("ML service rejected inference",response.status===408||response.status===429||response.status>=500);
      let data:any;
      try{data=await response.json();}catch{throw new MlProviderError("Invalid inference JSON",false);}
      if(data.mode!=="simulation" || data.data_source!=="synthetic" || data.family!=="xgboost" || data.calibration_method!=="platt" ||
        !Array.isArray(data.results) || data.results.length!==1) throw new MlProviderError("Invalid inference metadata",false);
      for(const a of Object.keys(ACTION_CONTRACT) as RecoveryAction[]){
        const remote=data.action_contract?.[a], local=ACTION_CONTRACT[a];
        if(!remote || remote.discount_percent!==local.discount_percent ||
          remote.expiry_hours!==local.expiry_hours || remote.cost_paise!==local.cost_paise) throw new MlProviderError("Action contract mismatch",false);
      }
      const result:ScoreResult={source:"ml_synthetic",model_version:data.model_version,artifact_sha256:data.artifact_sha256,
        predictions:data.results[0]?.predictions,inference_request:request};
      try{validateScores(result,actions);}catch(err){throw new MlProviderError(err instanceof Error?err.message:"Invalid probability response",false);}
      return result;
    };
    try{return await Promise.race([exchange(),deadline]);}
    catch(err){if(err instanceof MlProviderError)throw err;throw new MlProviderError("ML transport unavailable",true);}
    finally{clearTimeout(timer!);controller.abort();}
  };
}
