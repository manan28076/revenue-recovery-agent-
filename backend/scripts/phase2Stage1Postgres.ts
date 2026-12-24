/** Requires actual migrated disposable PostgreSQL; no Prisma mocking or live payment service. */
import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { app } from "../server";
import { prisma } from "../db/prismaClient";
import { persistSimulationDecision, applySimulationOverride } from "../db/simulationPersistence";
import { MODEL_SHA256, MODEL_VERSION } from "../services/mlProbabilityClient";
import { AuditLogEntry, PaymentEvent } from "../types";

async function main(){
  const url = new URL(process.env.DATABASE_URL ?? "");
  assert.equal(url.hostname,"127.0.0.1");
  assert.equal(url.port,"55432");
  assert.equal(url.pathname,"/recovery_stage1_test");
  assert.equal(url.username,"recovery_test");
  assert.equal(process.env.PHASE2_DISPOSABLE_POSTGRES,"yes");
  assert.match(process.env.ML_SERVICE_URL??"",/^http:\/\/127\.0\.0\.1:\d+$/);
  const dbInfo=await prisma.$queryRaw<{db:string,version:string}[]>`SELECT current_database() AS db, version() AS version`;
  assert.equal(dbInfo[0].db,"recovery_stage1_test");
  console.log("Actual database:",dbInfo[0].version);
  assert.equal(await prisma.paymentEvent.count(),0,"test requires an empty disposable database");
  assert.equal(await prisma.auditLogEntry.count(),0);
  assert.equal(await prisma.overrideAudit.count(),0);
  process.env.ADMIN_API_SECRET="phase2-stage1-local-test";
  const server=app.listen(0,"127.0.0.1");
  await once(server,"listening");
  const endpoint="http://127.0.0.1:"+((server.address() as any).port);
  const post=async(path:string,body:unknown)=>{
    const res=await fetch(endpoint+path,{method:"POST",headers:{"content-type":"application/json",authorization:"Bearer "+process.env.ADMIN_API_SECRET},body:JSON.stringify(body)});
    return {status:res.status,body:await res.json() as any};
  };
  const newCase=async()=>{
    const result=await post("/api/simulate-failure",{failureCode:"card_declined",amount:100000});
    assert.equal(result.status,200,JSON.stringify(result.body));
    assert.equal(result.body.auditEntry.outcome,"pending");
    assert.equal(result.body.auditEntry.model_version,MODEL_VERSION);
    assert.equal(result.body.auditEntry.probability_evidence.artifact_sha256,MODEL_SHA256);
    return result.body.transactionId as string;
  };
  const fixture=(id:string):[PaymentEvent,AuditLogEntry]=>[
    {transaction_id:id,amount:100000,currency:"INR",status:"failed",failure_code:"card_declined",payment_method:"card",
      customer_id:"synthetic_stage1",attempt_count:1,checkout_stage:"n/a",timestamp:new Date().toISOString(),is_subscription:false},
    {transaction_id:id,root_cause:"card_decline",diagnosis_confidence:.85,recovery_probability:.3,probability_source:"ml_synthetic",
      model_version:"acceptance-fixture",prediction_at:new Date().toISOString(),execution_mode:"simulation",
      classifier_reasoning:"synthetic test",action_taken:"retry_payment",strategy_reasoning:"synthetic test",
      outcome:"pending",amount_recovered:0,predicted_recovery_amount:30000,expected_recovery_value:30000,
      intervention_cost:800,expected_net_value:29200,timestamp:new Date().toISOString()}
  ];
  try{
    const id=await newCase();
    const before=await prisma.auditLogEntry.findUniqueOrThrow({where:{transactionId:id},include:{paymentEvent:true}});
    assert.equal(before.revision,0);assert.equal(before.paymentEvent.isRealRazorpayObject,false);
    const separate=new PrismaClient({datasourceUrl:process.env.DATABASE_URL});
    try{
      const reread=await separate.auditLogEntry.findUniqueOrThrow({where:{transactionId:id}});
      assert.deepEqual(reread.probabilityEvidence,before.probabilityEvidence);
    }finally{await separate.$disconnect();}
    console.log("PASS: actual HTTP ML decision persisted, independently reread from PostgreSQL.");

    const [badEvent,badAudit]=fixture("sim_rollback_"+randomUUID());
    // The database's probability check must reject the second insert.
    await assert.rejects(persistSimulationDecision(badEvent,{...badAudit,recovery_probability:1.5}));
    assert.equal(await prisma.paymentEvent.count({where:{transactionId:badEvent.transaction_id}}),0);
    assert.equal(await prisma.auditLogEntry.count({where:{transactionId:badEvent.transaction_id}}),0);
    console.log("PASS: actual SQL constraint rejection rolled back both inserts.");

    const [dupeEvent,dupeAudit]=fixture("sim_duplicate_"+randomUUID());
    const attempts=await Promise.allSettled(Array.from({length:8},()=>persistSimulationDecision(dupeEvent,dupeAudit)));
    assert.equal(attempts.filter(x=>x.status==="fulfilled").length,1);
    assert.equal(await prisma.paymentEvent.count({where:{transactionId:dupeEvent.transaction_id}}),1);
    assert.equal(await prisma.auditLogEntry.count({where:{transactionId:dupeEvent.transaction_id}}),1);
    await assert.rejects(prisma.overrideAudit.create({data:{transactionId:"missing_"+randomUUID(),overrideAction:"manual_reminder",reason:"orphan fixture",previousOutcome:"pending",newOutcome:"pending"}}));
    console.log("PASS: eight concurrent duplicate inserts produce one event/audit pair; orphan history rejected.");

    await assert.rejects(prisma.auditLogEntry.update({where:{transactionId:id},data:{recoveryProbability:.9,revision:{increment:1}}}));
    await assert.rejects(prisma.paymentEvent.update({where:{transactionId:id},data:{amount:1}}));
    await assert.rejects(prisma.auditLogEntry.update({where:{transactionId:id},data:{outcome:"recovered",revision:{increment:1}}}));
    assert.deepEqual(await prisma.auditLogEntry.findUniqueOrThrow({where:{transactionId:id},include:{paymentEvent:true}}),before);
    console.log("PASS: PostgreSQL rejects probability/context tampering and invalid simulated receipt.");

    const competing=await Promise.all([
      post("/api/simulate-webhook-event",{transactionId:id,eventType:"payment_link.paid"}),
      post("/api/simulate-webhook-event",{transactionId:id,eventType:"payment_link.expired"})
    ]);
    assert.deepEqual(competing.map(r=>r.status).sort(),[200,409]);
    const after=await prisma.auditLogEntry.findUniqueOrThrow({where:{transactionId:id}});
    assert.equal(after.revision,1);assert.ok(["failed","recovered"].includes(after.outcome));
    assert.equal(after.recoveryProbability,before.recoveryProbability);assert.deepEqual(after.probabilityEvidence,before.probabilityEvidence);
    const same=await post("/api/simulate-webhook-event",{transactionId:id,eventType:after.outcome==="recovered"?"payment_link.paid":"payment_link.expired"});
    assert.equal(same.status,200);assert.equal(same.body.updated.revision,1);
    console.log("PASS: competing terminal updates cannot overwrite one another; repeat is a no-op.");

    const over=await post("/api/override",{transactionId:id,overrideAction:"mark_recovered",reason:"Synthetic acceptance review"});
    assert.equal(over.status,200);assert.equal(over.body.updated.revision,2);
    assert.equal(over.body.updated.recoverySource,"demo_confirmed");
    const histories=await prisma.overrideAudit.findMany({where:{transactionId:id}});
    assert.equal(histories.length,1);assert.equal(histories[0].previousOutcome,after.outcome);
    assert.equal(histories[0].newOutcome,"recovered");
    // In this disposable database only, force the history insert to fail.
    await prisma.$executeRawUnsafe("CREATE FUNCTION stage1_reject_history() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'forced history insert failure'; END; $$");
    try {
      await prisma.$executeRawUnsafe("CREATE TRIGGER stage1_reject_history BEFORE INSERT ON override_audit FOR EACH ROW EXECUTE FUNCTION stage1_reject_history()");
      await assert.rejects(applySimulationOverride(id,"mark_still_failed","synthetic rollback"));
      const reread=await prisma.auditLogEntry.findUniqueOrThrow({where:{transactionId:id}});
      assert.equal(reread.revision,2);assert.equal(reread.outcome,"recovered");
      assert.equal(await prisma.overrideAudit.count({where:{transactionId:id}}),1);
    } finally {
      await prisma.$executeRawUnsafe("DROP TRIGGER IF EXISTS stage1_reject_history ON override_audit");
      await prisma.$executeRawUnsafe("DROP FUNCTION IF EXISTS stage1_reject_history()");
    }
    console.log("PASS: override history and outcome commit together; forced SQL history failure rolls back both.");
    console.log("ACTUAL POSTGRESQL ACCEPTANCE PASSED");
  }finally{await new Promise<void>(resolve=>server.close(()=>resolve()));}
}
main().catch(e=>{console.error(e);process.exitCode=1}).finally(()=>prisma.$disconnect());
