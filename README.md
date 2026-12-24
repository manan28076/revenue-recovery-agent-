# Revenue Recovery Model

**Synthetic ML decision system for payment-failure recovery.** It does not charge, contact customers, create payment links, or recover real funds.

The project combines a frozen XGBoost + Platt probability estimator, expected-net-value action selection, a PostgreSQL durable workflow, Redis/BullMQ worker coordination, and a React dashboard. Phase 1 trained and evaluated the model; Phase 2 hardened persistence, concurrency, fault tolerance, monitoring, authorization and final verification.

## Verified ML findings

| Evidence | Result |
|---|---:|
| Synthetic labeled examples | 90,000 |
| Standard held-out test rows | 7,440 |
| ROC-AUC | 0.7045 |
| Log loss | 0.5242 |
| Brier score | 0.1739 |
| Fresh synthetic policy events (final replay matched) | 50,000 |
| Standard expected net value lift vs guarded retry | +34.22% |

These results describe synthetic benchmarks only. The reduced-discount scenario's paired interval spans zero; genuine merchant performance is unknown. See [model card](docs/MODEL_CARD.md) and [actual final verification](PHASE_2_FINAL_REPORT.md).

## Recovery console

The redesigned React console offers five connected workspaces: Overview, Audit trail, Human Review, Operations and Model evidence. It uses a restrained light dashboard with a contrasting navigation rail, responsive layouts, readable amount formatting, explicit synthetic status, and accessible controls.

- **Overview:** audited failures, synthetic amount at risk, decision-time expected net value, simulated recoveries, actual funds, virtual budget, outcome distributions and recent decisions.
- **Audit trail / Human Review:** search and filter, ten-record pages, expandable decision reasoning and provenance, synthetic outcome events and reason-required operator overrides. Viewers cannot mutate records.
- **Operations:** dependency probes, worker and job health, retries, latency, circuit state, failures and freshness.
- **Model evidence:** frozen held-out metrics, model artifact provenance and policy benchmark comparisons, clearly separated from changing local reports.
- Reports, audit records and session role are refreshed together every five seconds; a slow request does not overlap with another. Simulator status checks run every 750 ms while a job is active. A failed refresh visibly marks the last successful snapshot stale; rejected access hides the data. This is near-real-time polling, not WebSocket push.

See [frontend redesign verification](FRONTEND_REDESIGN_REPORT.md). No production credentials, real recovery claims or new model assumptions were added.

## Phase 3 — MLOps: Stage 1 (explainable AI)

New ML-scored synthetic decisions persist the exact feature-only inference request in their existing immutable probability evidence (no database migration). Expand an audit decision and click **Explain prediction** to request exact XGBoost TreeSHAP from the same locked local model. The response is validated against all original candidate probabilities, model release and additive raw margins. Select any originally eligible action to inspect the signed feature bars. Unscored or earlier decisions without a snapshot show an explicit unavailable message, not a guessed explanation. Explanations are read-only and on demand, independent of action selection, virtual budgets and worker completion.

The feature contributions are sums over transformed columns in **uncalibrated log-odds**, not percentage-point changes or causal effects. The Platt-calibrated probability is shown separately. Global attribution for a fixed 1,024-row synthetic validation sample, with verified additive reconstruction, is in `ml-service/reports/phase3_stage1/global_explanation.json` and the executed `11_phase3_stage1_model_explainability.ipynb` notebook. See [Phase 3 Stage 1 report](PHASE_3_STAGE1_REPORT.md).

## System architecture

```mermaid
flowchart LR
  UI[React dashboard] --> A[Express API]
  A --> P[(PostgreSQL durable workflow)]
  P --> W[Reconciler / fenced worker]
  W <--> R[(Redis / BullMQ)]
  W --> M[FastAPI locked model]
  M --> E[ENV policy + virtual budget]
  E --> P
  P --> A
```

Read [architecture and API](docs/ARCHITECTURE.md) for details, including idempotency and failure semantics.

## Optional hosted demo

An isolated, opt-in Render/Vercel deployment configuration is provided in [hosted demo guidance](docs/CLOUD_DEMO_DEPLOYMENT.md). The local setup remains the default; cloud verification is pending. No production payment processing is supported.

## Fresh local setup

Requirements: Node.js 22.12+ (22.x) or 24+ with npm, Python 3.12, local PostgreSQL 16 and Redis 7.2 (the provided Compose file is an optional way to start those two services). Use a **fresh disposable local simulation database**, never an existing production or financial database.

From the repository root:

```bash
npm ci
npm --prefix dashboard ci
npm run local:setup
npm run local:check
docker compose up -d postgres redis
npm run db:migrate
npm run verify:db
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

For a Windows or cross-platform startup, the frozen v1 model uses the native XGBoost UBJ estimator and separately saved fitted preprocessing/calibration components. This avoids deserializing the original XGBoost memory snapshot while retaining its integrity lock and prediction behavior. See [model portability](docs/MODEL_PORTABILITY.md). Confirm `GET http://127.0.0.1:8001/health` reports `status: ready` before starting the remaining services.

Terminal 2 — durable worker, from repository root:

```bash
npm run worker:simulation
```

Terminal 3 — API and built dashboard, from repository root:

```bash
npm run api
```

Open **http://127.0.0.1:4000**. Enter either the operator token (simulation admissions, outcome/override actions and views) or the viewer token (read-only views) from the local .env in the access-token form. No token is built into the web assets. Disconnect clears the session token; the browser's session storage is readable by scripts on the same origin, so this is a local demo credential design, not a production identity provider. Dev-only UI: `npm --prefix dashboard run dev` proxies relative API requests to loopback port 4000.


## What to try

1. Connect with the operator token from the locally generated .env.
2. Select a failure scenario, submit a synthetic recovery job and follow the queued/processing/completed status.
3. Inspect audit details, model version, predicted probability, selected action and expected net value.
4. Use a synthetic override with a reason; verify the separate history and simulated outcome. Actual funds recovered remains zero.
5. Open Operations for real local worker, broker, database and ML health and measured latency.
6. Connect with the viewer token: inspect the same evidence without write privileges.
7. Overview shows the immutable held-out and policy-benchmark evidence separately from local simulated outcomes.

## Verification

From the repo root after installing Node and dashboard dependencies:

```bash
npm test
npx tsc --noEmit
npm --prefix dashboard test
npm --prefix dashboard run build
```

From the activated Python 3.12 environment in ml-service:

```bash
python -m pytest -q
python -m src.phase2_stage7_model_verify
python -m src.phase2_stage6_verify --postgres-bin-dir /path/to/postgresql/bin --redis-binary /path/to/redis-server --dashboard-e2e
```

Native verifier starts only a disposable fresh local cluster, Redis, FastAPI, API and background worker. Dashboard integration uses actual localhost HTTP with a React DOM test environment; it is not Chromium visual QA. For historical reliability gates, run `src.phase2_stage2_verify --redis-binary ...` and `src.phase2_stage3_verify`, `src.phase2_stage4_verify`, `src.phase2_stage5_verify` (each with PostgreSQL/Redis binaries). Set `SIMULATION_TEST_REPORT_DIR` to an isolated folder for each rerun so recorded stage evidence is not overwritten. The Stage 3 runner also checks Stage 1 against a fresh database.

## Project layout

- `backend/`: Express API, probability client, policy, PostgreSQL transactions, BullMQ workers, security, telemetry and tests.
- `dashboard/`: React UI, actual HTTP client, unit and native DOM acceptance tests.
- `ml-service/app/`: local FastAPI model contract.
- `ml-service/src/`: data generation, preprocessing, training, calibration, holdout/policy evaluation and verification.
- `ml-service/notebooks/`: ten executed notebooks; historical evidence with reproducible code.
- `ml-service/data/`, `artifacts/`, `reports/`: frozen synthetic data, trusted model files and measured evidence.
- `prisma/migrations/`: versioned PostgreSQL migrations.
- `docs/`: architecture, model card and resume/interview guide.

## Limitations
Synthetic prototype only. No real merchant data or payments; hosted configuration supplied but not yet live-verified, production multi-tenant auth/TLS, distributed limiter, browser visual audit, or external validation. Ordinary commands use synthetic local runtime; original buildathon sources and historical reports are preserved but legacy live-integration commands are not supported. See the [final report](PHASE_2_FINAL_REPORT.md) for measured tests and what remains unverified.

## History and interview
[Phase 1 final report](PHASE_1_FINAL_REPORT.md) · [Phase 2 final report](PHASE_2_FINAL_REPORT.md) · [Stage 6 historical README](docs/STAGE6_README_HISTORY.md) · [Resume and interview guide](docs/RESUME_AND_INTERVIEW.md)
