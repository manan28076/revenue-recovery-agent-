# Revenue Recovery Model — Phase 2 final release (Stage 7)
24 December 2026 | Academic local synthetic simulation | Phases 1 and 2, 14 stages

## Status

The agreed two-phase local synthetic project is implemented. Phase 1 trained, evaluated, calibrated and integrated a supervised probability model; Phase 2 implemented and verified durable database state, background processing, idempotency/concurrency, retry and fault recovery, observability, local security and final integration. This is not a real payment service or a cloud production deployment.

## Stage 7 changes

1. Corrected a reporting defect remaining from the original dashboard: legacy source labels or simulated human overrides could enter the verified-revenue aggregate. All synthetic recovery outcomes now contribute to simulated amounts/counts/rate only; actual verified revenue and actual confirmation fields are zero. Tested real native persistence before and after overrides.
2. Replaced legacy uplift summaries in the UI with authenticated `GET /api/model-evidence`, reading locked Phase 1 holdout and policy JSON. The endpoint checks release and selection identity, validates metrics and derives relative lifts from the stored expected-net-value amounts. Missing/inconsistent evidence returns 503 rather than misleading zero. The model, data, benchmark and earlier evidence were not edited. Actual local ledger and offline model evidence are displayed separately.
3. Improved dashboard semantics and review flow: explicit synthetic action/outcome labels; accessible scenario select, expandable audit row controls, viewer admission hidden and mutation disabled; responsive decision/evidence panels; no external payment link rendering. Recent decisions use the same refreshed audit data, not a stale secondary request.
4. Consolidated README, architecture/API notes, model card and resume/interview guide. Retired legacy live-demo package script aliases; original source/history retained. The supported API command now matches the actually tested CLI. Added model re-verification and a reproducible native dashboard DOM gate; previous verifiers can write to isolated final evidence directories without overwriting prior results.
5. Started from a separately extracted Stage 6 ZIP, overlaid final source changes, used existing verified installed Node dependencies and pinned Python interpreter, compiled dashboard and API, repeated unit/native gates on that copy. An offline npm clean install was attempted but the package cache was incomplete (ENOTCACHED). Existing dependency trees passed npm ls (backend and dashboard). A fresh online dependency install is not claimed.

## Phase 1 — frozen ML results

90,000 generated labeled synthetic rows: 50k standard plus four 10k shifted holdouts. Grouped split on customer: 35,036 training, 7,524 validation, 7,440 standard test; no customer overlap. Dummy prior, logistic regression and XGBoost compared. Training-only preprocessing and grouped OOF calibration; validation selection; final test held apart. Frozen XGBoost + Platt selected.

| Actual recorded synthetic standard test metric | Value |
|---|---:|
| Standard test rows | 7,440 |
| ROC-AUC | 0.7045467132 |
| Average precision | 0.4628 |
| Log loss | 0.5242 |
| Brier score | 0.1739 |
| ECE (10 equal-width bins) | 0.0066 |
| F1 (0.5 threshold) | 0.2263 |

The Stage 7 final package's independent re-verification loaded the existing trusted model, re-predicted every row in the 7,440-row standard test and all four 10,000-row shifted holdouts, matched their transaction/customer/target/action identity and checked data and lock hashes. **47,440/47,440** predictions matched within maximum absolute error 1.11e-16. All five metric comparisons per dataset matched to 1e-10. No refit, reselection, target leakage, or fabricated result. Re-verification establishes reproduction on previously frozen synthetic holdouts, not independent new real-world validation.

Locked model SHA-256: `67e5d59165f1e1c6658dc1f4a5e833ddd8f6426cf1880fdafbe2149b9cee529e`.

### Policy benchmark (Phase 1 recorded, Stage 7 replayed, not live revenue)

Five synthetic scenarios, 10,000 events each, 50,000 total. Three policies share eligibility and daily virtual intervention budget. Expected net value includes recoverable amount and intervention cost. Values and lifts are recorded from the existing synthetic benchmark JSON. The final Stage 7 independently reran all 50,000 policy events on the extracted candidate; the resulting policy JSON was byte-identical to the original frozen report.

| Scenario | Expected net lift vs guarded retry | vs legacy heuristic |
|---|---:|---:|
| Standard | +34.22% | +13.38% |
| Lower recovery | +40.73% | +10.16% |
| Higher failure mix | +55.84% | +11.33% |
| Changed behavior | +73.59% | +15.96% |
| Reduced discount response | +9.41% | +28.07% |

The reduced-discount-response paired simulated difference interval versus guarded retry spans zero. Positive expected value does not guarantee realized improvement. All outcomes are synthetic and simulator family is related to training. No real merchant causal effects or actual money recovered.

## Final Phase 2 verification — actual execution on clean extracted source

| Gate | Result |
|---|---|
| Backend test suite | 114/114 passed |
| Python ML test suite | 104/104 passed |
| Frontend component suite | 17/17 passed |
| Total standard automated tests | 235/235 passed |
| Separate native HTTP-backed React DOM integration | 1/1 passed |
| Native final service/security acceptance | 69/69 passed |
| TypeScript noEmit, Prisma schema validation, dashboard build | Passed |
| Local token generator, config validation, no-overwrite check | Passed |
| Backend/dashboard installed npm dependency tree checks | Passed |
| Native earlier Stage 2 Redis queue, ML and broker restart gate | Passed |
| Native Stage 3 runner (both Stage 1 actual PostgreSQL and Stage 3 multiworker concurrency) | Passed |
| Native Stage 4 migration, retries, durable recovery and fault gate | Passed |
| Native Stage 5 monitoring, load and dependency-restoration gate | Passed |
| Model probability re-verification | 47,440 matched |
| Fresh full policy replay | 50,000 events; byte-identical report |
| Browser visual / cross-browser QA | Not executed: installed Chromium launcher lacks its executable |
| Docker/cloud deployment | Not executed |

The native final test started the committed migrations on a fresh local PostgreSQL cluster and actual Redis, actual locked-model Python FastAPI, CLI Express API and independent worker. It verifies authentication/authorization, exact inputs, CORS, media types, body limits, rate limits, fail-closed config, idempotency, disabled external actions, synthetic-only reports and model evidence. The React native integration tests actual localhost HTTP with jsdom (not real browser rendering) including viewer session, locked evidence, read-only audit, live health, logout, operator synthetic admission/worker completion, detail expansion, override and ledger verification against the actual database. No mocked result data in this additional test. Frontend standard tests use fixtures as appropriate.

### Final load regression (separate actual Stage 5 run)

| Measured result | Value |
|---|---:|
| Synthetic workflows completed | 180/180 |
| Concurrent submitters | 16 |
| Worker processes (concurrency each) | 2 (4) |
| Terminal failed | 0 |
| Total completion elapsed | 13.830 seconds |
| Throughput | 13.015 workflows/s |
| Client admission p95 | 500.77 ms |
| Recorded server admission p95 | 253.01 ms |
| Recorded ML request p95 | 787.22 ms |
| Durable reserved virtual budget | 100,000 paise (₹1,000) |
| Actual money recovered | 0 |

Machine-specific test results, not an SLA or production capacity estimate. Regression exercised dependency failures/restoration and worker loss. Earlier runs and original reports remain accessible. Evidence: `ml-service/reports/phase2_stage7/`.

## Complete phase-by-phase history

| Phase | Seven stages |
|---|---|
| Phase 1 — ML system | Project/contract audit; synthetic data; leakage-resistant preprocessing; model training; calibration & final holdouts; typed Python/Node inference integration; policy benchmark and notebooks |
| Phase 2 — durable application | PostgreSQL transactional integrity; queue worker; concurrency/idempotency and atomic budget; fault recovery/leases/circuit; monitoring and load; local security and setup; final integration, honest reporting and portfolio documentation |

See all historical reports and `ML_MODEL_DEVELOPMENT_HISTORY.md`. The final ZIP contains ten executed Jupyter notebooks, data, trusted model artifacts, code, migrations, prior evidence and new final verification logs. Installed packages, caches, generated credentials and environment files are excluded.

## Remaining limitations and conscious decisions

- Local, synthetic-only. No live payment or external LLM credentials, no merchant/customer contact or actual charges, no real-revenue claim. No production deployment, TLS, multi-tenant identity, secret manager, distributed rate controls, adversarial security audit or real merchant validation.
- Fresh package installation could not complete offline because npm cache lacked dependencies; preinstalled pinned dependencies were reused on the separately extracted source. Node/npm dependency trees passed. Creating a fresh venv with downloaded dependencies, Docker Compose and remote CI are documented but not executed here. Chromium launcher failed because executable was unavailable; actual UI behavior was checked with localhost HTTP + jsdom but no visual/cross-browser claims. Nonfatal chunk size warning (~609 kB JS) and pytest plugin deprecation remain.
- Synthetic reporting semantics intentionally changed: real-confirmation fields now remain zero, so clients previously counting synthetic overrides as real funds must use `total_simulated_recovery`, `simulated_recovered_count`, and `simulated_recovery_rate`. Legacy source labels remain historical audit values only.
- Model evidence is loaded from original files, not inferred from every live simulation; protected endpoint fails closed on inconsistent release/metric data. The policy benchmark is not a real A/B test. No new model tuning after final holdouts.
- Source for older hackathon flows and legacy offline reports is historical, not the supported runnable application. No live integrations were re-enabled.

## Resume-ready summary and learning next

This project now demonstrates a full ML engineering lifecycle, probability/economic decisioning, durable asynchronous processing, transactional correctness, fault tests, and a locally secured monitoring/dashboard workflow. Use the measured numbers with synthetic scope and explain their limitations. Read `docs/RESUME_AND_INTERVIEW.md`, `docs/MODEL_CARD.md`, and `docs/ARCHITECTURE.md`. Before adding to a resume, run locally and understand the notebooks, feature definitions, calibration, expected net value, idempotency, retry/fencing and audit flow. No guaranteed hiring outcome or rating.
