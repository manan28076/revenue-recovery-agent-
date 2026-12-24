BEGIN;
-- CreateTable
CREATE TABLE "simulation_telemetry" (
    "id" BIGSERIAL NOT NULL,
    "observed_at" TIMESTAMP(3) NOT NULL,
    "kind" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "duration_ms" DOUBLE PRECISION,
    "status_code" INTEGER,
    "request_id" TEXT,
    "workflow_id" TEXT,
    "attempt" INTEGER,

    CONSTRAINT "simulation_telemetry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "simulation_worker_heartbeats" (
    "worker_id" TEXT NOT NULL,
    "started_at" TIMESTAMP(3) NOT NULL,
    "last_seen_at" TIMESTAMP(3) NOT NULL,
    "stopped_at" TIMESTAMP(3),
    "concurrency" INTEGER NOT NULL,
    "last_scan_at" TIMESTAMP(3),
    "last_scan_status" TEXT,
    "scan_count" INTEGER NOT NULL DEFAULT 0,
    "scan_failures" INTEGER NOT NULL DEFAULT 0,
    "publish_requests" INTEGER NOT NULL DEFAULT 0,
    "telemetry_dropped" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "simulation_worker_heartbeats_pkey" PRIMARY KEY ("worker_id")
);

-- CreateIndex
CREATE INDEX "simulation_telemetry_observed_at_idx" ON "simulation_telemetry"("observed_at");

-- CreateIndex
CREATE INDEX "simulation_telemetry_kind_observed_at_idx" ON "simulation_telemetry"("kind", "observed_at");

-- CreateIndex
CREATE INDEX "simulation_worker_heartbeats_last_seen_at_idx" ON "simulation_worker_heartbeats"("last_seen_at");

ALTER TABLE simulation_telemetry ADD CONSTRAINT simulation_telemetry_valid CHECK (
 kind IN ('http','ml','breaker','attempt') AND length(label) BETWEEN 1 AND 64
 AND length(outcome) BETWEEN 1 AND 64
 AND (duration_ms IS NULL OR (duration_ms >= 0 AND duration_ms <= 86400000))
 AND (status_code IS NULL OR status_code BETWEEN 100 AND 599)
 AND (request_id IS NULL OR request_id ~ '^[0-9a-f-]{36}$')
 AND (workflow_id IS NULL OR workflow_id ~ '^sim_[0-9a-f-]{36}$')
 AND (attempt IS NULL OR attempt BETWEEN 1 AND 8));
ALTER TABLE simulation_worker_heartbeats ADD CONSTRAINT simulation_heartbeat_valid CHECK (
 concurrency BETWEEN 1 AND 8 AND scan_count >= 0 AND scan_failures BETWEEN 0 AND scan_count
 AND publish_requests >= 0 AND telemetry_dropped >= 0
 AND (last_scan_status IS NULL OR last_scan_status IN ('ok','database_error','broker_error')));
COMMIT;
