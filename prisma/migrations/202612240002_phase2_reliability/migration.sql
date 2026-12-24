BEGIN;
-- CreateTable
CREATE TABLE "simulation_workflows" (
    "transaction_id" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'queued',
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL DEFAULT 4,
    "available_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lease_token" TEXT,
    "lease_until" TIMESTAMP(3),
    "last_error" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "simulation_workflows_pkey" PRIMARY KEY ("transaction_id")
);

-- CreateTable
CREATE TABLE "simulation_job_attempts" (
    "transaction_id" TEXT NOT NULL,
    "attempt_number" INTEGER NOT NULL,
    "state" TEXT NOT NULL,
    "error_code" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "simulation_job_attempts_pkey" PRIMARY KEY ("transaction_id","attempt_number")
);

-- CreateTable
CREATE TABLE "simulation_circuits" (
    "name" TEXT NOT NULL,
    "state" TEXT NOT NULL DEFAULT 'closed',
    "failures" INTEGER NOT NULL DEFAULT 0,
    "generation" INTEGER NOT NULL DEFAULT 0,
    "open_until" TIMESTAMP(3),
    "probe_token" TEXT,
    "probe_until" TIMESTAMP(3),

    CONSTRAINT "simulation_circuits_pkey" PRIMARY KEY ("name")
);

-- CreateIndex
CREATE INDEX "simulation_workflows_state_available_at_idx" ON "simulation_workflows"("state", "available_at");

-- CreateIndex
CREATE INDEX "simulation_workflows_state_lease_until_idx" ON "simulation_workflows"("state", "lease_until");

-- AddForeignKey
ALTER TABLE "simulation_workflows" ADD CONSTRAINT "simulation_workflows_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "simulation_requests"("transaction_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "simulation_job_attempts" ADD CONSTRAINT "simulation_job_attempts_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "simulation_workflows"("transaction_id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE simulation_workflows ADD CONSTRAINT simulation_workflow_bounds CHECK (
  state IN ('queued','processing','retry_wait','completed','failed')
  AND max_attempts BETWEEN 1 AND 8 AND attempt_count BETWEEN 0 AND max_attempts
  AND ((state='processing' AND lease_token IS NOT NULL AND lease_until IS NOT NULL)
    OR (state<>'processing' AND lease_token IS NULL AND lease_until IS NULL))
);
ALTER TABLE simulation_job_attempts ADD CONSTRAINT simulation_attempt_bounds CHECK (
  attempt_number BETWEEN 1 AND 8 AND state IN ('processing','succeeded','failed')
  AND ((state='processing' AND finished_at IS NULL AND error_code IS NULL)
    OR (state='succeeded' AND finished_at IS NOT NULL AND error_code IS NULL)
    OR (state='failed' AND finished_at IS NOT NULL AND error_code IS NOT NULL)));
ALTER TABLE simulation_circuits ADD CONSTRAINT simulation_circuit_bounds CHECK (
  state IN ('closed','open','half_open') AND failures >= 0 AND generation>=0
  AND ((state='closed' AND open_until IS NULL AND probe_token IS NULL AND probe_until IS NULL)
   OR (state='open' AND open_until IS NOT NULL AND probe_token IS NULL AND probe_until IS NULL)
   OR (state='half_open' AND open_until IS NULL AND probe_token IS NOT NULL AND probe_until IS NOT NULL)));
-- Historic uncommitted admissions lack a trustworthy attempt history.
-- Flag for manual review instead of silently replaying them with a fresh allowance.
INSERT INTO simulation_workflows(transaction_id,state,last_error)
SELECT r.transaction_id, CASE WHEN a.transaction_id IS NULL THEN 'failed' ELSE 'completed' END,
CASE WHEN a.transaction_id IS NULL THEN 'legacy_unresolved' ELSE NULL END
FROM simulation_requests r LEFT JOIN audit_log_entries a USING(transaction_id);

CREATE FUNCTION create_simulation_workflow() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO simulation_workflows(transaction_id) VALUES (NEW.transaction_id);
 RETURN NEW;
END;
$$;
CREATE TRIGGER create_simulation_workflow AFTER INSERT ON simulation_requests
FOR EACH ROW EXECUTE FUNCTION create_simulation_workflow();
INSERT INTO simulation_circuits(name) VALUES ('ml');
COMMIT;
