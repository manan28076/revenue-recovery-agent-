import "dotenv/config";
import { readFileSync } from "fs";
import { join } from "path";
import { prisma } from "../db/prismaClient";
import { auditCreateFields } from "../db/auditSnapshot";
import { PaymentEvent, AuditLogEntry } from "../types";

async function main() {
  const dataDir = join(__dirname, "..", "..", "data");
  const events: PaymentEvent[] = JSON.parse(readFileSync(join(dataDir, "payment_events.json"), "utf-8"));
  const auditLog: AuditLogEntry[] = JSON.parse(readFileSync(join(dataDir, "audit_log.json"), "utf-8"));

  console.log(`Loading ${events.length} events into postgres...`);
  for (const e of events) {
    const isReal = e.transaction_id.startsWith("order_") || e.transaction_id.startsWith("inv_");
    const fields = {
      amount: e.amount,
      currency: e.currency,
      status: e.status,
      failureCode: e.failure_code,
      paymentMethod: e.payment_method,
      customerId: e.customer_id,
      attemptCount: e.attempt_count,
      checkoutStage: e.checkout_stage,
      isSubscription: e.is_subscription,
      daysOverdue: e.days_overdue ?? null,
      isRealRazorpayObject: isReal,
    };
    await prisma.paymentEvent.upsert({
      where: { transactionId: e.transaction_id },
      update: fields,
      create: { transactionId: e.transaction_id, ...fields },
    });
  }

  console.log(`Loading ${auditLog.length} audit entries into DB...`);
  let skipped = 0;
  for (const a of auditLog) {
    if (!a.transaction_id) {
      console.warn(`Skipping audit log entry with missing transaction_id:`, JSON.stringify(a).slice(0, 100));
      skipped++;
      continue;
    }

    // Preserve historical snapshot as-is; never infer missing probabilities from outcomes.
    const fields=auditCreateFields({...a,probability_source:a.probability_source??"legacy_unknown"});
    await prisma.auditLogEntry.upsert({where:{transactionId:a.transaction_id},update:{},create:fields});
  }

  console.log(`Done. ${auditLog.length - skipped} loaded, ${skipped} skipped.`);
}

main()
  .catch((err) => {
    console.error("Load into DB failed:", err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());