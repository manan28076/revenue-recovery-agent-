# Revenue Recovery Model — Phase 2, Stage 4
**Date:** 24 December 2026  
**Status:** implemented and local actual-service acceptance passed.  
**Scope:** synthetic simulation only; no external payment actions or actual revenue.

## Goal
Make the synthetic ML pipeline fault-tolerant when an ML request times out, a dependency fails, a process crashes, or Redis loses work. Keep Stage 3's idempotency and atomic budget protections.

## Implementation
1. **Durable workflow and attempts.** The new schema stores workflow state, attempt count/limit, available time, lease token/expiry, sanitized failure code and per-attempt history. An AFTER INSERT trigger creates the workflow in the same PostgreSQL transaction as the immutable admission. HTTP 202 means durably admitted (not merely queued in Redis). Same request key reuses the same ID and state, including terminal failure. No retry counters are in Redis. Four total attempts is an explicit DB policy limit, not a hardcoded prediction.
2. **Retry and dead letter.** Temporary ML transport errors, timeout, HTTP 408/429/5xx and Prisma processing errors are retried with capped exponential delay. In the example environment base delay is 1,000 ms, cap 15,000 ms; the isolated test uses faster values. Permanent HTTP 422 and metadata/contract errors fail without repeated ML calls. Circuit-open attempts consume an attempt and may extend delay to the circuit window. On exhaustion, PostgreSQL retains terminal failure and attempt history; no simulated action/audit or reservation is committed for that failure.
3. **Reconciliation.** Worker-local periodic scans publish due PostgreSQL workflows to BullMQ, using unique synthetic ID + attempt number. Multiple processes can scan simultaneously; duplicate wakeups do not consume extra attempts. Lost or expired broker records can be recreated from the durable workflow. Expired processing leases count as failed attempts and enter retry wait or terminal failure. A wakeup carries only identity/version/attempt; the trusted full synthetic context comes from PostgreSQL.
4. **Fencing and atomicity.** Claiming an attempt locks its workflow row and atomically records the attempt and lease. The decision persistence transaction re-checks the matching active unexpired lease under row lock before committing. Payment event, selected ML-backed audit, budget counter/reservation, attempt success and workflow completion are atomic. A stale worker cannot commit even if it finishes computing a prediction.
5. **Shared circuit breaker.** PostgreSQL holds one ML breaker (closed → open → half-open → closed). Configurable threshold/cooldown/probe lease; only one process can claim the half-open probe. Generation and probe tokens fence obsolete responses. Fraud hard-rule deferrals do not call ML and remain available independently of ML outage. Strict inference behavior is opt-in on the new reliable queue path, preserving the historical Phase 1/Stage 3 simulation fixture behavior.
6. **API and UI.** Authenticated durable status, attempt history, failed-job list (latest 100), and circuit/workflow-count endpoints. Dashboard uses the same idempotency key and polls retry state without initiating another request; failed-job view shows terminal failures and attempts. It does not silently requeue terminal failures. New normal queue namespace v3 and worker command; old queue implementation retained only for explicitly opted-in disposable historical fixtures. All feature amounts and inference scores continue to come from event data and the frozen ML model.

## Actual native integration and fault-injection results
Real PostgreSQL **16.11**, Redis **7.2.11**, BullMQ, Express, FastAPI frozen ML model, and two separate worker processes (concurrency 2 each). Temporary databases and loopback services only; ML fault proxy deliberately returns errors/holds responses and forwards healthy requests to the real model. No external payment or merchant data.

| Actual test | Result |
|---|---|
| Redis initially unavailable; 12 concurrent identical HTTP submissions | 1 durable workflow, 0 attempts consumed before broker restored |
| Restore Redis without resubmitting | Same admitted workflow automatically completed |
| Stop/restart broker while workers exist | Existing workers reconnected and new durable admission completed |
| ML deadline exceeded | Retried and completed after healthy service restored |
| Temporary HTTP 503 | 2 attempts; second started 382 ms after first finished (300 ms configured base delay in latest run) |
| Persistent HTTP 503 | 4 attempts then terminal failure; circuit prevented at least one ML call (3 actual ML calls in latest run) |
| Ten simultaneous contenders for half-open probe after test-controlled expired cooldown | Exactly 1 permit; success closed breaker; subsequent real ML job succeeded |
| Permanent HTTP 422 | Exactly 1 attempt, terminal failure, no reservation |
| Fraud rule during outage | Escalated without any ML call |
| Injected PostgreSQL reservation INSERT trigger failure | Atomic rollback; subsequent retry committed one reservation |
| Kill both real workers with SIGKILL while processing; discard Redis contents | Lease expiration captured, second attempt completed; one reservation |
| Expired worker lease / stale fence | Stale decision commit rejected; replacement attempt completed |
| Populated Stage 3 → Stage 4 migration | Existing committed decision/reservation preserved; unresolved historic admission flagged for review; new admission automatically created queued workflow |
| Failed-job history authorization | Authenticated list contained terminal failure; unauthenticated request rejected |

Final fault-injection run: **11 workflows, 9 completed, 2 intentionally failed terminally, 19 durable attempts, 8 unique simulated budget reservations, 6,400 paise reserved**. Ledger totals agreed with the daily counter and no cap was exceeded. All committed decisions were synthetic and recorded zero actual amount recovered. Intentional failures are expected successful fault-test outcomes, not failed tests. The initial and expanded tests passed repeatedly.

## Regression evidence
- Backend **102/102** automated tests.
- Dashboard **11/11** automated tests.
- Python ML **104/104** automated tests.
- Total unit/regression suite **217/217** (separate from actual fault-injection gates).
- TypeScript typecheck, Prisma validation, dashboard build passed. Vite reported a >500 kB bundle warning and Python reported a dependency deprecation warning; neither was a test failure.
- Stage 1 actual PostgreSQL gate and Stage 3 actual PostgreSQL/Redis/multi-process acceptance passed again with the historical fixture worker; Stage 3 stress test repeated 144 audits, 125 reservations, 100,000/100,000 paise, 18 budget deferrals. Stage 2 actual Redis restart/ML/fixture database regression passed again.
- Model SHA-256: `67e5d59165f1e1c6658dc1f4a5e833ddd8f6426cf1880fdafbe2149b9cee529e`. Frozen ML artifacts, training/evaluation data, 10 notebooks and previous report evidence byte-for-byte unchanged. No new model training or unsupported recovery-performance claim.

Raw logs are under `ml-service/reports/phase2_stage4/`. Test and migration scripts are included in the project. The native test runner validates disposable test DB names, loopback ports and explicit opt-ins. It refuses an occupied PostgreSQL port.

## Decisions and remaining limitations
- This is a local synthetic prototype. Actual payments, production credentials, deployment, long-duration soak tests, real recovery effectiveness, and merchant traffic are not tested or claimed.
- Retry uses a deterministic bounded exponential schedule rather than jitter. Circuit-open attempts count toward the four-attempt budget; terminal failure is durable and deliberately needs manual review. No operator-controlled redrive, pagination beyond the latest 100 failed jobs, or pruning/retention policy yet. All workers should use the same configuration. The breaker is shared for the single local ML service, not tenant-scoped.
- A durable admission can remain queued while both broker and all reconciler workers are offline. Reconciliation resumes on worker/broker recovery; no scheduled external process is required. The worker database is the source of truth, not BullMQ. Duplicate inference is possible after lease expiry, but only one fenced committed effect. Lease duration should cover the normal inference and database operation; no lease renewal/heartbeats are implemented.
- Migration marks unresolved historical Stage 3 requests failed (`legacy_unresolved`) rather than guessing their previous retry counts. This conservative design requires explicit review for such cases. Tested on a small populated synthetic database; not real historical production records.
- Full PostgreSQL process-outage, network partition, long-running soak, distributed observability, and production monitoring are not demonstrated. The database failure test injects a real transactional SQL error, not a full database service shutdown. The API health endpoint exposes durable counts and breaker, not live worker-liveness guarantees.
- No model optimization was needed for reliability work. The original synthetic-data limitation remains; these results test system behavior rather than recovered monetary value.

## Reproduce
From `ml-service` after installing locked dependencies and activating its Python virtual environment:
```bash
python -m src.verify_fault_recovery --postgres-bin-dir /path/to/postgresql/bin --redis-binary /path/to/redis-server
```
The verifier starts isolated PostgreSQL and Redis, invokes real FastAPI, runs fault injection and populated migration acceptance and stops disposable services. Non-root PostgreSQL user and free port 55432 required. For local simulation use `npm run worker:simulation` (v3 reliable worker) plus the existing API and ML service per README. Never use live credentials.

## Recommended next stage
Phase 2 Stage 5: observability and operational metrics. Structured logs, request correlation, workflow queue-age/attempt/latency and breaker metrics, dashboard monitoring, reproducible load test and real-service outage diagnostics.
