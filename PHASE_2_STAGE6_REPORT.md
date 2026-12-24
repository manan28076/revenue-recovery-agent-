# Revenue Recovery Model — Phase 2, Stage 6
## Local security and deployment readiness

**Status: completed and verified for the local synthetic simulation scope.** No actual payment processing, recovery links, merchant/customer contact, or production launch. No model retraining or changes to the frozen training, evaluation, data or notebook artifacts.

## 1. What changed

| Area | Implementation |
|---|---|
| Authentication | Every /api route requires a Bearer token. Separate randomly generated operator and optional read-only viewer tokens. Token comparisons use fixed-size SHA-256 digests and timing-safe equality. No default token or open read routes. |
| Authorization | Viewer can inspect reports, audit, job state, operations and override history; operator alone can admit workflows or mutate synthetic outcomes and overrides. Checked server-side, not just hidden by the interface. |
| Browser credential handling | Relative same-origin requests, session-only token storage, explicit token form, disconnect clears token, existing localStorage demo secret removed. No Vite secret or fallback. |
| Validation | Strict JSON parser (16 KiB), content type and method checks, existing UUID idempotency and canonical admission validation preserved, exact object shape and synthetic UUID validation for outcome/override requests. |
| Local origin and headers | Explicit loopback CORS allowlist, server-generated request correlation, no-store, content-type protection, frame denial, referrer/permissions policies and restrictive local CSP. Removed external font CDN. |
| Rate limiting | Configurable, bounded fixed-window counters: by operator/viewer role and anonymous rejection bucket; separate operator mutation limit. 429 includes Retry-After. Counters are process-local and never keyed by untrusted forwarded IP or token text. |
| Startup checks | Require local dedicated DB, loopback Redis and ML URLs, queued simulation mode, valid operator format, distinct viewer token, valid local CORS/rate/port configuration. Reject live external credentials and legacy mode in supported CLI entrypoints. Historical local fixtures use explicit in-process mode and placeholder credentials. |
| Disabled external routes | Retired real Razorpay webhook returns 410, external Q&A returns 410, external payment-link creation remains disabled (409). The dashboard no longer offers external Q&A. Old live cloud deployment manifest retired. |
| Reproducible local setup | npm run local:setup creates a new .env with independent cryptographically random tokens, fails rather than overwriting an existing file; npm run local:check validates configuration. Existing loopback PostgreSQL/Redis Compose support, versioned migrations, same-origin built dashboard and separately runnable ML/API/worker processes. |
| Safety of durable workflow | Existing Stage 4 durable workflow, retries, leases, atomic budget and admission idempotency retained. Existing Stage 5 telemetry and dependency-degradation behavior retained. |

### Relevant configuration and decisions

- Defaults: operator and viewer are individually limited to 12,000 API requests per 60 seconds, operator mutations to 600 per 60 seconds, and anonymous rejected attempts to 30 per 60 seconds. These are editable configuration defaults chosen to preserve the previous concurrent local regression. A low-limit independent CLI process verifies actual enforcement and reset.
- API binds 127.0.0.1. The local developer Vite server binds 127.0.0.1 and proxies relative API URLs to 127.0.0.1:4000. Built dashboard is served on the API origin. Configuration permits localhost / IPv4 loopback only.
- The operator/viewer roles are local shared capabilities, not individual user identities. Setup generates 32 random bytes for each token. Startup verifies format/length and detects obvious placeholders, not the entropy of manually selected tokens.
- No new model, data generator, training results, calibration, or simulated numerical results were substituted.

## 2. Measured verification

### Automated regression suite

| Suite | Passed | Failed |
|---|---:|---:|
| Node backend tests (including 5 local-security cases) | 111 | 0 |
| Python ML tests | 104 | 0 |
| React dashboard tests (including 3 token-storage/request tests) | 17 | 0 |
| **Total** | **232** | **0** |

Additional checks: TypeScript compilation check, Prisma schema validation, production dashboard build, local setup creation/config check/no-overwrite check all succeeded. Historical Phase 1 Stage 7 actual HTTP smoke rerun passed with the intentional new policy that signed and invalid-signature fixture webhooks both return 410. That historical smoke uses an in-memory DB fixture; it is not the real DB gate.

### Native Stage 6 end-to-end — 65/65 acceptance checks

The runner created a disposable PostgreSQL 16.11 cluster, applied the committed migrations, started real Redis 7.2.11, the locked FastAPI inference service, an independent API CLI process and independent durable worker, and spawned a second API process for low-window rate testing. All services ran on loopback with randomly generated test tokens. No live integrations or pre-existing data. All 65 assertions passed, including:

- Config rejection: weak operator, duplicate tokens, nonlocal ML/DB URL, legacy fixture mode, external credential.
- Anonymous protected read rejection (401); valid operator and viewer (200); viewer admission/override/outcome blocked (403).
- Invalid origin 403; allowed local preflight 204 and exact allow-origin header. Security headers and no-store verified.
- Wrong media type 415, malformed JSON 400, 18KB body 413, invalid idempotency key 400, real-object request field 422, unknown endpoint 404.
- External webhook and Q&A 410; payment link creation disabled 409.
- Actual synthetic workflow admission 202, repeat key same ID, changed input 409; viewer observed completion through real worker and real local ML. One synthetic audit row and zero real objects.
- Invalid/unknown outcome and override inputs 400; valid operator override 200 with exactly one durable override audit entry available to viewer.
- Built dashboard HTML served, restrictive CSP present, .env inaccessible, built assets scanned for configured credentials and legacy secret fallback; none found.
- Anonymous 429 after configured test threshold and Retry-After; reset; operator mutation 429 independently; viewer reads unaffected.

Full actual assertion results and native process logs are in ml-service/reports/phase2_stage6/. Run the verifier with the built dashboard present, as documented in README.

### Stage 5 actual workload regression

The prior Stage 5 real local load-and-fault verifier was rerun against the Stage 6 code:

| Actual measurement | Value |
|---|---:|
| Distinct synthetic workflows | 180 |
| Concurrent submitters | 16 |
| Worker processes | 2, concurrency 4 each |
| Completed workflows | 180/180 |
| Terminal failed | 0 |
| Total completion time | 13.210 seconds |
| Completion throughput | 13.626 workflows/s |
| Client admission p95 | 450.50 ms |
| Recorded server admission p95 | 184.57 ms |
| Recorded ML request p95 | 833.39 ms |
| Durable budget reservations | 125 |
| Total reserved simulation budget | 100,000 paise (₹1,000) |
| Actual recovered funds | 0 |
| API telemetry samples dropped | 0 |

Actual Redis stop/restart, worker loss/stale heartbeat, graceful worker shutdown, PostgreSQL shutdown/restart and dependency health behavior passed in the regression. Timings are for this hardware and deterministic synthetic workload, not performance guarantees, security audit results, or real revenue. The new regression evidence is stored separately under stage5_regression; the original Stage 5 checkpoint reports remain unchanged.

## 3. Model preservation

Frozen selected XGBoost + Platt probability artifact:
`ml-service/artifacts/recovery_probability_v1.joblib`

SHA-256: `67e5d59165f1e1c6658dc1f4a5e833ddd8f6426cf1880fdafbe2149b9cee529e`

All prior training data, models, notebooks, evaluation reports and prior Phase 1/2 reports are retained byte-for-byte from the Stage 5 checkpoint. The current native worker uses the same inference model and provenance; it does not invent a probability or fall back to external LLM output.

## 4. What is not claimed

- This is a local single-API-instance prototype, not a production-ready payment platform or a full security/penetration audit. No public deployment, TLS, individual accounts, organization/tenant isolation, OAuth/SSO, secrets manager, centralized distributed rate limiter, production network policies, or live merchant validation. Local OS and same-origin scripts remain trusted. Session storage is not HttpOnly; an XSS or compromised local machine would be outside the current boundary.
- Rate limits reset on restart and apply to one application process, with a fixed-window boundary. The rate limiter is not a network-level DDoS control. The report/audit list still reads full synthetic history, so this is not a bounded large-tenant reporting design.
- Docker Compose is documented for optional local dependencies but Docker was unavailable here. The full native runtime, not the Docker path or remote CI, was verified. Existing CI workflow amended to check type/build; it was not remotely executed. Dashboard build emitted a non-fatal chunk-size warning (~608 KB JS); frontend tests and actual served assets passed, but no manual browser visual or cross-browser audit was performed.
- Earlier historical live-payment behavior is intentionally not supported by the current app. The previous Stage 5 security gap (public reads, fallback secret, external webhook route) was removed rather than maintained for backwards compatibility.
- Stage 5 native workload plus historical Phase 1 smoke were rerun. Earlier separate PostgreSQL/Redis Stage 1–4 acceptance evidence was preserved; it was not independently rerun in its entirety in this stage.

## 5. Recommendation for next stage

Proceed to final Phase 2 project polish and end-to-end validation: consolidating reproducibility, architecture and evidence, documented limitations, clean final repository, and resume/interview-ready explanation. Keep the frozen ML model and synthetic scope intact; no claims of real monetary uplift.

