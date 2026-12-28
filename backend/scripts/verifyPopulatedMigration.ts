/** Populated Stage 3 -> Stage 4 migration check using only disposable synthetic records. */
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {prisma} from "../db/prismaClient";
import {reserveSimulationRequest} from "../db/simulationRequestStore";
import {processQueuedSimulation} from "../services/queuedSimulationPipeline";
async function main(){
  const db=new URL(process.env.DATABASE_URL??"");
  assert.equal(db.hostname,"127.0.0.1");assert.equal(db.port,"55432");assert.equal(db.pathname,"/recovery_stage4_migration_test");
  assert.equal(db.username,"recovery_test");assert.equal(process.env.PHASE2_DISPOSABLE_POSTGRES,"yes");
  if(process.argv[2]==="seed"){
    assert.equal(await prisma.simulationRequest.count(),0);
    const committed=await reserveSimulationRequest(randomUUID(),{failureCode:"card_declined",amount:100000});
    const result=await processQueuedSimulation(committed);
    assert.equal(result.auditEntry.outcome,"pending");
    await reserveSimulationRequest(randomUUID(),{failureCode:"card_declined",amount:100000});
    assert.equal(await prisma.auditLogEntry.count(),1);
    assert.equal(await prisma.simulationBudgetReservation.count(),1);
    console.log("Seeded Stage 3: one committed synthetic decision, one unresolved admission.");
  }else{
    assert.equal(process.argv[2],"check");
    assert.equal(await prisma.simulationWorkflow.count(),2);
    const completed=await prisma.simulationWorkflow.findFirst({where:{state:"completed"}});
    const failed=await prisma.simulationWorkflow.findFirst({where:{state:"failed"}});
    assert.ok(completed&&failed);
    assert.equal(failed.lastError,"legacy_unresolved");
    assert.equal(failed.attemptCount,0);
    assert.equal(await prisma.auditLogEntry.count({where:{transactionId:completed.transactionId}}),1);
    assert.equal(await prisma.auditLogEntry.count({where:{transactionId:failed.transactionId}}),0);
    assert.equal(await prisma.simulationBudgetReservation.count(),1);
    assert.equal(await prisma.simulationJobAttempt.count(),0);
    const newEvent=await reserveSimulationRequest(randomUUID(),{failureCode:"fraud_suspected",amount:100000});
    const fresh=await prisma.simulationWorkflow.findUnique({where:{transactionId:newEvent.transaction_id}});
    assert.equal(fresh?.state,"queued");assert.equal(fresh?.attemptCount,0);
    console.log("PASS populated migration preserved committed decision and reservation, flagged unresolved legacy request for review, and atomically created a queued workflow for fresh admission.");
  }
}
main().catch(err=>{console.error(err);process.exitCode=1;}).finally(()=>prisma.$disconnect());
