BEGIN;
-- AlterTable
ALTER TABLE "audit_log_entries" ADD COLUMN     "revision" INTEGER NOT NULL DEFAULT 0;

-- CreateIndex
CREATE INDEX "payment_events_created_at_idx" ON "payment_events"("created_at");

-- CreateIndex
CREATE INDEX "audit_log_entries_created_at_action_taken_idx" ON "audit_log_entries"("created_at", "action_taken");

-- CreateIndex
CREATE INDEX "audit_log_entries_execution_mode_outcome_idx" ON "audit_log_entries"("execution_mode", "outcome");

-- AddForeignKey
ALTER TABLE "override_audit" ADD CONSTRAINT "override_audit_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "payment_events"("transaction_id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- The constraints deliberately apply to new and existing simulation rows only.
-- Legacy rows have unknown provenance and are not silently reclassified.
ALTER TABLE "audit_log_entries" ADD CONSTRAINT "audit_revision_nonnegative"
  CHECK ("revision" >= 0);
ALTER TABLE "audit_log_entries" ADD CONSTRAINT "audit_simulation_consistency"
  CHECK ("execution_mode" IS DISTINCT FROM 'simulation' OR (
    "outcome" IN ('pending','recovered','failed','escalated','skipped')
    AND ("recovery_probability" IS NULL OR "recovery_probability" BETWEEN 0 AND 1)
    AND "amount_recovered" >= 0 AND "predicted_recovery_amount" >= 0
    AND ("outcome" = 'pending' OR "predicted_recovery_amount" = 0)
    AND ("outcome" <> 'pending' OR "action_taken" IN
         ('retry_payment','send_nudge','nudge_with_discount','reschedule_mandate'))
    AND ("outcome" <> 'recovered' OR
         ("amount_recovered" > 0 AND "recovery_source" IS NOT DISTINCT FROM 'demo_confirmed'))
    AND ("outcome" = 'recovered' OR
         ("amount_recovered" = 0 AND "recovery_source" IS NULL))
    AND "recovery_link_id" IS NULL AND "recovery_link_url" IS NULL
  ));

-- Prevent mutations of the decision-time snapshot even if a caller bypasses
-- the application layer. Outcome, revision and operator reasoning may change.
CREATE FUNCTION protect_simulation_audit_snapshot() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF OLD.execution_mode IS DISTINCT FROM NEW.execution_mode
     AND (OLD.execution_mode = 'simulation' OR NEW.execution_mode = 'simulation') THEN
    RAISE EXCEPTION 'Existing audit execution mode cannot be recast as or from simulation' USING ERRCODE = '23514';
  END IF;
  IF OLD.execution_mode = 'simulation' AND ROW(
    OLD.transaction_id, OLD.root_cause, OLD.diagnosis_confidence,
    OLD.recovery_probability, OLD.probability_source, OLD.model_version,
    OLD.prediction_at, OLD.probability_evidence, OLD.execution_mode,
    OLD.classifier_reasoning, OLD.action_taken, OLD.expected_recovery_value,
    OLD.intervention_cost, OLD.expected_net_value, OLD.created_at, OLD.ai_source
  ) IS DISTINCT FROM ROW(
    NEW.transaction_id, NEW.root_cause, NEW.diagnosis_confidence,
    NEW.recovery_probability, NEW.probability_source, NEW.model_version,
    NEW.prediction_at, NEW.probability_evidence, NEW.execution_mode,
    NEW.classifier_reasoning, NEW.action_taken, NEW.expected_recovery_value,
    NEW.intervention_cost, NEW.expected_net_value, NEW.created_at, NEW.ai_source
  ) THEN
    RAISE EXCEPTION 'Simulation decision-time evidence is immutable' USING ERRCODE = '23514';
  END IF;
  IF OLD.execution_mode = 'simulation' AND NEW IS DISTINCT FROM OLD
     AND NEW.revision <> OLD.revision + 1 THEN
    RAISE EXCEPTION 'Simulation update must advance revision once' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "protect_simulation_audit_snapshot"
  BEFORE UPDATE ON "audit_log_entries"
  FOR EACH ROW EXECUTE FUNCTION protect_simulation_audit_snapshot();

CREATE FUNCTION protect_simulation_event_context() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW IS DISTINCT FROM OLD AND EXISTS (
    SELECT 1 FROM "audit_log_entries"
      WHERE "transaction_id" = OLD.transaction_id AND "execution_mode" = 'simulation'
  ) THEN
    RAISE EXCEPTION 'Simulation event context is immutable after decision' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
CREATE TRIGGER "protect_simulation_event_context"
  BEFORE UPDATE ON "payment_events"
  FOR EACH ROW EXECUTE FUNCTION protect_simulation_event_context();

COMMIT;
