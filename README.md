# ML-Powered Revenue Recovery Engine

[![CI](https://github.com/manan28076/revenue-recovery-agent-/actions/workflows/ci.yml/badge.svg?branch=deployment-readiness)](https://github.com/manan28076/revenue-recovery-agent-/actions/workflows/ci.yml)

**An explainable decision engine that recommends recovery actions for simulated failed payments.** Instead of always retrying, it estimates the probability of recovery for each eligible action and selects the action with the highest expected net value, subject to safety and virtual-budget constraints.

[Live dashboard](https://revenue-recovery-demo-alpha.vercel.app) · [Recorded walkthrough](https://revenue-recovery-demo-alpha.vercel.app/demo.html) · [Local setup](docs/LOCAL_SETUP.md) · [Model card](docs/MODEL_CARD.md)

The hosted dashboard and operator simulation (including TreeSHAP explanations) were demonstrated on 24 December 2026. Live access requires a demo token; request read-only viewer access from the maintainer. The recorded example below is public and requires no credentials. Free-tier hosting can sleep or expire.

## Architecture

```mermaid
flowchart LR
  UI[React dashboard] --> API[Express API]
  API --> DB[(PostgreSQL)]
  DB --> W[Reconciler / BullMQ worker]
  W <--> R[(Redis)]
  W --> D[Deterministic diagnosis]
  D --> M[FastAPI: XGBoost + Platt calibration]
  M --> E[Expected net value policy]
  E --> DB
  API --> X[On-demand TreeSHAP]
  X --> M
```

The system includes durable admission, idempotency, bounded retries, reconciliation, role-based access, operational telemetry and auditable human overrides. The demo uses deterministic diagnosis and a frozen ML model, not an LLM agent.

## Dashboard

![Actual hosted dashboard showing signed TreeSHAP contributions for a discounted reminder](dashboard/public/demo-explanation.webp)

*Recorded synthetic run: calibrated recovery probability 43.72%; proposed discounted reminder; expected recovery ₹1,485.94, less ₹15 intervention cost = ₹1,470.94 expected net value. The contributions are to raw log-odds, not percentage points or causal effects. These are estimates, not funds recovered.*

## Results

| Frozen synthetic evaluation | Result |
|---|---:|
| Labeled examples | 90,000 |
| Standard held-out test rows | 7,440 |
| ROC-AUC | 0.7045 |
| Log loss | 0.5242 |
| Brier score | 0.1739 |
| Fresh synthetic policy events | 50,000 |
| Standard expected net value lift vs guarded retry | +34.22% |

The policy benchmark uses synthetic outcomes, not real merchant results; the reduced-discount scenario's paired interval spans zero. See the [model card](docs/MODEL_CARD.md) and [final verification](docs/reports/BACKEND_INTEGRATION_REPORT.md).

## Run locally

Requires Node.js 22.12+ or 24+, Python 3.12, PostgreSQL 16 and Redis 7.2 (Docker Compose is optional). Use only a fresh disposable database.

```bash
npm ci
npm --prefix dashboard ci
npm run local:setup
docker compose up -d --wait postgres redis
npm run db:migrate
npm --prefix dashboard run build
```

Then start the ML service and combined API/worker in separate terminals:

```bash
# Terminal 1 (from repo root; POSIX shell)
cd ml-service
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --host 127.0.0.1 --port 8001
```

```bash
# Terminal 2 (from repo root)
npm run api:combined
```

Open http://127.0.0.1:4000 and use the locally generated operator or viewer token from `.env`. Never commit or publish access tokens. Windows instructions, full verification commands and optional separate worker startup are in [local setup](docs/LOCAL_SETUP.md).

## Verification and limitations

CI runs backend unit tests, TypeScript, dashboard tests/build, PostgreSQL migrations and ORM checks, a live Redis/BullMQ smoke test, Python tests and portable frozen-model verification. The badge reflects actual GitHub workflow status, not a manual assertion.

This is a **synthetic research/demo system**: no real customer data, payment execution, messaging, real funds recovered, or validated merchant uplift. Production multi-tenancy and external validation are outside scope.

[Architecture & API](docs/ARCHITECTURE.md) · [Cloud deployment](docs/CLOUD_DEMO_DEPLOYMENT.md) · [Engineering reports](docs/reports/) · [Resume/interview guide](docs/RESUME_AND_INTERVIEW.md)
