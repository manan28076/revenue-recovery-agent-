/** Uses only the runner's isolated Redis; proves a queued job survives graceful broker restart. */
import assert from "node:assert/strict";
import { BullSimulationQueue, queueConfig } from "../queue/simulationQueue";
import { buildSimulationEvent, isSimulationJobId } from "../services/simulationPipeline";
async function main(){
  assert.equal(process.env.PHASE2_DISPOSABLE_REDIS,"yes");
  const config=queueConfig();
  assert.match(config.queueName,/^stage2_restart_[0-9a-f]{12}$/);
  const id=process.env.STAGE2_RESTART_JOB_ID;
  assert.ok(isSimulationJobId(id));
  const queue=new BullSimulationQueue(config);
  try{
    if(process.argv[2]==="enqueue"){
      await queue.enqueue({...buildSimulationEvent({failureCode:"card_declined",amount:100000}),transaction_id:id});
      assert.equal((await queue.status(id))?.status,"queued");
      console.log("Queued synthetic job before broker shutdown:",id);
    }else if(process.argv[2]==="check"){
      const after=await queue.status(id);
      assert.equal(after?.jobId,id);assert.equal(after?.status,"queued");
      console.log("PASS: same BullMQ job remains queued after graceful Redis AOF restart.");
    }else throw new Error("Unknown acceptance operation");
  }finally{await queue.close();}
}
main().catch(err=>{console.error(err);process.exitCode=1;});
