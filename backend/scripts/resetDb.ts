import "dotenv/config";
import { prisma } from "../db/prismaClient";

async function main() {
  // Never delete an unspecified database. This debug reset is limited to the disposable test database.
  const url = new URL(process.env.DATABASE_URL ?? "");
  if (!["127.0.0.1","localhost"].includes(url.hostname) ||
      url.pathname !== "/recovery_stage1_test" ||
      process.env.ALLOW_DISPOSABLE_DB_RESET !== "yes") {
    throw new Error("Reset requires the explicitly opted-in disposable local recovery_stage1_test database.");
  }
  await prisma.$transaction(async tx=>{
    await tx.simulationBudgetReservation.deleteMany({});
    await tx.simulationBudgetDay.deleteMany({});
    await tx.simulationTelemetry.deleteMany({});
    await tx.simulationWorkerHeartbeat.deleteMany({});
    await tx.simulationJobAttempt.deleteMany({});
    await tx.simulationWorkflow.deleteMany({});
    await tx.simulationRequest.deleteMany({});
    await tx.simulationCircuit.updateMany({data:{state:"closed",failures:0,generation:0,openUntil:null,probeToken:null,probeUntil:null}});
    await tx.overrideAudit.deleteMany({});
    await tx.auditLogEntry.deleteMany({});
    await tx.paymentEvent.deleteMany({});
    await tx.webhookEvent.deleteMany({});
  });
  console.log("Disposable simulation database cleared.");

}

main()
  .catch((err) => {
    console.error("Reset failed:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());