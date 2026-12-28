# Revenue Recovery Model — Phase 2, Stage 5
**Date:** 24 December 2026  
**Status:** implemented; actual local observability, load and outage tests passed.  
**Scope:** synthetic simulation only; no actual payments, real customer data, or external merchant actions.

## Goal
Make the local v3 system measurable, diagnose failures rather than guessing, and validate its behavior under a reproducible concurrent workload. Preserve all existing model and recovery-policy evidence.

## Implementation
1. **Structured logs and correlation.** Every instrumented API request receives a server-generated UUID v4 in the `X-Request-Id` response header. API events use a finite normalized route allowlist, status/outcome and elapsed monotonic time. The admission route records the corresponding synthetic job ID, which is included in worker-attempt and ML round-trip logs. Breaker transitions and blocked requests are recorded from actual control flow. The new telemetry schema accepts only normalized safe fields; no raw request URLs, payloads, headers, credentials, model feature values, payment data, or exception strings are copied. Historical legacy routes are not a complete centralized structured logging system.
2. **Best-effort telemetry.** PostgreSQL stores timestamped observation events; each process uses a bounded 2,048-entry buffer, flushed in batches of 100 approximately every 500 ms. A failed flush discards its batch and tracks/logs dropped samples. A crashed process can lose its in-memory samples. Event persistence is independent from the decision transaction, so observation failures do not turn a committed decision into a retry. Seven-day samples and old heartbeat rows are pruned in bounded batches during active writes.
3. **Actual dependency status.** Authenticated `GET /api/operations?minutes=15|60` checks PostgreSQL's operational snapshot, Redis PING plus actual BullMQ job counts, and the local FastAPI health contract; the ML model version/hash, simulation mode and synthetic source must match. Concurrent probes have bounded deadlines; in-flight snapshots are coalesced and briefly cached. Failed dependencies return a partial/degraded snapshot with unavailable values as unknown (not fake zeros). API monitoring polls are excluded from HTTP operational metrics.
4. **Worker monitoring.** Separate worker processes upsert durable heartbeat and scan summaries roughly every two seconds. The snapshot differentiates active, stale (more than ten seconds), and gracefully stopped processes. Queue status includes actual volatile broker counts and durable PostgreSQL due backlog/oldest due delay. Healthy status requires ready dependencies, an enabled queue, a closed ML circuit and an active recently successful reconciler.
5. **Measured operational statistics.** Recent normalized HTTP/ML/attempt event count, successes, failures, mean, median, p95 and max; breaker-open/half-open/closed/blocked events; durable attempt failures; all-retained workflow counts; queue wait and completion latencies calculated from real database timestamps. ML latency measures the worker-observed HTTP round trip, not just model CPU time. API telemetry samples may lag; empty sample windows show no metric. The completed-workflow latency excludes failed and migrated histories without attempts.
6. **Dashboard Operations tab.** Polls actual authenticated endpoint every five seconds (15/60-minute selectable window). Displays health cards, workflow/backlog, actual broker counts, breaker state, liveness/last scan/errors, measured latency and attempt outcomes. Remains accessible even when report data cannot be loaded. Errors mark the last successful snapshot as potentially stale instead of displaying it as current.
7. **Reproducible native load gate.** Controlled disposable PostgreSQL, Redis, real FastAPI frozen model and two independent worker processes. No production or real payment traffic. Tests dependency outage detection and restoration, tracking, cap and audit invariants.

## Actual load test
PostgreSQL **16.11**, Redis **7.2.11**, real BullMQ and real FastAPI. Two independent worker processes, each concurrency 4. Each of 16 concurrent client submitters admitted deterministic test scenarios by stable synthetic key: total 180 distinct jobs (144 card-decline and 36 fraud hard-rule cases); duplicate replay checked separately. Each scenario has a synthetic amount of 100,000 paise. Workers and queue used the frozen model; fraud did not request ML. All numbers below are observed measurements, not policy or fixed response fields.

| Metric | First run | Latest run |
|---|---:|---:|
| Unique workflows completed | 180 / 180 | 180 / 180 |
| Terminal job failures during healthy load | 0 | 0 |
| Total wall elapsed (first submit → all completed) | 17.74 s | 13.54 s |
| Observed completed jobs/sec | 10.15 | 13.29 |
| Client POST p95 | 399.66 ms | 487.85 ms |
| Backend POST p95 | 179.02 ms | 202.12 ms |
| ML request p95 | 1,071.95 ms | 872.06 ms |
| Initial queue wait p95 | 13,980.70 ms | 10,455.30 ms |
| Completed workflow p95 | 14,825.40 ms | 10,725.00 ms |
| ML inference samples | 144 | 144 |
| Unique budget reservations | 125 | 125 |
| Simulated daily budget spent | 100,000 / 100,000 paise | 100,000 / 100,000 paise |
| Confirmed actual revenue recovered | 0 | 0 |
| API telemetry drops during load | 0 | 0 |

Both runs successfully accounted for all unique audit and workflow rows; no overspending or actual recovery claims. Backend POST sample count was 181 due to the extra idempotent replay. Client latency sampled the 180 unique submissions; client percentiles use nearest rank, server and durable percentiles use PostgreSQL continuous percentile. Worker heartbeats reported two independent processes with zero reported drops when load measurements were captured. The two runs are reproducibility checks, not a controlled before/after optimization claim. Hardware, model serialization, client load and timing affect the results.

## Actual outage and diagnostics acceptance
| Scenario | Observed result |
|---|---|
| Initial Redis unavailable, zero workers | Degraded; PostgreSQL snapshot still visible; broker values unknown |
| Authenticated operations route | 200 snapshot; unauthenticated rejected; unsupported time window rejected |
| Real ML health changed to HTTP 503 through loopback failure proxy | Unavailable, measured failed calls, shared breaker open events |
| Healthy ML restored | Breaker closure and healthy snapshot restored |
| Actual native Redis stopped/restarted | Unavailable broker, unknown broker counts, durable metrics remained; new admission completed on restoration |
| Worker SIGKILL | Stale after heartbeat threshold |
| Graceful worker shutdown | Stopped state; zero active workers causes degraded health |
| Actual disposable PostgreSQL cluster stopped | API still returned partial snapshot; database data unknown while Redis/ML independent checks remained ready |
| PostgreSQL restarted | Durable snapshot recovered |
| Request correlation | Unique server response ID matched a persisted telemetry event with original workflow ID |

Fault-injection suite is separate from the healthy-load counts. Intentional failures after the load test were verified and not included in the healthy workload completion statistics. Both native Stage 5 runs passed these actual service checks.

## Regression checks
- Backend **106/106** automated tests.
- Dashboard **14/14** automated tests.
- Python ML **104/104** automated tests.
- Total **224/224**, separate from native service integration gates.
- TypeScript typecheck, Prisma schema validation and dashboard build passed. Vite reports a large JavaScript bundle warning (~610 kB uncompressed); Python reports one dependency deprecation warning. Neither failed a check.
- Stage 1 actual PostgreSQL, Stage 2 actual Redis/ML (Prisma fixture), Stage 3 actual multi-worker budget/concurrency, and Stage 4 actual fault-injection + populated migration checks all passed again. Stage 3 repeated 144 audits, 125 reservations, 100,000/100,000 paise and 18 budget deferrals.
- Test suites cover normalized/redacted event fields, route identity, probe deadline, worker liveness, operations fields and unavailable/auth states, plus prior simulation behavior.
- Prior Phase 1 model SHA-256: `67e5d59165f1e1c6658dc1f4a5e833ddd8f6426cf1880fdafbe2149b9cee529e`. Previous ML artifacts, datasets, 10 notebooks and prior reports were compared byte-for-byte with Stage 4; no retraining, model changes or improved accuracy invented.

## Important limitations and deliberate choices
- This is an instrumented **local synthetic prototype**. No production traffic, real payment execution, actual recovered revenue, production service-level promises or external telemetry platform claimed.
- Structured events are bounded and best effort. Database outage or process crash can drop samples; worker heartbeat and API drop counters are not a guarantee that a sample was retained after crash. There is no Prometheus/Grafana/central collector, distributed tracing backend, log rotation or alert paging in this stage. The monitoring tab is a self-contained authenticated dashboard with direct probes and persisted samples.
- HTTP latency probes have a bounded response deadline; an underlying Prisma query that outlives the deadline may continue until its own driver timeout. Snapshot requests are coalesced/cached briefly. Long-running database/network partition conditions and large telemetry table scaling are not proven.
- Worker liveness is heartbeat-based, not proof every processing thread is healthy; queue reconciliation freshness is an additional signal. The UI returns at most 50 most recent heartbeat rows, exact active count from DB, and telemetry windows 15/60 minutes. Health is point-in-time, no guaranteed SLA. Broker counts are volatile and distinct from durable workflows.
- The PostgreSQL outage exercise validates monitoring availability and recovery of the metrics snapshot. It stops the disposable DB after load and workers have stopped; it is not evidence of successful business processing throughout a full database outage.
- The load tests are short, single-host, with a synthetic mix and capped budget. They do not establish production throughput, scalability limits, or revenue lift. No long-duration soak or production stress testing. Model predictions and confirmed receipts remain distinct.
- UI component tests and production build passed; no manual screenshot-based browser review performed here.
- Native tests may leave TCP TIME_WAIT after stopping the disposable PostgreSQL cluster. Sequential historical runners now use SO_REUSEADDR on their preflight socket, which still refuses a running listener; they never stop other DBs. Stage 5 integration has real DB stop/start checked by the runner's explicit disposable identity.

## Reproduce
From `ml-service` with the locked Node dependencies installed and ML Python environment active:
```bash
python -m src.verify_operations_load --postgres-bin-dir /path/to/postgresql/bin --redis-binary /path/to/redis-server
```
This test starts its own disposable cluster at free loopback port 55432, native Redis, actual FastAPI, workers and loopback fault proxy, runs the load test and stops all temporary services. Requires non-root PostgreSQL user. Never use real data, existing clusters or external credentials.
The two raw measured JSON results and actual output logs are in `ml-service/reports/phase2_stage5/`.

## Recommended next stage
Phase 2 Stage 6: security and local deployment readiness — tighten simulation boundaries, validation, rate limiting/access checks, secrets/configuration handling and reproducible end-to-end verification without live payments.
