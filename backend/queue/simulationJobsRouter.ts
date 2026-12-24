import { Router } from "express";
import { InvalidSimulationContext, isSimulationJobId } from "../services/simulationPipeline";
import { durableRequests, IdempotencyConflict, InvalidIdempotencyKey, RequestPort } from "../db/simulationRequestStore";
import { getSimulationQueue, SimulationQueuePort } from "./simulationQueue";

export function createSimulationJobsRouter(getQueue:()=>SimulationQueuePort=getSimulationQueue,requests:RequestPort=durableRequests){
  const router=Router();
  router.post("/",async(req,res)=>{
    res.setHeader("Cache-Control","no-store");
    let event;
    try{event=await requests.reserve(req.get("Idempotency-Key"),req.body??{});}
    catch(err){
      if(err instanceof InvalidIdempotencyKey)return res.status(400).json({error:err.message});
      if(err instanceof InvalidSimulationContext)return res.status(422).json({error:err.message});
      if(err instanceof IdempotencyConflict)return res.status(409).json({error:err.message});
      return res.status(503).json({error:"Durable admission unavailable; retry the same idempotency key."});
    }
    const jobId=event.transaction_id,statusUrl="/api/simulation-jobs/"+jobId;
    const base={jobId,transactionId:jobId,statusUrl};
    try{
      const auditEntry=await requests.readResult(event);
      if(auditEntry)return res.status(200).json({...base,status:"completed",result:{transactionId:jobId,auditEntry}});
      await getQueue().enqueue(event);
      res.setHeader("Location",statusUrl);
      return res.status(202).json({...base,status:"queued"});
    }catch{return res.status(503).json({...base,status:"submission_unconfirmed",error:"Submission unconfirmed; retry the same idempotency key or check status."});}
  });
  router.get("/:id",async(req,res)=>{
    if(!isSimulationJobId(req.params.id))return res.status(400).json({error:"Invalid simulation job ID."});
    res.setHeader("Cache-Control","no-store");
    try{
      const event=await requests.find(req.params.id);
      if(!event)return res.status(404).json({error:"Simulation request not found."});
      const auditEntry=await requests.readResult(event);
      const base={jobId:event.transaction_id,transactionId:event.transaction_id};
      if(auditEntry)return res.json({...base,status:"completed",result:{transactionId:event.transaction_id,auditEntry}});
      const job=await getQueue().status(event.transaction_id);
      // Intent is durable even if the broker lost/expired its job. The client
      // may republish with the original key. GET never starts work itself.
      return res.json(job??{...base,status:"submission_unconfirmed",error:"No queue record; retry the same request."});
    }catch{return res.status(503).json({error:"Simulation status unavailable; retain the same request key."});}
  });
  return router;
}
