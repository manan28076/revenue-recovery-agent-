import {test} from "node:test";
import assert from "node:assert/strict";
import {reliabilityConfig,retryDelay} from "../../queue/reliabilityConfig";
import {parseWakeup,wakeupId,WAKEUP_NAME} from "../../queue/reliableSimulationQueue";
import {buildSimulationEvent} from "../simulationPipeline";
import {MlProviderError,createMlProbabilityProvider,eligibleRecoveryActions} from "../mlProbabilityClient";
import {classifySimulationEvent} from "../../agents/classifierAgent";
import {decideAction} from "../../agents/strategyAgent";
test("bounded exponential retry delay and input validation",()=>{
  assert.deepEqual([1,2,3,4,5].map(i=>retryDelay(i,1000,5000)),[1000,2000,4000,5000,5000]);
  assert.throws(()=>retryDelay(0,1000,5000));assert.throws(()=>reliabilityConfig({SIMULATION_BACKOFF_CAP_MS:"1"}));
  assert.throws(()=>reliabilityConfig({SIMULATION_WORKER_CONCURRENCY:"9"}));
  assert.equal(reliabilityConfig({}).queue.queueName,"recovery-simulation-v3");
});
test("wakeups carry only admitted identity and attempt generation, not caller-supplied payment context",()=>{
  const transactionId=buildSimulationEvent({}).transaction_id;
  const w={version:3,transactionId,attempt:1};
  assert.deepEqual(parseWakeup(w,wakeupId(transactionId,1),WAKEUP_NAME),w);
  assert.throws(()=>parseWakeup({...w,amount:500},wakeupId(transactionId,1),WAKEUP_NAME));
  assert.throws(()=>parseWakeup(w,wakeupId(transactionId,2),WAKEUP_NAME));
  assert.throws(()=>parseWakeup({...w,attempt:9},wakeupId(transactionId,9),WAKEUP_NAME));
});
test("ML HTTP status distinguishes transient from permanent errors",async()=>{
  const e=buildSimulationEvent({failureCode:"card_declined",amount:100000}),c=classifySimulationEvent(e),actions=eligibleRecoveryActions(e,c);
  for(const status of [503,429,408,422,401]){
    const provider=createMlProbabilityProvider({fetcher:async()=>new Response("{}",{status})});
    await assert.rejects(provider(e,c,actions,new Date()),(err:unknown)=>err instanceof MlProviderError&&err.retryable===(status>=500||[408,429].includes(status)));
  }
});
test("strict queued inference propagates failure; historical strategy still defers",async()=>{
  const e=buildSimulationEvent({failureCode:"card_declined",amount:100000}),c=classifySimulationEvent(e);
  const provider=async()=>{throw new MlProviderError("outage",true);};
  await assert.rejects(decideAction(e,c,provider,new Date(),true),/outage/);
  assert.equal((await decideAction(e,c,provider)).action,"escalate_human");
});
test("strict hard-rule fraud bypasses ML even when unavailable",async()=>{
  const e=buildSimulationEvent({failureCode:"fraud_suspected",amount:100000}),c=classifySimulationEvent(e);
  let called=0;
  const d=await decideAction(e,c,async()=>{called++;throw new Error("unexpected");},new Date(),true);
  assert.equal(called,0);assert.equal(d.action,"escalate_human");
});
