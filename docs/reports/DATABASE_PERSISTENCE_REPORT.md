# Revenue Recovery Model — Phase 2, Stage 1
**23 December 2026 | Database reliability | Implementation ready; real PostgreSQL gate pending**

## Scope
Synthetic simulation only. Preserve the exact Phase 1 frozen XGBoost + Platt model, datasets, evaluation reports and notebooks. No payment links, real transactions, external API calls or merchant communication. This stage does not implement distributed queueing, global budget reservation, or exactly-once delivery.

## Findings and changes
1. Previously `/api/simulate-failure` inserted the payment event before its audit entry. A later error could leave an unpaired event. Now classification and inference run before the database write. `persistSimulationDecision` creates both the event and audit in one Prisma interactive transaction. Any second-insert error should cause PostgreSQL rollback; transaction-fixture tests pass, actual DB rollback awaits acceptance.
2. Previously concurrent simulation outcomes could read "pending" and overwrite each other. A new `revision` column defaults to zero. Simulation updates use compare-and-set on transaction ID, revision and simulation mode, then increment revision in the same transaction. Stale writers receive HTTP 409. Repeating an already-final same outcome returns a no-op. The human override mutation and its append-only history insertion share one transaction; a history insert error rolls it back. Overrides now accept only synthetic simulation rows and label recovered results demo_confirmed.
3. The existing unique transaction IDs and audit-to-event relation are preserved. Added indexes on creation time, creation time + action, and execution mode + outcome. Added a required override-history foreign key to payment event and nonnegative revision check.
4. Added SQL checks to keep simulated money separate: valid outcome/probability, nonnegative amount, pending estimate zero after resolution, recovered rows require demo_confirmed and positive amount, other states have no recovered amount/source, no recovery links. SQL triggers protect original simulation prediction/action/economics/diagnosis and event features, prevent legacy execution mode recasting, and require revision increments on changed simulation audits. These SQL safeguards are implemented but **not executed in this workspace**.
5. Explicit migration history: baseline generated from exact Phase 1 Prisma schema and a follow-up additive migration. Both are transaction-wrapped. Prisma schema validation and client generation passed. An existing nonempty Phase 1 database created via db push requires explicit baseline reconciliation before any migration; don't run the acceptance migration against that database. A preexisting orphan override record or inconsistent simulated audit would correctly cause the additive migration to fail; no historical rows are silently modified. Reset helper now refuses all targets except explicitly opted-in disposable local test database and removes dependent override history first.
6. Test runner uses a randomly named Docker Compose project, a separate local-only port 55432, a dedicated database `recovery_stage1_test`, and ephemeral tmpfs storage. It refuses an already occupied port. It creates, migrates, verifies and removes only its own test project. It does not use real credentials or a preexisting data volume.

## Executed evidence
| Verification | Result |
|---|---|
| Original Python ML tests | 104 passed |
| Backend | 83 passed (71 existing + 12 new fixture tests) |
| Dashboard | 3 passed |
| TypeScript noEmit | Passed |
| Prisma client generation and schema validation | Passed |
| Dashboard build | Passed (nonblocking bundle warning) |
| Actual Express ↔ FastAPI HTTP smoke | Passed with in-memory Prisma fixture |
| Docker / actual PostgreSQL | BLOCKED: no Docker or PostgreSQL executable in current workspace |
| Migration deployment, database constraints/triggers, actual concurrent writes and durability | NOT RUN against PostgreSQL |

190 automated tests passed. The 12 new fixture tests use copy-on-write semantics to check application transaction boundaries; fixture rollback and compare-and-set are not evidence of actual SQL semantics. Actual HTTP smoke includes revision advancement, duplicate outcome, conflicting transition, preserved ML evidence, simulated human override and history recording; database delegates are mocked. Phase 1 benchmark metrics remain historical synthetic results; no retraining or metric changes. No changes to frozen data/model artifacts.

## PostgreSQL acceptance test prepared (not executed)
`backend/scripts/verifyPostgresPersistence.ts` uses actual Prisma, PostgreSQL, Express and FastAPI. It asserts:
- migrated schema and empty test database; actual model evidence persists and is retrieved through a separate Prisma client,
- invalid probability rejected by the database and event+audit insertion rolled back,
- eight duplicate INSERT attempts result in one event/audit pair, orphan override rejected,
- database rejects decision-time prediction and input-context mutation, and inconsistent simulated receipts,
- competing terminal updates return one success and one conflict; repeat same outcome does not advance revision,
- override and history committed together, and a deliberately failing SQL history trigger causes rollback.
These assertions are implemented, not claimed to pass until the runner prints ACTUAL POSTGRESQL ACCEPTANCE PASSED.

## Run in a local development environment
Requires Node project dependencies installed from lockfile, Python 3.12 with ml-service/requirements.txt, and Docker with Docker Compose (only for the real-database acceptance).

From project root:
```bash
npm ci
npm test
npx tsc --noEmit
```
From ml-service with Python virtual environment active:
```bash
python -m src.verify_postgres_persistence
python -m src.verify_postgres_persistence --postgres
```
The first uses actual local Express and ML API with fixture database; the second starts the new disposable database, runs the real migrations and checks, then removes it even on failure. The second command returned exit 2 in this workspace because Docker was unavailable. Do not apply the migrations to an existing database without comparing and reconciling its schema and backing it up. Do not use legacy live payment or real-data workflows.

## Artifacts and gate
- `prisma/migrations/`: Phase 1 baseline and Stage 1 additive SQL migrations.
- `backend/db/simulationPersistence.ts`: transaction and versioned mutation layer.
- `backend/services/__tests__/simulationPersistence.test.ts`: 12 new fixture tests.
- `compose.postgres-test.yml`, `backend/scripts/verifyPostgresPersistence.ts`, `ml-service/src/verify_postgres_persistence.py`: isolated PostgreSQL acceptance harness.
- `ml-service/reports/phase2_stage1/`: actual checks and blocked database attempt.

**Stage 1 gate: code and fixture verification complete; actual migrated PostgreSQL acceptance incomplete.** Do not carry a false "database verified" status into Stage 2. Global daily cap is still estimated before persistence; cross-instance budget reservations, request-level idempotency and queue concurrency belong to later stages. No production readiness claim.
