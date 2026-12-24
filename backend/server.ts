import "dotenv/config";
import {requestTelemetry,stopTelemetry} from "./observability/telemetry";
import {operationsSnapshot} from "./observability/operations";
import express from "express";
import {resolve} from "node:path";
import {explainStoredDecision,ExplanationUnavailable} from "./services/modelExplanation";
import {readModelEvidence} from "./services/modelEvidence";
import {simulationRecoveryTotals} from "./services/simulationReport";
import {apiGuard,exactObject,localCors,securityHeaders,validateLocalRuntime} from "./security/localSecurity";
import { prisma } from "./db/prismaClient";
import { evaluateOutcomeTransition, setSimulationOutcome, applySimulationOverride, SimulationConflict, SimulationOverride } from "./db/simulationPersistence";
import { buildSimulationEvent, InvalidSimulationContext, processSimulation, isSimulationJobId } from "./services/simulationPipeline";
import { createReliableJobsRouter } from "./queue/reliableJobsRouter";
import { createSimulationJobsRouter } from "./queue/simulationJobsRouter";
import { getAtomicBudgetStats } from "./db/simulationBudget";
import { closeSimulationQueue } from "./queue/simulationQueue";



const RECOGNIZED_WEBHOOK_EVENTS = new Set([
  "payment_link.paid",
  "payment_link.expired",
  "payment_link.cancelled",
  "payment.failed",
]);

export { evaluateOutcomeTransition } from "./db/simulationPersistence";


export const app = express();
app.disable("x-powered-by");
app.set("trust proxy",false);
app.use(securityHeaders());
app.use(localCors());
app.get("/healthz",(_req,res)=>res.status(app.locals.combinedReady===true?200:503).json({status:app.locals.combinedReady===true?"ready":"starting"}));
app.use("/api",apiGuard());
app.use(requestTelemetry);
app.use("/api",express.json({limit:"16kb",strict:true}));
app.get("/api/session",(_req,res)=>res.json({role:res.locals.role,mode:"synthetic_simulation"}));
app.get("/api/operations",async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  const minutes=req.query.minutes===undefined?15:Number(req.query.minutes);
  if(![15,60].includes(minutes)||Array.isArray(req.query.minutes))return res.status(400).json({error:"Window must be 15 or 60 minutes."});
  try{return res.json(await operationsSnapshot(minutes));}
  catch{return res.status(503).json({error:"Operations snapshot unavailable."});}
});

// Real webhook delivery and external Q&A are deliberately unavailable in the local simulator.
app.all("/webhooks/razorpay",(_req,res)=>res.status(410).json({error:"External webhooks disabled in synthetic simulation."}));
app.post("/api/ask",(_req,res)=>res.status(410).json({error:"External Q&A disabled in synthetic simulation."}));
app.get("/api/cache-stats",(_req,res)=>res.status(410).json({error:"External Q&A disabled in synthetic simulation."}));

// Interactive Demo Endpoint: Simulate Payment Failure & Run Pipeline
// Queue endpoints require the same admin authentication as other simulation mutations.
app.use("/api/simulation-jobs", (_req,res,next)=>{
  if(process.env.SIMULATION_QUEUE_ENABLED!=="true")return res.status(503).json({error:"Simulation queue is disabled."});
  next();
},process.env.SIMULATION_LEGACY_QUEUE_FIXTURE_MODE==="true"&&process.env.PHASE2_DISPOSABLE_REDIS==="yes"?createSimulationJobsRouter():createReliableJobsRouter());
// Legacy synchronous endpoint remains for Phase 1/Stage 1 fixtures only.
// When queue mode is enabled it cannot bypass background processing.
app.post("/api/simulate-failure", async (req, res) => {
  if(process.env.SIMULATION_QUEUE_ENABLED==="true" || process.env.SIMULATION_LEGACY_FIXTURE_MODE!=="true")
    return res.status(409).json({error:"Use POST /api/simulation-jobs; synchronous route is only for historical fixtures."});
  try{
    const event=buildSimulationEvent(req.body??{});
    const result=await processSimulation(event);
    return res.json({success:true,...result});
  }catch(err){
    if(err instanceof InvalidSimulationContext)return res.status(422).json({error:err.message});
    console.error("Failure simulation failed:",err instanceof Error?err.name:"unknown");
    return res.status(500).json({error:"Simulation persistence failed"});
  }
});
app.post(["/api/simulate-webhook-event","/api/simulate-webhook-pay"], async (req, res) => {
  try {
    if(!exactObject(req.body,["transactionId","eventType"],["transactionId"])||!isSimulationJobId(req.body.transactionId))
      return res.status(400).json({error:"Invalid synthetic outcome input."});
    const { transactionId } = req.body;
    const eventType = req.path.endsWith("webhook-pay") ? "payment_link.paid" : req.body.eventType;
    if(req.path.endsWith("webhook-pay")&&req.body.eventType!==undefined&&req.body.eventType!=="payment_link.paid")return res.status(400).json({error:"Event type conflicts with synthetic paid endpoint."});
    if (typeof eventType!=="string"||!RECOGNIZED_WEBHOOK_EVENTS.has(eventType)) {
      return res.status(400).json({
        error: "Invalid synthetic event type.",
      });
    }

    const incoming = eventType === "payment_link.paid" ? "recovered" : "failed";
    const result = await setSimulationOutcome(transactionId, incoming);
    res.json({ success: true, eventType, ...result });
  } catch (err) {
    if (err instanceof SimulationConflict) return res.status(err.status).json({error:err.message});
    console.error("Synthetic outcome update failed");
    res.status(500).json({ error: "Simulation outcome update failed" });
  }
});

// Endpoint to generate a live Razorpay test link to manually trigger a real payment.failed webhook
app.post("/api/generate-test-link", (_req, res) => {
  res.status(409).json({error:"Phase 1 simulation only: external payment-link creation is disabled."});
});

// Human-in-the-loop Override Action Endpoint
app.post("/api/override", async (req, res) => {
  try {
    if(!exactObject(req.body,["transactionId","overrideAction","reason"])||!isSimulationJobId(req.body.transactionId)||
       typeof req.body.overrideAction!=="string"||typeof req.body.reason!=="string"||req.body.reason.length>500)
      return res.status(400).json({error:"Invalid synthetic override input."});
    const { transactionId, overrideAction, reason } = req.body;
    if (!transactionId || !overrideAction) {
      return res.status(400).json({ error: "transactionId and overrideAction required" });
    }
    if (typeof reason !== "string" || reason.trim().length < 5) {
      return res.status(400).json({ error: "reason is required (minimum 5 characters) - explain why this override is being made" });
    }
    if(!["discount_link","mark_uncollectible","mark_still_failed","mark_recovered","manual_reminder"].includes(overrideAction))
      return res.status(400).json({error:"Unsupported override action"});
    const trimmedReason = reason.trim();

    if (overrideAction === "discount_link")
      return res.status(409).json({error:"External links are disabled in simulation."});
    const updated=await applySimulationOverride(transactionId,overrideAction as SimulationOverride,trimmedReason);
    res.json({success:true,updated});
  } catch (err) {
    if (err instanceof SimulationConflict) return res.status(err.status).json({error:err.message});
    console.error("Synthetic override failed");
    res.status(500).json({error:"Simulation override failed"});
  }
});

app.get("/api/override-history/:transactionId", async (req, res) => {
  if(!isSimulationJobId(req.params.transactionId))return res.status(400).json({error:"Invalid synthetic transaction ID."});
  try {
    const history = await prisma.overrideAudit.findMany({
      where: { transactionId: req.params.transactionId },
      orderBy: { createdAt: "desc" },
    });
    res.json(history);
  } catch (err) {
    console.error("Override history lookup failed");
    res.status(500).json({ error: "Override history unavailable." });
  }
});

app.get("/api/audit-log", async (_req, res) => {
  const entries = await prisma.auditLogEntry.findMany({
    where:{executionMode:"simulation",paymentEvent:{isRealRazorpayObject:false}},
    include: { paymentEvent: true },
    orderBy: { createdAt: "desc" },
  });
  res.json(entries.map(entry=>{
    const evidence=entry.probabilityEvidence;
    if(evidence&&typeof evidence==="object"&&!Array.isArray(evidence)){
      const {inference_request,...summary}=evidence;
      return {...entry,probabilityEvidence:summary,explanationAvailable:!!inference_request};
    }
    return {...entry,explanationAvailable:false};
  }));
});

// Read-only, on-demand explanation of the exact persisted synthetic model input.
app.get("/api/model-explanation/:transactionId",async(req,res)=>{
  res.setHeader("Cache-Control","no-store");
  if(!isSimulationJobId(req.params.transactionId))return res.status(400).json({error:"Invalid synthetic transaction ID."});
  try{
    const row=await prisma.auditLogEntry.findFirst({where:{transactionId:req.params.transactionId,
      executionMode:"simulation",paymentEvent:{isRealRazorpayObject:false}},select:{probabilityEvidence:true}});
    if(!row)return res.status(404).json({error:"Synthetic decision unavailable."});
    return res.json(await explainStoredDecision(row.probabilityEvidence));
  }catch(err){
    if(err instanceof ExplanationUnavailable)return res.status(err.status).json({error:err.message});
    return res.status(503).json({error:"Model explanation unavailable."});
  }
});

const ACTIVE_RECOVERY_ACTIONS = new Set(["retry_payment", "send_nudge", "nudge_with_discount", "reschedule_mandate"]);

app.get("/api/report", async (_req, res) => {
  const entries = await prisma.auditLogEntry.findMany({where:{executionMode:"simulation",paymentEvent:{isRealRazorpayObject:false}}, include: { paymentEvent: true } });

  const total_amount_at_risk = entries.reduce((sum, e) => sum + e.paymentEvent.amount, 0);

  const outcome_breakdown: Record<string, number> = {};
  const root_cause_breakdown: Record<string, number> = {};
  const action_breakdown: Record<string, number> = {};
  const recovery_source_breakdown: Record<string, number> = {};

  const action_recovered_breakdown: Record<string, number> = {};

  let total_amount_actions_initiated = 0;
  let total_amount_pending_confirmation = 0;
  let total_amount_predicted_recovered = 0;
  let total_expected_recovery_potential = 0;

  let total_expected_net_value = 0;

  for (const e of entries) {
    outcome_breakdown[e.outcome] = (outcome_breakdown[e.outcome] || 0) + 1;
    root_cause_breakdown[e.rootCause] = (root_cause_breakdown[e.rootCause] || 0) + 1;
    action_breakdown[e.actionTaken] = (action_breakdown[e.actionTaken] || 0) + 1;

    if (ACTIVE_RECOVERY_ACTIONS.has(e.actionTaken)) {
      total_amount_actions_initiated += e.paymentEvent.amount;
    }

    if (e.expectedNetValue != null) {
      total_expected_net_value += e.expectedNetValue;
    }
    if (e.expectedNetValue != null && e.expectedNetValue > 0) {
      total_expected_recovery_potential += e.expectedNetValue;
    }

    if (e.outcome === "pending") {
      total_amount_pending_confirmation += e.paymentEvent.amount;
      total_amount_predicted_recovered += e.predictedRecoveryAmount;
    } else if (e.outcome === "recovered") {
      const source = e.recoverySource ?? "webhook_confirmed";
      recovery_source_breakdown[source] = (recovery_source_breakdown[source] || 0) + 1;
      
      // Breakdown by action
      action_recovered_breakdown[e.actionTaken] = (action_recovered_breakdown[e.actionTaken] || 0) + e.amountRecovered;
      

    }
  }

  const { getBudgetStats } = await import("./agents/strategyAgent");
  const budgetStats = process.env.SIMULATION_QUEUE_ENABLED==="true"?await getAtomicBudgetStats():await getBudgetStats();

  res.json({
    total_events: entries.length,
    total_amount_at_risk,
    total_amount_actions_initiated,
    total_amount_pending_confirmation,
    ...simulationRecoveryTotals(entries),
    total_expected_recovery_potential,
    total_amount_predicted_recovered,
    total_expected_net_value,
    intervention_budget_used: budgetStats.used,
    intervention_budget_limit: budgetStats.limit,
    recovery_source_breakdown,
    outcome_breakdown,
    root_cause_breakdown,
    action_breakdown,
    action_recovered_breakdown,
  });
});

app.get("/api/model-evidence",(_req,res)=>{
  try{return res.json(readModelEvidence());}
  catch{return res.status(503).json({error:"Frozen synthetic model evidence unavailable or inconsistent."});}
});
// Historical comparison endpoints are retained only for previous-stage fixtures.
app.get("/api/eval-metrics", async (_req, res) => {
  try {
    const { readFileSync } = await import("fs");
    const { join } = await import("path");
    const path = join(__dirname, "..", "data", "eval_metrics.json");
    const raw = readFileSync(path, "utf-8");
    res.json(JSON.parse(raw));
  } catch (err) {
    res.status(404).json({ error: "No eval metrics yet - run `npm run evaluate` first." });
  }
});

app.get("/api/baseline-report", async (_req, res) => {
  try {
    const { readFileSync } = await import("fs");
    const { join } = await import("path");
    const path = join(__dirname, "..", "data", "baseline_report.json");
    const raw = readFileSync(path, "utf-8");
    res.json(JSON.parse(raw));
  } catch (err) {
    res.status(404).json({ error: "No baseline report yet - run `npm run eval:baseline` first." });
  }
});

app.use("/api",(_req,res)=>res.status(404).json({error:"Simulation endpoint not found."}));
if(process.env.SIMULATION_SERVE_DASHBOARD==="true"){
  app.use(express.static(resolve(__dirname,"../dashboard/dist"),{index:"index.html",dotfiles:"deny",redirect:false,cacheControl:false}));
}
app.use((_req,res)=>res.status(404).json({error:"Not found."}));
app.use((err: any,_req:express.Request,res:express.Response,_next:express.NextFunction)=>{
  if(res.headersSent)return _next(err);
  if(err?.type==="entity.too.large")return res.status(413).json({error:"Request body too large."});
  if(err?.type==="entity.parse.failed")return res.status(400).json({error:"Invalid JSON."});
  if(err?.status===415)return res.status(415).json({error:"Unsupported request encoding."});
  if(err?.status===400)return res.status(400).json({error:"Invalid request."});
  if(err?.status===403)return res.status(403).json({error:"Forbidden."});
  console.error("Simulation request failed");
  return res.status(500).json({error:"Simulation request failed."});
});
const PORT = Number(process.env.PORT ?? 4000);
if (require.main === module) {
  validateLocalRuntime();
  if(!Number.isInteger(PORT)||PORT<1||PORT>65535)throw new Error("Invalid local API port.");
  const server=app.listen(PORT, "127.0.0.1", () => console.log(`Simulation API running on http://127.0.0.1:${PORT}`));
  server.requestTimeout=15000;server.headersTimeout=10000;server.keepAliveTimeout=5000;server.maxHeadersCount=64;
  let closing=false;
  const shutdown=()=>{
    if(closing)return;closing=true;
    server.close(async()=>{
      try{await closeSimulationQueue();await stopTelemetry();await prisma.$disconnect();}
      catch{process.exitCode=1;}
    });
  };
  process.once("SIGINT",shutdown);
  process.once("SIGTERM",shutdown);
}