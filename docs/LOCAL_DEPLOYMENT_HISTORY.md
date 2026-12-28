# Phase 2 — Stage 6 (local security and deployment readiness)

**Local synthetic simulation only.** All API data is access-controlled, no external payment or LLM credential is accepted by the supported runnable entrypoints, and the real webhook, payment link and external Q&A routes are disabled. The locked Phase 1 ML model is unchanged. Earlier sections are historical; follow this section for current operation. See [Stage 6 report](reports/LOCAL_SECURITY_REPORT.md).

## Verified architecture

```mermaid
flowchart LR
    D[Local dashboard] --> A[Express API: bearer roles + validation]
    A --> P[(PostgreSQL durable workflow + audit)]
    W[Durable worker] --> P
    W --> R[(Redis / BullMQ broker)]
    W --> M[Local FastAPI: locked XGBoost + Platt]
    W --> E[Expected-net-value decision]
    E --> P
    A --> D
```

The latest regression completed **180/180** synthetic workflows with no terminal failures, exactly 100,000 paise of reserved simulation budget, and zero actual recovered funds. Local tests: 111 backend, 104 Python, 17 frontend; 65 native acceptance checks. Results are measured in a disposable environment, not production claims.

## Fresh local setup

Requirements: Node.js 22+ with npm, Python 3.12, local PostgreSQL 16 and Redis 7.2 (the provided Compose file is an optional way to start those two services). Use a **fresh disposable local simulation database**, never an existing production or financial database.

From the repository root:

```bash
npm ci
npm --prefix dashboard ci
npm run local:setup
npm run local:check
docker compose up -d postgres redis
npx prisma migrate deploy
npm --prefix dashboard run build
```

`local:setup` creates a new .env with random, separate operator and viewer tokens; it never overwrites an existing file. Do not commit .env. Review the database URL and Redis port before starting, and wait for both services to be healthy before migrating. If Docker is unavailable, install PostgreSQL and Redis locally, create the dedicated development database and adjust the loopback URLs in .env. No real payment or LLM credentials belong in .env.

Open three terminals (the following paths assume a POSIX shell; on Windows activate the virtual environment with its Scripts directory).

Terminal 1 — local ML API:

```bash
cd ml-service
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --host 127.0.0.1 --port 8001
```

Terminal 2 — durable worker, from repository root:

```bash
npm run worker:simulation
```

Terminal 3 — API and built dashboard, from repository root:

```bash
npm run api
```

Open **http://127.0.0.1:4000**. Enter either the operator token (simulation admissions, outcome/override actions and views) or the viewer token (read-only views) from the local .env in the access-token form. No token is built into the web assets. Disconnect clears the session token; the browser's session storage is readable by scripts on the same origin, so this is a local demo credential design, not a production identity provider. Dev-only UI: `npm --prefix dashboard run dev` proxies relative API requests to loopback port 4000.

### Security boundaries

- Local-only API binding, PostgreSQL/Redis/ML URL validation and explicit loopback CORS origins. The normal runnable entrypoints reject legacy fixture mode and external credentials. No cloud port exposure, actual payment events, live credentials, customer contact or real recovered funds.
- Bearer credentials: operator and optional distinct viewer, SHA-256 digest comparisons using constant-time comparison. Protected API reads and writes; viewer cannot mutate even by direct HTTP request. Rate limits are **process-local** fixed-window counters, configurable via .env; defaults 12,000 requests/60 seconds per role, 600 operator mutations/60 seconds, 30 anonymous rejected attempts/60 seconds. Local network and OS access remain trust boundaries. No per-person accounts, OAuth/SSO, TLS or distributed rate limiting.
- Exact JSON request shapes, 16 KiB JSON body limit, method/media-type checks, sanitized server errors, no-store and CSP/security headers. Synthetic IDs only for overrides and outcome transitions. Reads filter simulation records. The legacy direct real webhook receives 410.
- The built dashboard is served on the same local origin; no external font CDN, no browser-side API key or token defaults.

### Verification

From the repository root:

```bash
npm test
npx tsc --noEmit
npm --prefix dashboard test
npm --prefix dashboard run build
```

From `ml-service`, in the virtual environment:

```bash
python -m pytest -q
python -m src.verify_local_security --postgres-bin-dir /path/to/postgresql/bin --redis-binary /path/to/redis-server
```

The native acceptance creates its own disposable fresh PostgreSQL and Redis processes on free loopback ports, runs migrations, starts the actual ML API, a separate API CLI and a separate worker, verifies access boundaries and a real synthetic workflow, and cleans up. It uses new random test tokens; no live credentials or existing data. Evidence is written under `ml-service/reports/phase2_stage6/`. Compose is an optional local setup, not a cloud deployment; the native acceptance is the runtime verification.

---

# Phase 2 — Stage 5 (observability and monitored load)

**Synthetic local prototype only.** Stage 5 adds measured operational visibility to the v3 durable queue; it does not change the trained model or execute payments. Read [Stage 5 report](reports/OBSERVABILITY_AND_LOAD_REPORT.md) for the observed load test and fault checks.

## Operations tab
With the local simulation API, Redis, PostgreSQL, FastAPI and `npm run worker:simulation` running, open the dashboard and select **Operations**. Enter the local simulation admin secret. The tab is independent of the recovery report, and polls an authenticated endpoint every five seconds:

- `GET /api/operations?minutes=15` (or `60`) reports the real dependency probes, worker heartbeats and last reconciliation status, durable workflow counts/oldest due age, volatile BullMQ broker counts, recent observed HTTP / ML / attempt latency including median and p95, durable queue wait and completed-workflow latency, attempt outcomes and breaker events.
- Degraded results are partial: unavailable PostgreSQL => unknown durable data; unavailable Redis => unknown broker counts, never fabricated zero. A locked-model identity mismatch is explicitly identified. At least one active, recently successful reconciler, ready dependencies, enabled queue and closed circuit are required for healthy status. Heartbeats are recorded approximately every 2 seconds and become stale after 10 seconds; graceful shutdown is marked stopped.
- Server-generated `X-Request-Id` correlates a normalized API operation with the admitted synthetic workflow ID, which also appears in worker and ML event logs. Structured JSON events exclude raw URLs, request bodies, headers, auth tokens, model inputs and raw exception strings. The observability endpoint excludes its own polling from operational request metrics.
- HTTP/ML/attempt/circuit event samples use a bounded **best effort** asynchronous buffer (2,048 pending, batches of 100 every 500 ms); dropped samples are counted and logged, not permitted to block recovery. Job and budget state comes from PostgreSQL durable tables, not these events. Old telemetry/heartbeats are pruned in bounded batches after seven days during active writes. This is not a centralized zero-loss logging system.
- All retained job counts are distinct from the 15/60-minute latency/activity window. ML latency is worker-observed inference-request round trip, not just model CPU time; no ML sample for hard-rule cases. Queue wait is admission to first claim; completed-workflow latency is admission to terminal success. p95 uses PostgreSQL continuous percentile; no samples display as unknown.

## Reproduce actual service gate and load test
With dependencies installed from lockfiles and the ML virtual environment active, run from `ml-service`:

```bash
python -m src.verify_operations_load --postgres-bin-dir /path/to/postgresql/bin --redis-binary /path/to/redis-server
```

The verifier creates a new isolated local PostgreSQL cluster (requires free loopback port 55432), fresh Redis, FastAPI locked model and two independent workers. It submits 180 deterministic synthetic scenarios with 16 concurrent submitters, measures client admission and durable workflow durations, compares the actual ledger against cap, checks telemetry correlation and deliberately exercises local service outages/restoration. The PostgreSQL shutdown test applies only to the runner's disposable cluster. Never point it at an existing database. The observed load metrics JSON and acceptance logs are in `ml-service/reports/phase2_stage5/`. Results vary by hardware and concurrency and are not real revenue or production capacity claims.

Historical Stage 1–4 fixture gates remain available. No live credentials or real payment/merchant integrations are part of these local checks.

---

# Phase 2 — Stage 4 (fault tolerance and durable job recovery)

**Synthetic local prototype only.** Stage 4 supersedes the Stage 3 queue/retry limitations described in the historical sections. Normal application requests now create the PostgreSQL admission and workflow in one transaction; Redis is a disposable delivery mechanism, not the source of retry or terminal state. See [Stage 4 report](reports/FAULT_RECOVERY_REPORT.md).

## Local worker and API
Use the example simulation environment, installed locked dependencies and local migration history. Start the local ML service, API and `npm run worker:simulation`. The worker uses queue namespace `recovery-simulation-v3`. Existing v2 queued jobs are not compatible. Never use live credentials or real payment services. On migration, historical committed requests are marked completed; historical unresolved requests are flagged terminal `legacy_unresolved` for review rather than automatically given a new attempt allowance.

- `POST /api/simulation-jobs`: durable admission, returns HTTP 202 even if Redis is offline; identical key reuses original workflow. Terminal repeat returns HTTP 200.
- `GET /api/simulation-jobs/:id`: durable state, attempt count, attempt history and next eligible retry timestamp. `GET /api/simulation-jobs/failed`: last 100 terminal failed jobs. `GET /api/simulation-jobs/health`: shared ML breaker and state counts. All require the simulation admin credential. Dashboard exposes retry state and failed-job history.
- A bounded, periodic reconciliation loop in each worker scans due workflows and expired leases. Stable per-attempt BullMQ wakeup IDs deduplicate repeated publication. PostgreSQL locks, tokens and lease checks prevent a superseded worker from committing; event, simulated cost, audit, attempt and completion commit atomically.
- The admission policy allows four total attempts. Transient ML transport/HTTP 408, 429, 5xx and transient database processing errors retry using capped exponential delay. Circuit-open attempts also consume an attempt, with delay extended to the breaker window. Permanent invalid ML responses stop immediately. Exhaustion stores a durable failed/dead-letter status; no automatic replay of terminal failures.
- The PostgreSQL ML circuit opens after the configurable consecutive failure threshold, allows one shared half-open probe after cooldown, and closes on success. Generation and probe tokens prevent stale responses from changing a newer breaker generation.
- Environment knobs: `SIMULATION_BACKOFF_BASE_MS`, `SIMULATION_BACKOFF_CAP_MS`, `SIMULATION_JOB_LEASE_MS`, `SIMULATION_RECONCILE_MS`, `SIMULATION_CIRCUIT_THRESHOLD`, `SIMULATION_CIRCUIT_COOLDOWN_MS`, `SIMULATION_CIRCUIT_PROBE_MS`, and `SIMULATION_WORKER_CONCURRENCY`. Use consistent settings across workers. ML and broker remain loopback-only for this stage; service deadlines and leases are validated.

## Reproduce
From `ml-service` with the Python environment active and locked Node dependencies installed:
```bash
python -m src.verify_fault_recovery --postgres-bin-dir /path/to/postgresql/bin --redis-binary /path/to/redis-server
```
The native verifier starts an isolated temporary PostgreSQL cluster (free loopback port 55432), a real FastAPI model, a loopback fault proxy, Redis, and separate worker processes. It deliberately stops disposable brokers and workers, injects synthetic failures, checks state from PostgreSQL and removes temporary services. It also tests a populated Stage 3 migration. Never point these tests at existing data. Stage 3 and Stage 2 regression runners are retained explicitly as historical fixture modes.

No model retraining or changed evaluation results; all original ML artifacts and notebooks remain unchanged. Exactly-once *delivery or inference* is not claimed; exactly one committed simulated decision and reservation per admission is the tested invariant.

---

# Phase 2 — Stage 3 (durable idempotency and concurrent budget reservations)

**Local synthetic recovery only.** Stage 3 supersedes the single-worker limitations and pending PostgreSQL verification described in the historical sections below. Actual PostgreSQL 16.11, Redis 7.2.11, Express, BullMQ, and the frozen FastAPI model were tested together on disposable loopback services. See [Stage 3 report](reports/IDEMPOTENCY_AND_BUDGET_REPORT.md).

- POST `/api/simulation-jobs` requires a lowercase UUID v4 `Idempotency-Key`. Same key and normalized input reuse the original synthetic event and job ID; changed input returns 409. The dashboard saves the key and input before sending, then retries the same intent after an ambiguous response.
- The PostgreSQL request row is the durable admission record. The worker validates the entire event against it. A committed audit is returned from PostgreSQL even if the Redis job has expired.
- The unique payment event insert, UTC daily budget counter, final audit, and per-event reservation commit in one database transaction. Concurrent workers can run with `SIMULATION_WORKER_CONCURRENCY=1` through `8` per process. Redis does not authorize spending. The fixed simulation policy cap is ₹1,000/day; actual balances or payment actions are never used.
- The default queue namespace is now `recovery-simulation-v2`. Do not process old v1 queue entries with the v2 worker. Review outstanding historical simulations before adopting the new namespace. Use a new empty local database for testing. The migration backfills prior recorded simulated costs; any incompatible history fails migration rather than silently exceeding policy.
- To reproduce actual Stage 1 and Stage 3 tests with native executables, install dependencies from the lockfiles, activate the ML virtual environment and run from `ml-service`:

```bash
python -m src.verify_idempotency_budget --postgres-bin-dir /path/to/postgresql/bin --redis-binary /path/to/redis-server
```

The runner starts an isolated temporary PostgreSQL cluster (localhost port 55432), Redis process and ML service, applies migrations into two new disposable databases and stops services afterward. Requires a non-root PostgreSQL user and a free port; do not use an existing database. The previous Stage 2 acceptance runner remains the Redis-only fixture regression. Automatic retries/backoff/circuit breaker and an automatic re-publisher for interrupted admissions are not yet implemented. The dashboard can explicitly retry the same submission. No live payment interaction.

---

# Phase 2 — Stage 2 (Redis + BullMQ background jobs)

**Real Redis/BullMQ acceptance passed. PostgreSQL acceptance remains pending until the end of Phase 2.** See [Stage 2 report](reports/ASYNC_QUEUE_REPORT.md) for real results, limitations and reproducibility. Simulation only; no live payments, links, merchant contact or external integrations.

The dashboard submits a synthetic event to `POST /api/simulation-jobs`, receives HTTP 202, then polls `GET /api/simulation-jobs/:id` until a worker completes or fails. The worker reuses the frozen ML model and Stage 1 transactional persistence. Redis uses append-only persistence; a graceful broker restart preserved queued work in the actual isolation test. One worker instance only until cross-instance budget reservation is implemented.

For the isolated actual Redis/ML test (no PostgreSQL required), from ml-service with the Python virtual environment active:

```bash
python -m src.verify_redis_queue
# Or use a local redis-server executable
python -m src.verify_redis_queue --redis-binary /path/to/redis-server
```

The first uses Docker and the ephemeral Compose acceptance configuration; the second starts a dedicated local Redis process. This checkpoint's actual native Redis acceptance passed; PostgreSQL delegates were fixtures. Prior Phase 1 model and all ML evidence are unchanged.

For later local app verification, the updated Compose file binds development PostgreSQL and Redis to loopback. Install from the existing npm lockfiles, use the example local simulation environment and start the local FastAPI service. Use a new empty database and review migration history before provisioning; never apply baseline to an existing database without reconciliation. Start `npm run api` and (in another terminal) `npm run worker:simulation`; the dashboard polls queue status. Ensure queue mode is explicitly enabled and only one worker runs until Stage 3. This full PostgreSQL app startup remains unverified. Use no real payment credentials.

---

# Phase 2 — Stage 1 (database reliability)

**Implementation and fixture verification complete; real PostgreSQL acceptance pending.** Read [the Stage 1 report](reports/DATABASE_PERSISTENCE_REPORT.md). This checkpoint preserves the frozen Phase 1 model and uses simulation only.

The local simulation route persists event and audit in one transaction; outcomes and overrides use version-checked writes, and override history commits with the mutation. Migrations introduce database-side integrity safeguards; real SQL execution has not been verified in this environment.

With Node dependencies installed and the ml-service Python environment active, run from ml-service:

```bash
python -m src.verify_postgres_persistence
python -m src.verify_postgres_persistence --postgres
```

The first verifies real loopback HTTP using in-memory Prisma fixtures. The second requires Docker Compose and uses only a fresh disposable PostgreSQL database, bound to loopback port 55432. Do not target an existing database with these migrations. No live payment activity. Stage 1 remains open until the actual PostgreSQL acceptance passes.

---

# Phase 1 complete — Stage 7 (offline simulation)

**Local synthetic simulation only.** This final checkpoint connects the locked trained XGBoost + Platt probability model to the existing Node/Express expected-net-value strategy. It does not create payment links, contact customers, process charges or establish actual revenue uplift. The original hackathon README below is historical; its old live-test-link commands, heuristic metrics and outcome-dependent probability behavior do not describe the new ML simulation. Do not run the old real-data seeding or live-payment workflows as part of this checkpoint.

## Verified local integration

From the project root, install the Node dependencies and generate Prisma client as usual. In `ml-service`, create a Python 3.12 virtual environment and install `requirements.txt`. Run the self-contained smoke with the virtual environment activated:

```bash
cd ml-service
python -m src.legacy_integration_smoke
```

This starts the actual FastAPI service on loopback, drives the actual Node/Express HTTP endpoints, substitutes an in-memory Prisma fixture, checks model probability/economic decision/audit consistency, verifies simulated outcome transitions and fail-closed behavior, then stops its local servers. No database, real credentials or external APIs are required. It is not a real PostgreSQL integration test.

To run only the local model API:

```bash
cd ml-service
python -m uvicorn app.main:app --host 127.0.0.1 --port 8001
```

The backend defaults to that local address and 2500 ms inference deadline. It verifies version, artifact hash, action economics, complete action set and valid probabilities. See `ml-service/README.md` Stage 6 for API and constraints. For optional development DB setup, review `prisma/manual/prediction_snapshot.sql` against a disposable local DB before any schema change; migration was not executed here. The dashboard requires a local admin secret for mutating simulation actions, and displays ML provenance or unavailable/legacy probability. Do not supply live payment credentials. Legacy heuristic remains only as explicit offline comparison, not failover.

## Final evaluation and evidence

All seven stages are complete within the **offline simulation scope**. Read [the final report](reports/ML_MODEL_TRAINING_REPORT.md) and [the stage history](reports/ML_MODEL_DEVELOPMENT_HISTORY.md).

- Frozen XGBoost + Platt: ROC-AUC 0.7045, log loss 0.5242, Brier 0.1739 on 7,440 synthetic unseen-customer test rows.
- 50,000 fresh synthetic policy events across five scenarios: standard capped expected net value +34.22% vs guarded retry and +13.38% vs legacy heuristic. These are model-based expectations, not actual recovered revenue. Reduced discount response yields a paired simulated difference interval vs retry spanning zero.
- 104 Python, 71 Node and 3 dashboard tests passed; actual local HTTP integration, TypeScript check, Prisma schema validation, and dashboard build passed.
- Warm single-context local inference p95 34.43 ms; 32-context batch p95 33.67 ms. No production latency claim.

From ml-service with the Python virtual environment activated:

```bash
python -m src.benchmark_recovery_policy
python -m src.benchmark_inference_latency
python -m src.build_benchmark_notebooks --in-process
```

These scripts generate or display the recorded policy and latency evidence. The historic Monte Carlo script below is superseded by this benchmark. No live database migration was performed; budget cap is estimated within one batch, not a cross-instance atomic reservation. No exactly-once external operations or production safety claims.

---

## Original buildathon implementation

The earlier live-demo instructions, heuristic metrics, vendor SDK claims and real-link examples are retired. The source history and earlier checkpoints retain the original buildathon design for historical review; the implementation supported by this README is the synthetic local ML workflow above.

**Author:** Manan — Razorpay Buildathon (Track 3: AI Revenue Recovery).
