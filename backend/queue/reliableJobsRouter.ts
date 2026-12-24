import {Router} from "express";
import {prisma} from "../db/prismaClient";
import {reserveSimulationRequest,findSimulationRequest,IdempotencyConflict,InvalidIdempotencyKey} from "../db/simulationRequestStore";
import {readExisting,isSimulationJobId,InvalidSimulationContext} from "../services/simulationPipeline";
import {PaymentEvent} from "../types";

async function workflowStatus(event:PaymentEvent){
  const id=event.transaction_id;
  const workflow=await prisma.simulationWorkflow.findUnique({where:{transactionId:id},include:{attempts:{orderBy:{attemptNumber:"asc"}}}});
  if(!workflow)throw new Error("Workflow unavailable");
  const base={jobId:id,transactionId:id,statusUrl:"/api/simulation-jobs/"+id,attemptCount:workflow.attemptCount,maxAttempts:workflow.maxAttempts,
    attempts:workflow.attempts.map(a=>({attempt:a.attemptNumber,state:a.state,errorCode:a.errorCode,startedAt:a.startedAt,finishedAt:a.finishedAt}))};
  if(workflow.state==="completed"){
    const auditEntry=await readExisting(event);if(!auditEntry)throw new Error("Completed workflow missing audit");
    return {...base,status:"completed",result:{transactionId:id,auditEntry}};
  }
  if(workflow.state==="failed")return {...base,status:"failed",errorCode:workflow.lastError,error:"Simulation ended without a committed decision; no external action occurred."};
  if(workflow.state==="retry_wait")return {...base,status:"retry_wait",nextAttemptAt:workflow.availableAt,errorCode:workflow.lastError};
  return {...base,status:workflow.state};
}
export function createReliableJobsRouter(){
  const router=Router();
  router.use((_req,res,next)=>{res.setHeader("Cache-Control","no-store");next();});
  // A durable failed workflow is the dead-letter record. Broker expiry cannot erase it.
  router.get("/failed",async(_req,res)=>{
    try{
      const workflows=await prisma.simulationWorkflow.findMany({where:{state:"failed"},take:100,orderBy:{updatedAt:"desc"},select:{transactionId:true,attemptCount:true,maxAttempts:true,lastError:true,updatedAt:true}});
      return res.json({jobs:workflows,limit:100});
    }catch{return res.status(503).json({error:"Failed-job history unavailable."});}
  });
  router.get("/health",async(_req,res)=>{
    try{
      const circuit=await prisma.simulationCircuit.findUnique({where:{name:"ml"},select:{state:true,failures:true,openUntil:true,probeUntil:true}});
      const states=await prisma.simulationWorkflow.groupBy({by:["state"],_count:{_all:true}});
      return res.json({mlCircuit:circuit,workflowCounts:Object.fromEntries(states.map(s=>[s.state,s._count._all]))});
    }catch{return res.status(503).json({error:"Workflow health unavailable."});}
  });
  router.post("/",async(req,res)=>{
    try{
      const event=await reserveSimulationRequest(req.get("Idempotency-Key"),req.body??{});
      res.locals.workflowId=event.transaction_id;
      const body=await workflowStatus(event);
      const terminal=["completed","failed"].includes(body.status);
      res.setHeader("Location",body.statusUrl);
      // Admission + workflow are created atomically by PostgreSQL trigger.
      // No Redis call on HTTP path; worker(s) reconcile durable due rows.
      return res.status(terminal?200:202).json(body);
    }catch(err){
      if(err instanceof InvalidIdempotencyKey)return res.status(400).json({error:err.message});
      if(err instanceof InvalidSimulationContext)return res.status(422).json({error:err.message});
      if(err instanceof IdempotencyConflict)return res.status(409).json({error:err.message});
      return res.status(503).json({error:"Admission not confirmed; retry the same idempotency key."});
    }
  });
  router.get("/:id",async(req,res)=>{
    if(!isSimulationJobId(req.params.id))return res.status(400).json({error:"Invalid simulation job ID."});
    try{const event=await findSimulationRequest(req.params.id);if(!event)return res.status(404).json({error:"Simulation request not found."});res.locals.workflowId=event.transaction_id;return res.json(await workflowStatus(event));}
    catch{return res.status(503).json({error:"Workflow status unavailable; retain the same key."});}
  });
  return router;
}
