# Local setup and verification

This guide runs the synthetic model and recovery workflow offline on a disposable database. No real payments, customers or external credentials.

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

On Windows PowerShell you can run the virtual environment's interpreter directly (no activation needed):

```powershell
cd ml-service
py -3.12 -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8001
```

For a Windows or cross-platform startup, the frozen v1 model uses the native XGBoost UBJ estimator and separately saved fitted preprocessing/calibration components. This avoids deserializing the original XGBoost memory snapshot while retaining its integrity lock and prediction behavior. See [model portability](MODEL_PORTABILITY.md). Confirm `GET http://127.0.0.1:8001/health` reports `status: ready` before starting the remaining services.

Terminal 2 — durable worker, from repository root:

```bash
npm run worker:simulation
```

Terminal 3 — API and built dashboard, from repository root:

```bash
npm run api
```

Alternatively, start only `npm run api:combined` instead of the two separate Node terminals. Do not run the combined worker alongside a separate worker unless intentionally testing multi-worker behavior.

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
python -m src.phase2_stage7_model_verify --portable
python -m src.phase2_stage6_verify --postgres-bin-dir /path/to/postgresql/bin --redis-binary /path/to/redis-server --dashboard-e2e
```

Native verifier starts only a disposable fresh local cluster, Redis, FastAPI, API and background worker. Dashboard integration uses actual localhost HTTP with a React DOM test environment; it is not Chromium visual QA. For historical reliability gates, run `src.phase2_stage2_verify --redis-binary ...` and `src.phase2_stage3_verify`, `src.phase2_stage4_verify`, `src.phase2_stage5_verify` (each with PostgreSQL/Redis binaries). Set `SIMULATION_TEST_REPORT_DIR` to an isolated folder for each rerun so recorded stage evidence is not overwritten. The Stage 3 runner also checks Stage 1 against a fresh database.

