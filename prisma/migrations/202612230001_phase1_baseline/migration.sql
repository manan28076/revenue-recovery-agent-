BEGIN;
-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateTable
CREATE TABLE "payment_events" (
    "id" TEXT NOT NULL,
    "transaction_id" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "failure_code" TEXT NOT NULL,
    "payment_method" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "attempt_count" INTEGER NOT NULL,
    "checkout_stage" TEXT NOT NULL,
    "is_subscription" BOOLEAN NOT NULL,
    "days_overdue" INTEGER,
    "is_real_razorpay_object" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_log_entries" (
    "id" TEXT NOT NULL,
    "transaction_id" TEXT NOT NULL,
    "root_cause" TEXT NOT NULL,
    "diagnosis_confidence" DOUBLE PRECISION NOT NULL,
    "recovery_probability" DOUBLE PRECISION,
    "probability_source" TEXT,
    "model_version" TEXT,
    "prediction_at" TIMESTAMP(3),
    "probability_evidence" JSONB,
    "execution_mode" TEXT,
    "classifier_reasoning" TEXT NOT NULL,
    "action_taken" TEXT NOT NULL,
    "strategy_reasoning" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "amount_recovered" INTEGER NOT NULL,
    "predicted_recovery_amount" INTEGER NOT NULL DEFAULT 0,
    "recovery_source" TEXT,
    "expected_recovery_value" INTEGER,
    "intervention_cost" INTEGER,
    "expected_net_value" INTEGER,
    "recovery_link_id" TEXT,
    "recovery_link_url" TEXT,
    "ai_source" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_log_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "override_audit" (
    "id" TEXT NOT NULL,
    "transaction_id" TEXT NOT NULL,
    "actor" TEXT NOT NULL DEFAULT 'merchant',
    "override_action" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "previous_outcome" TEXT NOT NULL,
    "new_outcome" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "override_audit_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_events" (
    "id" TEXT NOT NULL,
    "razorpay_event_id" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "processed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "payment_events_transaction_id_key" ON "payment_events"("transaction_id");

-- CreateIndex
CREATE UNIQUE INDEX "audit_log_entries_transaction_id_key" ON "audit_log_entries"("transaction_id");

-- CreateIndex
CREATE UNIQUE INDEX "audit_log_entries_recovery_link_id_key" ON "audit_log_entries"("recovery_link_id");

-- CreateIndex
CREATE INDEX "override_audit_transaction_id_idx" ON "override_audit"("transaction_id");

-- CreateIndex
CREATE UNIQUE INDEX "webhook_events_razorpay_event_id_key" ON "webhook_events"("razorpay_event_id");

-- AddForeignKey
ALTER TABLE "audit_log_entries" ADD CONSTRAINT "audit_log_entries_transaction_id_fkey" FOREIGN KEY ("transaction_id") REFERENCES "payment_events"("transaction_id") ON DELETE RESTRICT ON UPDATE CASCADE;


COMMIT;
