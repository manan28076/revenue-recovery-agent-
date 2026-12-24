# Isolated hosted synthetic demo (Render + Vercel)

This is an opt-in educational demonstration, not a live payment system or
production-ready financial service. The existing local runtime remains the default.
Do not reuse the original service, existing production database, original API
credentials, or the main branch. Do not create paid resources for this demo.
The existing empty render.yaml is deliberately unchanged to avoid automatically
modifying an older Render Blueprint.

## Architecture and free-plan limits

- New Vercel Vite project: static dashboard, user enters a demo operator/viewer
  token. Its one public environment variable is an exact API HTTPS origin, not a secret.
- One new Render Docker web service: Express and the BullMQ reconciler/worker
  share a Node process and connection pool. FastAPI runs in the same container
  on 127.0.0.1:8001. There is no public ML route or service.
- A new Render Postgres and authenticated Render Key Value instance on the same
  region's internal network. PostgreSQL is the durable source of truth;
  Redis loss can be recovered by reconciliation.
- Free web services sleep and cold starts are expected; background jobs resume
  only when the web service is running. Free PostgreSQL expires after 30 days;
  free Key Value is in-memory and can lose queue state. Shared free instance
  hours and build/bandwidth limits apply. This cannot provide an always-on SLA
  or a permanent resume demo on those plans. No keepalive workaround.
  See https://render.com/docs/free and https://render.com/docs/key-value.

## 1. Prepare an isolated branch

Apply and verify this patch on deployment-readiness, not main. Run npm test,
npm run verify:types, npm --prefix dashboard test, npm --prefix dashboard run
build. Audit both projects. Confirm no .env, token, or generated build files are
tracked. Commit and push the dedicated branch only after confirming the existing
Render production and Vercel production deployments still track their old branch.
Docker builds require an amd64 runtime; the configuration uses Debian Bookworm,
Node 24 and Python 3.12 with the frozen native XGBoost artifact. A local Docker
Desktop smoke build uses `docker build -t revenue-recovery-demo-test .` from
repository root. The Dockerfile never contains credentials. The actual Docker
image build was not executable in the code author's environment (no Docker
daemon); it must be verified before claiming the live deployment works.

## 2. Create the two NEW free data resources

In Render, create a Postgres instance named revenue-recovery-demo-db,
database name recovery_demo, user recovery_demo_user, region Oregon (or same
region as the new web service), free instance type. Use PostgreSQL 16 when
available. If a free database already exists or a paid selection is required,
stop; do not delete or upgrade an existing service. In the new database's
Networking section, clear its external IP allowlist to disable public access.
Do not reveal the internal URL or credentials in chat.

Create a new free Key Value instance, e.g. revenue-recovery-demo-redis, same
region, maxmemory policy noeviction. Leave external access disabled, enable
internal authentication on this new instance, then use its authenticated
internal URL exactly as supplied by Render. Both named ACL users and password-only
URLs are accepted; a password and an internal red- hostname are required. Do not change any
existing Key Value service.

## 3. New Vercel project and stable URL

Create a distinct Vercel project from the dashboard directory on the
deployment-readiness revision, with Vite preset, npm ci install, npm run build,
dist output. Confirm that the target is the new project and not the old
production deployment. If using Git, configure the new project's production
branch to deployment-readiness before the intended deployment; never merge main.
The initial UI may be deployed without an API setting to obtain the exact
stable https://<new-project>.vercel.app URL. It won't be functional until the
new Render endpoint is configured. Do not enter a token into the initial
unconnected UI. No real API, database, payment or LLM credentials in Vercel.

## 4. New Render Docker web service

Create a new service named revenue-recovery-demo-api from the same
deployment-readiness branch, root repository directory, Docker runtime,
Dockerfile path ./Dockerfile and Free instance (no paid changes). Region must
match the new data services. Set its health check path to /healthz.
Do not configure the existing revenue-recovery-backend to use this branch.
For a manually controlled preview, leave automatic deploys disabled until
verified. Set these variables privately in the new Render service's environment:

| Key | Value |
|---|---|
| SIMULATION_RUNTIME | render_demo |
| SIMULATION_CLOUD_CONFIRM | isolated_synthetic |
| DATABASE_URL | New recovery_demo database's **internal** URL (do not use legacy database or external URL) |
| SIMULATION_REDIS_URL | New Key Value authenticated **internal** URL |
| SIMULATION_QUEUE_NAME | recovery-cloud-demo-v1 |
| ML_SERVICE_URL | http://127.0.0.1:8001 |
| SIMULATION_QUEUE_ENABLED | true |
| SIMULATION_SERVE_DASHBOARD | false |
| SIMULATION_WORKER_CONCURRENCY | 1 |
| CORS_ORIGIN | Exact stable new Vercel HTTPS origin with no trailing slash |
| ADMIN_API_SECRET | Independently generated random 32-byte hex token |
| VIEWER_API_SECRET | Independently generated different random 32-byte hex token |
| SIMULATION_RATE_REQUESTS | 600 |
| SIMULATION_RATE_MUTATIONS | 30 |
| SIMULATION_RATE_WINDOW_MS | 60000 |
| SIMULATION_RATE_REJECTED | 30 |

Generate each token privately with Node's crypto.randomBytes(32).toString('hex');
never screenshot it or send it in chat. Render sets PORT; default is 10000.
The startup script validates dedicated internal hostnames, exact database/user
names, separate tokens, queue/auth/CORS settings and absence of real external
credentials, then applies the five unchanged SQL migrations only to the new DB.
It starts the loopback-only ML API, verifies the locked model identity, then
starts the co-located Node API/worker. Unexpected child exit stops the container.
Only a small ready status is public at /healthz. All application APIs require a
demo token; viewer mutations, untrusted browser origins and real webhook
processing remain disabled. Internal data transport is restricted to Render's
private network rather than the public internet; the standard internal URLs do
not guarantee TLS. Do not use this design for real payment or private customer
data. Public frontend and API use HTTPS.

## 5. Verify and connect the frontend

Wait for Render logs to show the five migrations, locked model ready and
combined_simulation_ready. Inspect memory metrics (local test peak approximately
385 MiB, not a guarantee for Render's 512 MB free instance). Check the new URL
/healthz returns {"status":"ready"} and unauthenticated /api/session returns 401.
If the instance fails to start or exceeds memory, stop and inspect logs rather
than raising compute plan. Confirm no real payment credentials were configured.

In the new Vercel project set SIMULATION_PUBLIC_API_ORIGIN to the exact new
Render URL (https://<name>.onrender.com, no trailing slash or path). Redeploy
only the new Vercel project. Login with the new viewer token; verify reports
and model evidence are read-only. With the operator token, run one synthetic
simulation, confirm it completes, open its evidence/TreeSHAP explanation and
check actual recovered funds remains zero. Cold start can take about a minute;
wait for readiness rather than resubmitting the same simulation. Do not publish
operator credentials. If any step fails, keep previous deployments unchanged.

## Native verification checkpoint

- Linux Node 24.24.0, TypeScript check and all 127 backend tests passed (includes
  strict hosted-config and HTTP CORS/role checks).
- 28 dashboard tests and local/hosted production builds passed; configured
  public origin is present, and fixture/legacy tokens are not embedded.
- Existing stage 6 native harness extended with --combined: 72 checks passed
  against fresh PostgreSQL 16.16, Redis 7.2.11, locked FastAPI and single Node
  API/worker process, including actual workflow, TreeSHAP, rate limits,
  no real objects, evidence and one HTTP-backed dashboard test. 90 memory
  samples, peak combined process RSS 384.8 MiB, not a container cgroup or load
  guarantee; actual Render memory and managed Redis/DB connectivity pending.
- Exact Dockerfile subset of locked model inputs passed native load; start
  script syntax checked. Docker and cloud-specific managed networking still
  require real deployment tests. No model retraining, migration SQL changes,
  old deployment changes, or payment operations were performed.

## Hosted checkpoint — 24 December 2026

The maintainer demonstrated the new Render backend at
https://revenue-recovery-demo-api.onrender.com and the new Vercel dashboard at
https://revenue-recovery-demo-alpha.vercel.app. The deployment logs showed
successful migrations, locked synthetic model readiness and
`combined_simulation_ready`. A subsequent dashboard session completed a
synthetic decision and displayed its TreeSHAP explanation
([recorded screenshot](../dashboard/public/demo-explanation.webp)).
The historical native checkpoint above describes the pre-deployment test
environment. Continuous uptime, external validation, cloud load and the complete
hosted test matrix have not been independently verified. No real payment
operations are supported. Keep the operator credential private and issue viewer
access only deliberately. Free-tier resource expiration and cold starts still
apply.
