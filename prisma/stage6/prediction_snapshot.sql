-- Development migration only. Back up DB and review before applying manually.
-- Existing probabilities are kept; unknown provenance is not recast as ML.
BEGIN;
ALTER TABLE "audit_log_entries"
  ALTER COLUMN "recovery_probability" DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS "probability_source" TEXT,
  ADD COLUMN IF NOT EXISTS "model_version" TEXT,
  ADD COLUMN IF NOT EXISTS "prediction_at" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "probability_evidence" JSONB,
  ADD COLUMN IF NOT EXISTS "execution_mode" TEXT;
COMMIT;
