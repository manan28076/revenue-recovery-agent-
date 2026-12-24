BEGIN;
-- CreateTable
CREATE TABLE "simulation_requests" (
    "idempotency_key" TEXT NOT NULL,
    "request_hash" TEXT NOT NULL,
    "transaction_id" TEXT NOT NULL,
    "event_payload" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "simulation_requests_pkey" PRIMARY KEY ("idempotency_key")
);

-- CreateTable
CREATE TABLE "simulation_budget_days" (
    "day" TEXT NOT NULL,
    "limit_paise" INTEGER NOT NULL,
    "spent_paise" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "simulation_budget_days_pkey" PRIMARY KEY ("day")
);

-- CreateTable
CREATE TABLE "simulation_budget_reservations" (
    "transaction_id" TEXT NOT NULL,
    "day" TEXT NOT NULL,
    "cost_paise" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "simulation_budget_reservations_pkey" PRIMARY KEY ("transaction_id")
);

-- CreateIndex
CREATE UNIQUE INDEX "simulation_requests_transaction_id_key" ON "simulation_requests"("transaction_id");

-- CreateIndex
CREATE INDEX "simulation_budget_reservations_day_idx" ON "simulation_budget_reservations"("day");

-- AddForeignKey
ALTER TABLE "simulation_budget_reservations" ADD CONSTRAINT "simulation_budget_reservations_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "audit_log_entries"("transaction_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "simulation_budget_reservations" ADD CONSTRAINT "simulation_budget_reservations_day_fkey" FOREIGN KEY ("day") REFERENCES "simulation_budget_days"("day") ON DELETE RESTRICT ON UPDATE CASCADE;


-- The cap is a policy configuration; changing it requires a reviewed migration.
ALTER TABLE "simulation_requests" ADD CONSTRAINT "simulation_request_format"
  CHECK ("idempotency_key" ~ '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
    AND "request_hash" ~ '^[0-9a-f]{64}$' AND "transaction_id" LIKE 'sim_%'
    AND jsonb_typeof("event_payload") = 'object' AND "event_payload"->>'transaction_id' IS NOT DISTINCT FROM "transaction_id");
ALTER TABLE "simulation_budget_days" ADD CONSTRAINT "simulation_budget_bounds"
  CHECK ("day" ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' AND "limit_paise" = 100000 AND "spent_paise" BETWEEN 0 AND "limit_paise");
ALTER TABLE "simulation_budget_reservations" ADD CONSTRAINT "simulation_reservation_cost"
  CHECK ("cost_paise" IN (800,1000,1500));

-- Adopt prior simulated expenditure conservatively; never alter audit evidence.
-- If old records exceed cap or contain invalid action costs, migration fails atomically.
INSERT INTO "simulation_budget_days" ("day","limit_paise","spent_paise")
SELECT to_char("created_at",'YYYY-MM-DD'),100000,SUM("intervention_cost")::integer
FROM "audit_log_entries"
WHERE "execution_mode"='simulation' AND "action_taken" IN ('retry_payment','send_nudge','nudge_with_discount','reschedule_mandate')
  AND "intervention_cost">0
GROUP BY to_char("created_at",'YYYY-MM-DD');
INSERT INTO "simulation_budget_reservations" ("transaction_id","day","cost_paise","created_at")
SELECT "transaction_id",to_char("created_at",'YYYY-MM-DD'),"intervention_cost","created_at"
FROM "audit_log_entries"
WHERE "execution_mode"='simulation' AND "action_taken" IN ('retry_payment','send_nudge','nudge_with_discount','reschedule_mandate')
  AND "intervention_cost">0;

CREATE FUNCTION protect_simulation_request() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD IS DISTINCT FROM NEW THEN
    RAISE EXCEPTION 'Immutable simulation admission' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER protect_simulation_request BEFORE UPDATE ON "simulation_requests"
  FOR EACH ROW EXECUTE FUNCTION protect_simulation_request();

CREATE FUNCTION protect_simulation_reservation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD IS DISTINCT FROM NEW THEN
    RAISE EXCEPTION 'Immutable simulation budget reservation' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER protect_simulation_reservation BEFORE UPDATE ON "simulation_budget_reservations"
  FOR EACH ROW EXECUTE FUNCTION protect_simulation_reservation();

COMMIT;
