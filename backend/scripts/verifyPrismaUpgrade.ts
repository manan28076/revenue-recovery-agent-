/** Read-only check against the configured local synthetic database. */
import "dotenv/config";
import assert from "node:assert/strict";
import { prisma } from "../db/prismaClient";
import { validateLocalRuntime } from "../security/localSecurity";

async function main() {
  validateLocalRuntime();
  const url = new URL(process.env.DATABASE_URL!);
  const result = await prisma.$queryRaw<{db:string,schema:string}[]>`
    SELECT current_database() AS db, current_schema() AS schema
  `;
  assert.equal(result[0]?.db, url.pathname.slice(1));
  assert.equal(result[0]?.schema, "public");
  console.log("PASS local PostgreSQL connection and schema");
  const [events, audits, requests, workflows, realObjects] = await prisma.$transaction([
    prisma.paymentEvent.count(),
    prisma.auditLogEntry.count(),
    prisma.simulationRequest.count(),
    prisma.simulationWorkflow.count(),
    prisma.paymentEvent.count({where:{isRealRazorpayObject:true}}),
  ]);
  assert.equal(realObjects, 0, "Only synthetic objects are supported");
  console.log("PASS ORM reads across payment, audit, request and workflow tables");
  console.log("PASS zero real payment objects");
  console.log(JSON.stringify({events,audits,requests,workflows}));
  console.log("PASS read-only database verification");
}

main().catch(() => {
  console.error("Database verification failed; confirm the local PostgreSQL service and migrations.");
  process.exitCode = 1;
}).finally(() => prisma.$disconnect());
