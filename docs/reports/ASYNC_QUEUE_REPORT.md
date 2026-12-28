# Revenue Recovery Model — Phase 2, Stage 2
**23 December 2026 | Redis + BullMQ asynchronous simulation | Real Redis acceptance passed; real PostgreSQL gate remains deferred**

## Architecture and implementation

```mermaid
flowchart LR
    A[Dashboard] -->|POST event| B[Express API]
    B -->|Validate and generate synthetic context| C[Redis / BullMQ queue]
    B -->|202 + stable job ID| A
    C --> D[Separate simulation worker]
    D --> E[Locked FastAPI ML model]
    E --> F[Existing ENV and safety policy]
    F --> G[Atomic simulation event + audit persistence]
    D -->|job state / result| C
    A -->|GET job state| B
```

- Installed and locked **BullMQ 5.81.6 and ioredis 5.11.1** using npm; package-lock.json includes their dependencies. Real Redis 7.2.11 was built from official source in temporary scratch after matching the published SHA-256. The executable and installation scratch are not shipped.
- Authenticated `POST /api/simulation-jobs` validates a strictly synthetic scenario, freezes the generated transaction context and enqueues a versioned job using its server-generated simulation UUID. It returns HTTP 202, job ID, transaction ID and status URL; no prediction or persistence is performed in that request.
- Authenticated `GET /api/simulation-jobs/:id` reads genuine BullMQ waiting/active/completed/failed state, exposed as queued/processing/completed/failed. Completed includes the generated simulation decision after persistence succeeds; failure message does not expose worker internals. Malformed ID returns 400 and missing/expired job returns 404.
- Dedicated entrypoint `npm run worker:simulation`: real BullMQ Worker with the same queue name, one job at a time (concurrency 1); validates job version, name, ID and all synthetic fields before invoking the existing shared classifier, ML provider, ENV policy and Stage 1 transaction helper. No external action. The shared pipeline reads matching existing stored audits before inference, protects committed snapshot on job replay, and handles a unique-constraint race by re-reading matching stored context. Distributed exactly-once processing, request-level idempotency keys and multi-worker atomic spend cap remain Stage 3.
- Queue producer uses bounded Redis operations; unavailable broker returns 503. A lost/uncertain acknowledgement exposes the assigned job ID for status checking, never an invented acceptance and no automatic duplicate submission. If disconnection occurs before the client receives even this ID, the client cannot recover it yet; Stage 3 request idempotency is needed. Worker failures are separate BullMQ failed jobs; attempts=1, one stalled redelivery allowed, exponential backoff and circuit-breaker policy are Stage 4. An unavailable model remains an escalated simulation per Phase 1 behavior, not a guessed probability.
- Terminal queue records bounded by age/count (completed 1h/1,000, failed 24h/1,000; lazy cleanup per BullMQ); persisted transaction audit is intended as durable history. Redis AOF + noeviction in local compose; controlled graceful restart tested, not crash durability or production HA.
- React dashboard submits jobs once, polls their real status, refreshes audit only on valid completion, retains current job ID in sessionStorage to resume checks after refresh or unconfirmed acknowledgement, and can clear tracking without cancelling a job. Removed original fake timed status messages and misleading live payment-link wording. Dashboard status panel is available even if reports fail to load.
- Redis restricted to loopback, API listens on loopback, admin auth required on both new routes. Local Redis port and new Compose volumes are isolated. Existing synchronous route is retained for old fixture tests when queue mode is disabled; it returns 409 when queue mode is enabled, preventing bypass. Earlier Stage 1 acceptance runner explicitly disables queue mode.
- The trained model, datasets, Phase 1 metrics, calibration, and all 10 notebooks are unchanged. No real payment attempts, merchant contact or external payment/LLM API calls.

## Actual Redis acceptance
The runner started **actual Redis 7.2.11**, actual Express HTTP, actual BullMQ Queue and Worker, and actual FastAPI running the frozen model. Database delegates were replaced by in-memory Prisma transaction fixtures so this is not PostgreSQL verification. No real payment service was invoked.

| Test | Actual result |
|---|---|
| Queue without worker | Two submissions accepted with 202, both waiting, no ML or database fixture writes |
| Nonblocking single submission | First HTTP submission in the final test run: **12 ms** (one local sample, not a performance SLA) |
| Worker lifecycle | Queued → processing → completed, returned actual model version/hash, fraud safely escalated |
| Worker concurrency | Maximum concurrent processing observed 1 |
| Same job-ID duplicate and application replay | One existing audit reused; no additional fixture writes |
| Worker stopped/restarted | New job remained queued until worker restarted |
| Injected fixture database failure | Job marked failed, no fixture records committed; following job completed |
| Invalid direct Redis payload | Real worker rejected, no writes |
| Redis unavailable | 503 in 904 ms with unconfirmed ID, no synchronous fallback |
| Graceful Redis broker restart | Same queued BullMQ job recovered from AOF after restarting Redis using its same isolated storage |
| Authentication | Unauthenticated submission and status rejected; queue mode blocked synchronous bypass |

Source checksum matches official published hash: `2f9886eca68d30114ad6a01da65631f8007d802fd3e6c9fac711251e6390323d`. Logs: `ml-service/reports/phase2_stage2/redis_acceptance.log`, `redis_server.log`, `redis_acceptance_uvicorn.log`, `redis_source_sha256.log`. Earlier apt attempt failed due to certificate verification; no TLS bypass or system package installation was used. The official source build succeeded later.

## Regression results
- 95 backend tests: 83 prior + 12 new queue/pipeline/router tests.
- 104 Python ML tests unchanged.
- 7 dashboard tests (prior 3 replaced/expanded simulation test from 1 to 5; +4 net).
- **206 automated tests passed**, plus real Redis acceptance and synchronous Stage 1 HTTP fixture regression.
- TypeScript noEmit, Prisma schema validation, dashboard build passed.
- Existing nonblocking warning for dashboard bundle size and pytest plugin; package installation warned about deprecated transitive dependencies (cron-parser v4 and node-abort-controller) and npm install-script approvals. No vulnerability audit claim.
- Actual migrated PostgreSQL, independently launched worker process with PostgreSQL, cross-instance DB races and total daily budget reservation remain unverified. End Phase 2 verification retained as agreed.

## Run the isolation test
Install Node dependencies using the committed lockfile, and install Python 3.12 requirements in ml-service. From project root:

```bash
npm ci
npm test
npm --prefix dashboard ci
npm --prefix dashboard test
npm --prefix dashboard run build
```

From ml-service with the Python environment active:
```bash
python -m src.verify_redis_queue
```
The default starts an isolated Docker Redis on loopback 56379 with a random Compose project name, runs the actual queue/ML acceptance including a graceful broker restart, and removes only the disposable project. Docker is not installed in the execution workspace; native alternative used here:
```bash
python -m src.verify_redis_queue --redis-binary /path/to/redis-server
```
This starts a fresh native Redis on an ephemeral loopback port and scratch storage, restarts it once, and terminates it. No pre-existing database or Redis is reused. No live credentials needed. The actual test does not require PostgreSQL. Stage 1 separate actual PostgreSQL gate is `python -m src.verify_postgres_persistence --postgres`.

## Local simulated application configuration
The updated local `docker-compose.yml` includes PostgreSQL and Redis bound to loopback, with distinct data volumes. Review migrations before use; **only a new empty local simulation database** is suitable for applying the initial migration without reconciliation. Avoid touching a preexisting database. Copy the example environment configuration for local simulation (blank real credentials), choose a local admin secret and set it via the dashboard, enable `SIMULATION_QUEUE_ENABLED=true`, and run the worker and API separately; the local ML FastAPI service must also be running. Run one worker only until Stage 3. No live workflows.

**Stage 2 gate: queue implementation and real local Redis/BullMQ/ML acceptance complete; real PostgreSQL end-to-end verification deferred until Phase 2 is finished.** Do not claim production readiness, real revenue or full distributed concurrency guarantees.
