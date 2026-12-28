# Revenue Recovery Model — Phase 2, Stage 3
**Date:** 24 December 2026  
**Status:** implementation and local integration acceptance passed.  
**Scope:** synthetic simulation only. No external payment operations or real customer data.

## Goal
Make retrying an ambiguous submission safe, prevent duplicate committed decisions, and enforce a common intervention-budget policy under concurrent worker processes. Preserve the trained Phase 1 model and its frozen evaluation artifacts.

## Implemented
1. **Durable admission and idempotency.** PostgreSQL stores a UUID v4 idempotency key, canonical SHA-256 request fingerprint, stable synthetic transaction ID and generated event. A unique key serializes competing submissions. Reusing a key with different normalized input returns 409; missing or malformed keys return 400. A lost queue acknowledgement returns a recoverable status; the same key republishes the original event if needed. The API serves committed results from PostgreSQL first, including after Redis job removal.
2. **Worker admission validation.** Every queue event must match the durable stored event and its synthetic context. A worker rejects a forged, unadmitted job. A worker replay checks for a prior matched audit, and a conflicting unique insert resolves to the existing result. Inference may execute more than once; the committed database effect is idempotent.
3. **Atomic budget.** A payment-event unique insert, database UTC-day counter update, ML-backed audit, and unique reservation are in a single PostgreSQL transaction. The counter uses a conditional atomic SQL update, not a process-local balance or a Redis mutex. The chosen action's candidate evidence, actual configured cost and positive expected net value are validated before reserving. If no budget is left for the chosen action, the decision becomes a zero-cost human escalation while retaining the candidate evidence. The existing ₹1,000/day simulation policy is deliberately a constant, not a fabricated model prediction. The amount and probability are calculated per scenario. Migration conservatively adopts prior recorded simulated costs and refuses incompatible history.
4. **Dashboard.** The original request key and failure scenario are saved in session storage before POST. A lost response or refresh permits an explicit same-key retry; a received job ID also permits status polling. A completed replay can return HTTP 200 immediately. Clearing tracking does not cancel work. The environment sets the new v2 queue name and configurable worker concurrency (1–8, default 1).
5. **Compatibility.** The historical synchronous simulation endpoint is disabled in the normal application; it can run only in explicit legacy fixture mode with the queue disabled. Existing training and inference artifacts have not been modified.

## Actual acceptance evidence
Disposable local PostgreSQL **16.11** and Redis **7.2.11** were built and run from verified source, using no real credentials. Real Prisma migrations were applied in isolated empty databases. Separate worker processes each used concurrency 4. Express and the real frozen ML FastAPI service participated.

| Check | Observed result |
|---|---|
| Concurrent identical POSTs | 20 requests, 1 durable intent, 1 queued job |
| Same key with altered amount; missing key | HTTP 409; HTTP 400 |
| Durable intent with no broker job | GET reported unconfirmed; identical retry republished same ID |
| Injected SQL reservation failure | Payment, audit, counter, reservation all absent following rollback |
| Concurrent replays of rolled-back event | 6 replays, 1 committed audit and reservation |
| Multi-process budget stress | 144 total audits; 125 reservations |
| Budget total versus limit | 100,000 / 100,000 paise; ₹1,000 / ₹1,000 |
| Unfunded candidate decisions | 18 budget deferrals; 1 other deferral (fraud case) |
| Redis completed-job removal | Durable HTTP 200 result; no new job |
| Forged Redis job | Failed, 0 corresponding payment events |
| Stage 1 actual PostgreSQL gate | Passed: original transactional, constraint, concurrency and override checks |
| Stage 2 actual Redis regression | Passed with fixture Prisma, ML service, queue states, outage and graceful AOF restart |

The native Stage 3 stress test completed twice with the same summary. The tests intentionally use synthetic card-decline and fraud scenarios; these figures measure concurrency correctness, **not real-world recovery effectiveness or revenue recovered**. All new decisions record zero actual amount recovered.

## Regression checks
- Backend: **97/97** tests passed.
- Dashboard: **8/8** tests passed.
- Python ML: **104/104** tests passed.
- Total automated suite: **209/209** (excluding separate integration acceptance checks).
- TypeScript typechecking, Prisma schema validation and dashboard production build passed. Vite warned about a bundle exceeding 500 kB; Python reported a dependency deprecation warning. Neither was a failure.
- Actual Stage 1 and Stage 3 migrations and acceptance passed. Stage 2 regression also passed against actual Redis with a Prisma fixture.
- Frozen model SHA-256: `67e5d59165f1e1c6658dc1f4a5e833ddd8f6426cf1880fdafbe2149b9cee529e`. All pre-existing ML artifacts, notebooks, data, and prior report evidence were retained byte-for-byte; only the ML README and acceptance runners were edited.

Raw test logs and test scripts are included under `ml-service/reports/phase2_stage3/` and `backend/scripts/`. The environment needed PostgreSQL's Unix-domain sockets disabled; TCP loopback was used instead. A fixture regression exposed a possible stale BullMQ terminal snapshot, so the queue status code re-reads the completed job if its return value was not present; the regression and native acceptance were repeated successfully.

## Important limitations and decisions
- This is a tested local prototype, not a production deployment. No real payment calls, customer reminders, merchant data, or real-revenue claims.
- The budget is a global, fixed, single-simulation-scope UTC daily cap. Intervention reservation is an immutable expense ledger for simulated decisions, not actual funds. Human outcome changes do not refund or reallocate reservations. Multi-tenant budgeting and long-term data retention are not implemented.
- PostgreSQL and Redis cannot commit together; an admission may exist before a Redis job. The client can safely republish by same key. An automatic outbox/re-publisher is not yet implemented. Redis queue history is not the source of truth for committed results.
- Exactly-once inference or delivery is not promised. Worker redelivery may repeat inference, but only one unique database effect and reservation commits. Automatic retry/backoff, dead-letter policy and circuit breaker are future reliability work. Model unavailability still safely defers rather than invents a probability.
- The existing policy selects the highest expected-net-value candidate and then tests the shared budget. An unaffordable winner is deferred, rather than selecting a cheaper alternative. That is conservative and can be improved in a later policy stage.
- Migration was applied to empty disposable databases; the historical backfill clause has not been exercised against a populated historical dataset in this gate. Review existing data before migrating. Native executable runner tested; Docker/full production deployment and external access are not claimed.

## Reproduce
With locked Node dependencies installed and the ML Python environment active, from `ml-service` run:
```bash
python -m src.verify_idempotency_budget --postgres-bin-dir /path/to/postgresql/bin --redis-binary /path/to/redis-server
```
The native runner needs a non-root PostgreSQL user and free localhost port 55432. It starts its own temporary PostgreSQL and Redis services and FastAPI, migrates isolated test databases, executes the real checks, and shuts services down. Never point this test at an existing database. For development, use the local simulation-only setup in the README; no live credentials.

## Next recommended stage
Phase 2, Stage 4: robust job retries, controlled exponential backoff, dead-letter/failed-job visibility, circuit breaker and recovery of interrupted admissions; continue with real-service fault injection.
