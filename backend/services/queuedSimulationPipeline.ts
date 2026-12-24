import { assertAdmittedEvent } from "../db/simulationRequestStore";
import { persistBudgetedSimulationDecision } from "../db/simulationBudget";
import { classifySimulationEvent } from "../agents/classifierAgent";
import { decideAction } from "../agents/strategyAgent";
import { executeBatch } from "../agents/executionAgent";
import { createMlProbabilityProvider } from "./mlProbabilityClient";
import { processSimulation,readExisting,validateSimulationEvent } from "./simulationPipeline";
// The model ranks feasible candidates without an advisory budget read.
// Only the atomic database commit is allowed to authorize a simulated intervention.
export async function processQueuedSimulation(value:unknown){
  const event=validateSimulationEvent(value);
  await assertAdmittedEvent(event);
  return processSimulation(event,{
    readExisting,
    infer:async e=>{
      const classification=classifySimulationEvent(e);
      const decision=await decideAction(e,classification,createMlProbabilityProvider());
      const [audit]=await executeBatch([e],[classification],[decision]);
      if(!audit)throw new Error("No synthetic decision generated.");
      return audit;
    },
    persist:persistBudgetedSimulationDecision
  });
}
