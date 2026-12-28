# Revenue Recovery Agent — Phase 1 progress

**Checkpoint:** Stage 7 — Phase 1 complete (offline simulation scope)  
**Date:** 23 December 2026  
**Source:** revenue-recovery-agent--main.zip, archive commit faa6997559fac586c1d114b56a160622624d291a

## Status

| Stage | Status | Deliverable |
|---|---|---|
| 1. Existing repository analysis | Completed for source inspection and offline baseline | This report |
| 2. ML problem and synthetic dataset | Completed | 90,000 rows, executed notebook, validated simulator and data dictionary |
| 3. EDA and preprocessing | Completed | Locked customer split, actual EDA, 55-feature preprocessing pipeline |
| 4. Model training | Completed | Three fitted pipelines, grouped CV, validation results and executed notebooks |
| 5. Calibration and selection | Completed | Locked XGBoost + Platt predictor, final test and four robustness evaluations |
| 6. Backend integration | Completed for local simulation | FastAPI, Node adapter, ENV, immutable decision evidence, actual HTTP smoke |
| 7. Testing and completion | Completed for offline simulation | 50,000-event benchmark, 178 tests, actual HTTP latency, final notebooks and report |

At Stage 1 all 99 files originally present in the ZIP were compared after baseline execution with zero changes. Stage 6 intentionally modifies selected backend/frontend/schema/docs files for integration; the original upload and Stage 5 checkpoint remain unchanged. The new ml-service and this progress file contain the Phase 1 additions; installed dependency environments are local setup artifacts. The original uploaded ZIP is untouched. No external payments, Razorpay operations, Gemini requests, merchant communications or database writes were executed.

## 1. Repository inventory

- 99 archived files; 66 TypeScript/TSX files; no Python files or Jupyter notebooks.
- Backend: Node.js, Express, TypeScript; Prisma + PostgreSQL; Razorpay SDK and Google GenAI SDK.
- Frontend: React, TypeScript, Vite, Recharts dashboard.
- CI workflow present for Node and dashboard tests.
- Docker Compose for PostgreSQL; no ML service or Redis/BullMQ queue.
- No file named exactly .env in the archive; example configurations exist. Existing JSON files are treated as project fixtures, not trusted training data.

## 2. Current architecture verified against source

```mermaid
flowchart TD
  A[Simulated failure API or batch dataset] --> B[Classifier: Gemini or deterministic fallback]
  B --> C[Strategy: stopping rules and daily intervention budget]
  C --> D[Heuristic probability estimate per candidate action]
  D --> E[Expected net value comparison]
  E --> F[Execution: test-mode payment link or manual review]
  F --> G[Audit log and dashboard]
  H[Signed Razorpay outcome webhook] --> I[Event dedupe and allowed transition]
  I --> G
```

The primary failure-decision pipeline is called by POST /api/simulate-failure and batch scripts. The signed Razorpay webhook handler processes recovery confirmations/failures for existing audit records; its payment.failed branch does not ingest an arbitrary new failed transaction and automatically run the classification/strategy/execution pipeline.

| File | Verified role |
|---|---|
| backend/agents/classifierAgent.ts | Gemini classification, diagnosis confidence, frustration score, deterministic fallback, intervention cost constants |
| backend/agents/probabilityEstimator.ts | Heuristic probabilities from root cause/action matrix, confidence weighting, frustration and attempt penalties, history adjustment and transaction-ID jitter; terminal/outcome-dependent estimates |
| backend/agents/strategyAgent.ts | Synchronous per-event candidate comparison inside asynchronous decideBatch; stopping rules and daily budget |
| backend/agents/recoveryPolicy.ts | Retry ceiling 3 and daily intervention budget 100,000 paise (INR 1,000) |
| backend/agents/executionAgent.ts | Link creation/reuse, status and audit generation, reporting |
| backend/services/recoveryLinkService.ts | Test-mode payment links, action-dependent expiry, 15% discount, rate-limit retry |
| backend/services/razorpayClient.ts | Requires test-mode key prefix |
| backend/server.ts | Webhook signature verification, event dedupe, dashboard/override/simulation endpoints, outcome transition guard |
| prisma/schema.prisma | PaymentEvent, AuditLogEntry, OverrideAudit and WebhookEvent |
| backend/agents/qaAgent.ts and related helpers | Dashboard Q&A and whitelisted filters |
| simulate_monte_carlo.ts | Existing randomized 10,000-event policy simulation |
| backend/evaluation/baselineEval.ts | Separate synthetic outcome matrix policy comparison |
| backend/scripts/loadIntoDb.ts | Imports batch results and also recomputes probability |
| backend/scripts/reconciliationCron.ts | Reconciliation script for stale pending links (scheduling/real operation not tested) |

**Correction to the earlier plan:** Gemini does not directly generate the per-action recovery probability in this ZIP. It classifies root cause and produces confidence/frustration inputs. Phase 1 must replace the hand-built estimator for pre-decision probabilities, not replace the classifier.

### Current actions and economics

| Existing action | Current execution behaviour | Cost (paise) |
|---|---|---:|
| retry_payment | Payment link, 1-hour expiry | 800 |
| send_nudge | Payment link, 7-day expiry | 1500 |
| nudge_with_discount | Payment link, 15% reduction, 7-day expiry | 1500 |
| reschedule_mandate | Payment link, 3-day expiry | 1000 |
| escalate_human | Manual follow-up status | 15000 in cost table |
| no_action | Skipped status | 0 |

These labels do not imply the system currently makes a direct automatic charge, sends a customer message, or reschedules an actual mandate. Link creation has notification delivery disabled. Amounts are stored in **paise**. For active actions, the strategy computes:

```
net_value = round(amount_after_discount * recovery_probability) - intervention_cost
```

The existing strategy compares all four link-producing actions, then enforces the budget. It does not currently check eligibility of reschedule_mandate against is_subscription. The Phase 1 adapter needs a clear candidate/action contract, without changing the scope to global optimization.

## 3. Available features and data

| Feature | Source/availability |
|---|---|
| amount, currency, status, failure_code, payment_method | PaymentEvent and DB |
| attempt_count, checkout_stage, is_subscription, days_overdue | PaymentEvent and DB (days_overdue optional) |
| timestamp | Incoming event; DB createdAt is ingestion time and may not equal actual occurrence time |
| customer_id and transaction_id | Available for grouping/joining, not predictor inputs |
| customer_payment_history, previous_successful_method, previous_recovery_attempts | Optional TypeScript payload fields; not persistent columns in current Prisma schema |
| root_cause, diagnosis_confidence, frustration_score | Classification output; root cause and confidence persisted, frustration not a dedicated persisted field |
| action and discount | Candidate decision features; discount currently fixed at 15%, not 5% |
| detailed historical success counts and customer tenure | Not guaranteed available; do not fabricate them for live-style inference |
| outcome, actual recovery amount, recovery source | Audit fields; use only for outcome/label analysis, never as prediction features |

Inventory of checked-in data: 75 payment events; 75 classifications; 75 audit entries (26 recovered, 18 failed, 16 pending, 15 escalated); 525 classifier-evaluation rows. The audit rows have 26 entries marked webhook_confirmed, but provenance/merchant identity and timestamped observation windows are not independently established. Pending and escalated outcomes are not binary negative labels. The 525 classifier labels answer a different problem from payment recovery. These files are unsuitable as a reliable action-conditional training dataset without further validation. Use newly generated, explicitly synthetic records for Phase 1.

## 4. Executed verification

Environment: Node v24.24.0, npm 11.21.3, Python 3.12.16. CI targets Node 20; that version was not executed here.

| Check | Actual result |
|---|---|
| ZIP integrity | Passed |
| npm ci --ignore-scripts (backend) | Passed after offline-cache attempt failed |
| npm run db:generate | Passed; Prisma client 6.19.3 generated; no database connection/write requested |
| npm test | 48 passed, 0 failed; initial pre-generation run failed to load 3 test files, resolved by client generation |
| tsc --noEmit | Passed, exit 0 |
| dashboard npm ci --ignore-scripts | Passed |
| dashboard npm test | 3 test files passed, 3 tests passed |
| Original Monte Carlo | 3 successful runs (10,000 simulated events each) |
| Independent policy evaluator | Reran 24-event synthetic subset with mocked zero prior spend; matches committed policy totals |
| Full server + PostgreSQL + Razorpay/Gemini integration | Not run; services/credentials not used |
| Actual latency | Not measured; no live app benchmark performed |

No need for real secrets to run the above unit-level/fixture-based checks. Existing tests are not full live integration coverage: for example, webhook signature tests are crypto checks rather than HTTP/database tests.

### Original Monte Carlo execution

Command: node --import tsx simulate_monte_carlo.ts (dummy Gemini key; no Razorpay credentials; DB aggregate mocked by source script). The tsx CLI wrapper initially could not open an IPC socket; Node loader execution worked.

| Run | Blind retry net revenue (INR, rounded) | Agent net revenue (INR, rounded) | Reported net lift |
|---|---:|---:|---:|
| 1 | 12,924,979 | 14,267,502 | 10.39% |
| 2 | 12,843,826 | 14,516,395 | 13.02% |
| 3 | 12,451,305 | 14,683,120 | 17.92% |

README shows a previous 16.16% lift. These runs did not reproduce the earlier conversational claim of 47%. More importantly, the existing simulation is not rigorous model validation: it uses unseeded Math.random, generates root-cause strings fraud/network_error not matching the RootCause enum, samples the agent's realized outcomes from its own predicted probability, uses different cost assumptions from the strategy, calls decideBatch separately with zero prior spend to bypass batch budgeting, and does not score reschedule_mandate. Do not report these as production performance or as a validated improvement.

### Separate baseline evaluator

Ran the existing evaluator on the same index-selected 24 events as its script, mocking DB prior budget as zero and not rewriting data. Independent synthetic outcome probabilities are used, but policies use different seeded rolls; this is not real merchant evidence or an actual learned calibration split.

- Blind retry net value: 19,182,352 paise (INR 191,823.52).
- Agent net value: 15,688,242 paise (INR 156,882.42).
- Agent net value difference: -18.22%; agent avoided the 9 unsafe retries counted for blind retry and escalated 11 cases.
- These numbers reproduce the checked-in baseline_report.json totals. Do not cherry-pick the favourable Monte Carlo result while ignoring this evaluation.

## 5. Main technical findings requiring care

1. The present estimator is hand-written, not trained. Confidence blending is not empirical probability calibration; identifier-based jitter is not a real predictive feature.
2. Prediction and outcome are coupled: execution recomputes probability from the resulting status; webhook/override paths also overwrite recoveryProbability. Preserve the pre-action ML probability/model version separately from observed outcomes. Do not invoke ML again to rewrite a completed prediction.
3. Stage 6 must account for every probability call site (strategy, execution, server outcome updates, database importer, baseline tools) and prevent audit math from silently diverging.
4. Current retry/fraud/confidence/overdue rules and budget per batch should stay in place; only eligible actions should enter the ML prediction request. Current budget read + local accumulation is not an atomic cross-instance reservation. Unique constraints and pre-execution lookup exist, but do not prove external-action exactly-once execution under concurrency. Atomic budget and idempotency hardening are later-phase concerns.
5. Current circuit breaker is a daily cap gate, not a verified external-service availability breaker. The ML adapter must explicitly handle errors and defer safely.
6. The demo uses a test-mode link client, but some endpoints produce links, and admin auth is bypassed if its secret is unset. Test with mocks only; production security/recovery semantics remain outside Phase 1.
7. Do not use existing overwritten audit probabilities, recovered amounts, status after outcome, transaction IDs or synthetic latent probabilities as ML features.

## 6. Stage 2 implementation plan (approved; completed below)

- Define action-conditional probability of simulated payment recovery by a common observation horizon. Proposed: 7 days, matching the longest existing link expiry; model action-specific expiry (1 hour/3 days/7 days). Specify exact prediction time and outcome definition before generating data.
- Use the four existing supported link actions rather than introducing incompatible names. Treat manual review/no action as policy outcomes. Proposed eligibility: enforce fraud/attempt/confidence/overdue gates, restrict mandate rescheduling to applicable subscription cases. Keep the existing 15% discount in the integrated v1; do not introduce multiple discount levels without policy changes.
- Finalize features based on actual source availability; optional history features must be missing-safe and have consistent generator/inference definitions. Use no undisclosed latent features.
- Create ml-service with modular Python code and executable Jupyter notebooks.
- Generate ~50,000 seeded synthetic, action-labelled attempts using a separately specified behaviour model, eligible randomized action assignments and Bernoulli outcomes. Use grouped transactions/customers and time-aware history; produce shifted scenarios independent of model fitting.
- Validate records, categories, action coverage, date/label consistency and absence of leakage.
- Keep fixed holdout and scenario datasets isolated from training/model selection. In later stages compare dummy/logistic/XGBoost and calibration (Brier score, log loss, discrimination, subgroup measures), then save the model and build API.
- Environment check: NumPy, pandas, scikit-learn, FastAPI, Matplotlib, Joblib available; XGBoost, pytest, nbformat, nbconvert are not currently installed, so install/verify as part of ML setup. Use actual executed results and report any dependency blockers.

## 7. Planned integration files (not modified)

- New ml-service/src: configuration, generator, data validation, preprocessing, training, evaluation and calibration.
- New ml-service/notebooks: data generation, EDA, preprocessing, model training, evaluation and calibration.
- New ml-service/app: FastAPI schemas, inference, health/model information and batch prediction.
- New backend/services/mlProbabilityClient.ts: timeouts, validation, model metadata.
- Existing strategyAgent.ts and types.ts: asynchronous action-specific probability provider / candidate contract.
- Existing executionAgent.ts, server.ts, loadIntoDb.ts and Prisma schema as needed: preserve decision-time model prediction and metadata independently of terminal states. Keep historical compatibility and explicit demo/heuristic baseline for offline comparison; do not silently fall back to an invented probability on ML failure.
- Existing tests expanded to check model contract, mocked failure handling and audit consistency; update docs.

Stage 1 gate: **Source analysis and offline baseline complete.** Full external-service and DB integration remain unverified, deliberately deferred. Stage 2 was subsequently approved and completed below.

---

# Stage 2 — Implementation checkpoint

## Scope and decisions

- Implemented the approved synthetic dataset stage in a new standalone `ml-service/` directory. Kept the original 99 archived files unchanged, including existing backend/frontend source.
- Defined a seven-day fully observed outcome horizon with action-specific link expiries. Used exact existing action labels, INR paise and fixed 15% discount. Label is a successful simulated collection through the assigned link within its expiry. Manual review/no-action or rejected contexts are excluded, never mislabeled as observed failures.
- Selected 16 candidate predictors directly from the existing event/classification contract, with explicit missingness for optional context (history/frustration/overdue). Time-of-day/week come from UTC prediction time. IDs, date/outcome metadata, propensities and hidden probability/state are not predictors. Preserved intervention economics as metadata, not ML inputs.
- Each eligible synthetic attempt observes one uniformly randomized action with recorded propensity. Mandate reschedule is restricted to eligible subscription/mandate contexts. Daily budget, ENV and actual external payment execution are not part of simulation assignment. Future integration must enforce this action contract.
- Customers recur within a scenario; private tendencies and initial settlement history are simulated. Observed historical outcomes advance only when the previous complete seven-day window matures. Random amounts are skewed; imperfect classification, missing inputs and nonlinear action/feature interactions are modeled independently of the original heuristic.
- Recovery labels are actual Bernoulli draws from a separately defined synthetic behaviour model. This does **not** establish real-world probability accuracy, treatment effects or revenue lift. Nothing was trained in Stage 2.

## Created files

- `ml-service/src/config.py`, `generate_data.py`, `validate_data.py`, `build_data_generation_notebook.py`: reusable simulation, feature contract, checks and notebook.
- `ml-service/notebooks/01_data_generation.ipynb`: actual executed code cells with captured tables and chart.
- `ml-service/data/raw/transactions.csv` and four `scenario_*.csv` files: seeded synthetic records.
- `ml-service/DATA_DICTIONARY.md`, `README.md`, `requirements.txt`, `.gitignore`: setup, full field definitions, assumptions and dependencies.
- `ml-service/tests/test_simulator.py`: actual automated tests.
- `ml-service/reports/dataset_manifest.json`: configuration/seed, SHA-256, actual row/coverage/missingness counts, exclusions and checks.
- `ml-service/reports/stage2_action_coverage.png`: notebook-generated coverage chart.

## Actual generated data

| Dataset | Rows | Unique customers | Validation checks |
|---|---:|---:|---:|
| Standard (development, split in Stage 3) | 50,000 | 5,998 | 42/42 |
| Lower recovery (holdout) | 10,000 | 1,984 | 42/42 |
| Higher failure mix (holdout) | 10,000 | 1,985 | 42/42 |
| Changed behavior (holdout) | 10,000 | 1,985 | 42/42 |
| Reduced discount (holdout) | 10,000 | 1,989 | 42/42 |
| Total | 90,000 | 13,941 (distinct across scenarios) | 210/210 |

Standard dataset: 12,881 recovered and 37,119 unrecovered rows (25.762% synthetic success rate). Action counts: retry_payment 16,211; send_nudge 16,024; nudge_with_discount 16,076; reschedule_mandate 1,689. Lower reschedule coverage is expected because it is eligible only on qualifying subscriptions. 15,479 candidate events excluded before action (retry ceiling 7,000; overdue 2,739; suspected fraud 2,606; low confidence 3,134, using precedence). No excluded event was labelled negative.

The 16 predictors have four explicitly nullable columns; observed null counts in standard data: days_overdue 47,266 (mostly not invoices), frustration_score 6,065, customer_payment_history 22,453, previous_recovery_attempts 22,453. Preserve null meaning in Stage 3; do not treat missing history as zero. Labels are imbalanced by design; evaluate probability metrics rather than relying on accuracy.

## Executed tests and notebook

- Python 3.12.16 and dependency installation: NumPy, pandas, Matplotlib, pytest, nbformat, nbclient, ipykernel available. XGBoost installation deferred to training stage.
- `python -m pytest -q`: 12 passed, 0 failed. Environment emitted one pytest plugin deprecation warning; no test failures.
- Dataset checks run on in-memory and reloaded CSVs: 42/42 for each of five datasets. Includes exact schema, unique IDs, timestamp order, horizon/expiry, labels, action eligibility/propensity, history count and categorical/numerical constraints. Scenario namespaces are disjoint.
- Standard standalone Jupyter subprocess failed at kernel startup because local sockets/interfaces are restricted. The socket-free IPython execution path then executed all four notebook code cells successfully, captured real display data, and generated a valid notebook with PNG output; `nbformat.validate` passed. Notebook metadata discloses this execution mode. The notebook is ready for normal execution on a local Jupyter setup, but a normal kernel run was not verified here.
- Dataset manifest includes exact SHA-256 for each CSV. Smaller seeded reproducibility tests passed; a full independent regeneration also reproduced all five CSV SHA-256 hashes byte-for-byte and the complete serialized manifest (see ml-service/reports/reproducibility.log). The initial in-memory manifest comparison had a tuple-versus-JSON-array mismatch; comparing serialized manifests resolved that test-harness issue.
- No external services, production DB writes, payment link creation or actual customer communication occurred.
- No ML model metrics exist yet. Stage 3 will perform EDA, preprocessing and grouped splits; Stage 4 begins training.

**Stage 2 acceptance gate:** data-generation and validation requirements met. Review checkpoint before beginning Stage 3.

---

# Stage 3 — Implementation checkpoint

## Decisions and split

- Stage 2 data hashes verified unchanged. Establish a fixed split before detailed EDA, with seed 20261228 over sorted unique customer IDs; no target labels consulted. Grouping prevents the same synthetic customer or transaction appearing in multiple partitions, including all of their temporally ordered recovery histories.
- Train: 35,036 rows / 4,198 customers (70.072% of rows); validation: 7,524 / 899 (15.048%); final test: 7,440 / 901 (14.880%). 50,000 total rows, 5,998 unique customers; zero overlap.
- Stored immutable split assignments and hash/version manifest. Recreating with identical seed succeeds; changing an established split fails. Explicit test-partition access guard prevents accidental workflow use, not a cryptographic access barrier. Stage 2 already examined aggregate counts for all rows during dataset quality checks.
- All detailed EDA and preprocessing fitting use the train partition only. Validation features transformed once without refitting; test and four independently generated robustness sets are not transformed or used to select features.
- Group split estimates generalization to unseen synthetic customers, not a prospective time-based evaluation or evidence of real business impact.

## EDA results (training only)

- 35,036 records, 26,098 unrecovered, 8,938 recovered; 25.51% synthetic recovery rate. Median transaction amount INR 2,514.13. No duplicate transactions.
- Observed recovery rate by attempt count: 35.37% at zero attempts (n=6,314), 26.31% at one (n=19,017), 17.54% at two (n=9,705).
- Missing optional input counts: overdue days 33,125; frustration score 4,198; customer history 15,786; previous recovery attempts 15,786. Missingness is intentional. Overdue days are mostly structurally absent. History unavailable is not a zero count.
- Four saved charts show transaction amount/target distribution, observed rates by action and failure code, missingness and attempts, numeric correlation. Machine-readable EDA summary also includes payment-method, discount, hour and action/failure tables. Fixed 15% discount and restricted action eligibility make aggregate rates non-causal. These are simulated patterns, not actual recovery results or accuracy.

## Preprocessing

- Explicit 16-field contract; all target, identity, scenario and outcome columns excluded. Schema validates required fields, input ranges, legal categories and booleans; unknown inputs rejected, not guessed. Eligibility policy must still be enforced in future API integration.
- Log + StandardScaler: amount and optional prior recovery count. Scale attempt/confidence; overdue missing -> 0 sentinel + missing indicator; median imputation for optional frustration/prior recovery count + missing indicators. Imputer/scaler parameters learned exclusively from training rows. One-hot declared enum domains, explicit missing history. UTC hour -> cyclic sine/cosine.
- 55 transformed columns; matrices: train (35,036, 55), validation (7,524, 55). Both finite. Created reference preprocessor joblib and matching metadata/hash, verified identical transforms across 100 validation rows following serialization/reload in a separate process. No classifier trained.
- For Stage 4, each model/CV fold must use an unfitted make_preprocessor() inside a pipeline. Do not reuse train-wide transformed features inside CV. Use grouped CV for tuning; use training-only out-of-fold predictions if calibrating with CV, evaluate candidates on validation, lock final selection before testing.

## New files and executed verification

- `ml-service/src/split_data.py`, `eda.py`, `preprocess.py`, `build_preprocessing_notebooks.py`
- `ml-service/data/processed/split_assignments.csv`, `split_manifest.json`
- `ml-service/artifacts/preprocessor.joblib`, `reports/preprocessing_manifest.json`, `reports/stage3_eda_summary.json`, four chart PNG files
- `ml-service/notebooks/02_eda.ipynb` (5 executed code cells, 4 captured figures), `03_preprocessing.ipynb` (3 executed code cells with actual tables and transform checks); both valid nbformat notebooks, no error cells. Used socket-free in-process IPython (standalone Jupyter kernel was blocked in Stage 2); normal standalone kernel execution not verified.
- `ml-service/tests/test_preprocessing.py`: 25 additional executed tests; **37/37 cumulative** tests passed (12 Stage 2 + 25 Stage 3). A pre-existing environment pytest plugin deprecation warning did not affect results. Includes split determinism/label independence, no group/transaction leakage, lock checks, strict features, validation non-refitting, optional missingness, unknown categories, fold cloning and serialized artifact reload.
- Updated README, data dictionary and pinned scikit-learn 1.8.0 / joblib 1.5.3. Original backend/frontend and all 99 original archive contents unchanged. No external payments, customer communications, financial service calls or database changes.

**Stage 3 gate:** split, EDA, and train-only preprocessing verified for synthetic population. Ready for Stage 4 model training after approval.

---

# Stage 4 — Implementation checkpoint

## Actual model training

- Installed and verified XGBoost CPU 3.5.0 and retained scikit-learn 1.8.0. Used the existing 35,036 training rows / 4,198 customers and 16-feature contract. Fresh preprocessing fit inside each CV pipeline; 55 transformed columns. Target is binary recovery through the assigned eligible action within its observed expiry. IDs, outcomes, latent probabilities and scenario metadata are excluded.
- Four fixed `StratifiedGroupKFold` folds, seed 20261229; customers never cross folds. Both outcome classes are represented in every fold. Fold assignments and SHA-256 preserved in processed data and report. Same folds for all three families.
- Actual fitted DummyClassifier (class prior), LogisticRegression (4 C candidates), and XGBClassifier (6 hyperparameter configurations), 44 total CV fits plus 3 full training refits. Choose each family by lowest pooled training OOF log loss. No class reweighting, oversampling or outer-fold early stopping. Hyperparameters, fitted artifacts and OOF predictions saved.
- Logistic regression selects C=0.1; XGBoost selects depth 5, 150 trees, learning rate .07, min child weight 10, lambda 5 (subsample and colsample .9; CPU histogram trees). Training OOF log loss: dummy 0.567879, logistic regression 0.538293, XGBoost 0.517089. Selection estimates are not independent external test scores.
- Full pipelines `dummy_v1.joblib`, `logistic_regression_v1.joblib`, `xgboost_v1.joblib`; native XGBoost estimator `xgboost_estimator_v1.ubj`. Trained artifacts include hashes, dependencies, fold/search details and 100-probe serialization checks. Native estimator alone needs matching preprocessor. Independent final-fit reproduction and native-model predictions verified by automated tests.

## Actual locked validation results (uncalibrated)

7,524 rows, 899 customers, 1,977 observed simulated recoveries (26.28%). No classifier fitting or hyperparameter search on this validation partition.

| Model | Accuracy (0.5) | Precision | Recall | F1 | ROC-AUC | Average precision | Log loss | Brier |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| dummy | 0.737241 | 0.000000 | 0.000000 | 0.000000 | 0.500000 | 0.262759 | 0.576076 | 0.193775 |
| logistic_regression | 0.738437 | 0.521531 | 0.055134 | 0.099726 | 0.665896 | 0.398807 | 0.543263 | 0.181275 |
| xgboost | 0.747873 | 0.596618 | 0.124937 | 0.206608 | 0.705291 | 0.450446 | 0.523477 | 0.173963 |

- Provisional winner: XGBoost by validation log loss and Brier score, with better ranking metrics. Its accuracy of 74.79% is only marginally above the majority-class baseline of 73.72%. At a conventional 0.5 cutoff, it predicts 414 recoveries, identifies 247 of 1,977 observed recoveries, and misses 1,730. Expected net value must use probabilities, not the generic classification threshold. No threshold tuning performed.
- Four figures and per-action, failure-code, method and amount-band reports generated. XGBoost leads on overall Brier but logistic regression is slightly better on the small mandate-link subgroup (249 rows); no causal action-effect claim.
- Same locked standard validation partition used for this descriptive comparison. Final test labels and separate synthetic stress scenarios have not been used for fitting, tuning, or evaluation at this stage. The standard CSV is physically read by partition loading and Stage 2 generated aggregate checks; the access guard is a workflow restriction, not data encryption. Selection will be finalized after Stage 5 calibration. All estimates apply only to simulated outcomes, not real revenue impact.

## Files and execution

- Training and metrics modules: `ml-service/src/train_models.py`, `model_metrics.py`, `evaluate_models.py`, `build_training_notebooks.py`. Training notebook 04 includes dummy and logistic regression; 05 covers XGBoost tuning and descriptive gain importance; 06 includes validation metrics, four charts and subgroup tables.
- All three notebooks executed and saved with real outputs via the established in-process IPython method. No normal standalone Jupyter kernel run was verified here. All notebooks validated with nbformat.
- `reports/stage4_*_training.json`, CV manifest, OOF/validation predictions, model artifacts, four figures and real execution logs are included. Dataset hashes and split unchanged.
- **55/55 cumulative pytest tests passed** (37 prior tests + 18 Stage 4 tests); includes known-value metrics, invalid probabilities, grouped CV integrity, artifact and OOF alignment, independent model refits, native XGBoost roundtrip, reproduction of validation predictions/subgroups and final-test workflow guard. A pre-existing pytest deprecation warning is not a test failure.
- Original archived backend/frontend remains unchanged. No live API calls, actual charges, links or customer communications. Financial outcomes and production deployment have not been verified.

**Stage 4 gate:** actual trained models and uncalibrated validation comparison complete. Next, Stage 5 will fit probability calibrators on the train OOF predictions, select model/calibrator on validation, lock the decision, and evaluate once on final test and shifted synthetic holdouts.

---

# Stage 5 — Implementation checkpoint

## Calibration and immutable final selection

- Fit separate Platt-style logistic calibration (sigmoid of base probability log-odds, C=1000 fixed) and monotonic isotonic regression on 35,036 train out-of-fold scores / 4,198 customers for each non-dummy family. Use identities as no-calibration references and dummy baseline. No base model retraining, no validation/test fitting, no threshold tuning. Clipped calibrated (not identity) probabilities to [1e-6, 1-1e-6]. Fixed 10 equal-width reliability bins; report ECE, bias, log loss, Brier, ROC-AUC, AP and classification metrics.
- Select lowest validation log loss among six non-dummy candidates (tie: Brier then candidate ID). Validation 7,524 rows, 899 customers. Selection uses Stage 4 OOF predictions from chosen hyperparameters, not nested CV. OOF-to-full-model calibration transfer is approximate.

| Candidate | Validation log loss | Brier | ECE (10 bins) |
|---|---:|---:|---:|
| dummy__identity | 0.57607618 | 0.19377531 | 0.00765014 |
| logistic_regression__identity | 0.54326258 | 0.18127473 | 0.01271162 |
| logistic_regression__platt | 0.54328911 | 0.18128423 | 0.01362912 |
| logistic_regression__isotonic | 0.54475527 | 0.18133329 | 0.01009211 |
| xgboost__identity | 0.52347725 | 0.17396326 | 0.01090933 |
| xgboost__platt | 0.52343401 | 0.17394129 | 0.00978548 |
| xgboost__isotonic | 0.52397281 | 0.17416363 | 0.01337600 |

**Selected model:** XGBoost + Platt, artifact `recovery_probability_v1.joblib`, version `recovery-probability-v1.0.0`. Artifact SHA-256: `67e5d59165f1e1c6658dc1f4a5e833ddd8f6426cf1880fdafbe2149b9cee529e`. Platt slope 1.019996609, intercept 0.023128790. Full raw-feature predictor contains preprocessing + Stage 4 fitted base + calibrator, with exact 200-row validation serialization check. Selection JSON and predictions hashed; exclusive selection lock was written before holdout marker/results, and reruns refuse reselection after holdout. These are workflow/integrity checks, not malicious-tamper security.

## Final post-lock holdouts (no refitting)

| Dataset | Rows | Customers | Observed rate | Predicted mean | ROC-AUC | AP | Log loss | Brier | ECE |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| standard_test | 7440 | 901 | 26.4247% | 25.9294% | 0.704547 | 0.462804 | 0.524155 | 0.173879 | 0.006559 |
| lower_recovery | 10000 | 1984 | 16.9600% | 25.8771% | 0.714043 | 0.335687 | 0.438538 | 0.137504 | 0.089171 |
| higher_failure_mix | 10000 | 1985 | 25.2200% | 25.0904% | 0.710410 | 0.429845 | 0.511956 | 0.169452 | 0.009082 |
| changed_behavior | 10000 | 1985 | 29.2700% | 26.1007% | 0.696484 | 0.461659 | 0.556044 | 0.188436 | 0.034086 |
| reduced_discount | 10000 | 1989 | 21.4700% | 25.8724% | 0.685939 | 0.379766 | 0.487928 | 0.157927 | 0.045542 |

47,440 post-selection rows, 8,844 disjoint customers across five populations, zero overlap with train/validation customers. Full final, raw XGBoost and dummy predictions saved, with hashes and subgroup metrics. Raw vs calibrated standard-test log loss 0.524210 vs 0.524155; raw vs calibrated Brier 0.173911 vs 0.173879. Dummy test log loss 0.577671, Brier 0.194504. Final lowers both probability losses vs dummy in all five populations; not guaranteed to beat raw model under shift. Final test accuracy 74.73% and recall 13.99% at illustrative 0.5 cutoff, not the ENV policy threshold.

- 400 seeded paired customer-cluster bootstrap resamples per population; standard-test paired final-minus-raw log-loss 95% percentile interval [-0.00018047, 0.00007984] and Brier [-0.00008194, 0.00002376] both span zero. Do not claim meaningful calibration gain. The final-minus-dummy point estimates are larger but still synthetic.
- Largest shift calibration gap: lower recovery mean prediction 25.88% vs observed 16.96%, +8.92 percentage points. Changed behavior underpredicts (26.10% vs 29.27%); weaker discount response overpredicts (25.87% vs 21.47%). Platt slightly worsens log loss vs raw XGBoost in lower-recovery and reduced-discount scenarios. No post-test modification. Reduced-discount scenario means weaker response to fixed 15% offer, not a changed offer amount. No causal/policy uplift inference.
- Bootstrap accounts for customer grouping, but not uncertainty about the assumed simulator, external validity or future drift. ECE depends on bins and sparse tails; subgroup results descriptive. Production probability estimation requires real action/outcome data and prospective evaluation. Stage 6 production-like API must guard unsupported actions, context, fixed offer and service failure; later real operations require independent authorization and testing.

## New files and verification

- `src/calibration.py`, `select_calibrated_model.py`, `evaluate_holdouts.py`, `build_calibration_notebooks.py`. Final full model and reports include version/contract/dependencies and checksums. Saved locked validation predictions, all five holdout files, JSON report with full metrics/uncertainty/subgroups, and five PNG charts.
- `07_probability_calibration.ipynb` and `08_final_test_robustness.ipynb` actually executed in-process IPython, with actual tables and figures from the already completed selection and holdout scripts. Standalone Jupyter kernel not verified. Rerun guards reuse saved results. The actual calibration and holdout first-run executions are captured in separate logs. Notebook outputs not invented.
- **77/77 cumulative tests passed** (55 earlier + 22 Stage 5 checks). Includes fit/monotonicity, probability validation, bin boundaries, bootstrap determinism, exact model selection and hash lock, no refit after selection, tamper rejection, validation prediction reproduction, independent calibration refits from OOF, holdout prediction metrics and disjoint groups. One pre-existing pytest plugin deprecation warning.
- No existing backend/frontend files altered. No external API calls, real payments or customer communication. No claim of revenue lift. Stage 6 and 7 remain outstanding.

**Stage 5 gate:** final predictor selected and locked; final test and robustness evidence complete. Ready for Stage 6 only after approval.

---

# Stage 6 — Implementation checkpoint

## Integration

- FastAPI `ml-service/app/main.py` loads the Stage 5 locked artifact once, validates hash, provides GET /health, GET /v1/model, POST /v1/predict and POST /v1/predict-batch (1–64 contexts). Strict action-feature schema: 15 context fields plus each eligible action; no target, identifier or future outcome fields. INR paise, fixed 15% offer, supported ranges/categories, optional values null, exact eligible action set, no fraud or invalid retry/confidence. 422 invalid, 503 unavailable. Prediction API is local/internal simulation only, not public/authenticated production.
- Node client sends decision-time UTC hour/day and existing context (no transaction/customer identifiers or fabricated history); validates version `recovery-probability-v1.0.0`, artifact hash, synthetic scope, response schema, full action set, finite probability range, action cost/discount/expiry. 2500 ms default deadline including delayed body, errors and invalid metadata defer without old heuristic. Explicit legacy offline provider retained for historical comparisons and pre-existing baseline tests, never automatic fallback.
- Strategy is asynchronous and scores all eligible actions using actual calibrated probability; rounded payable amount (85% for fixed discount only), expected recovery amount and intervention cost in paise. Select highest positive ENV; no positive candidate yields no action with candidate evidence, no billed estimated intervention. Preserve fraud/retry/low-confidence/overdue stopping rules; restrict mandate action to eligible subscription. Missing classification, duplicate batch ID, unavailable budget, cap or inference error defer. Budget accumulation is sequential within a batch, not an atomic multi-instance reservation.
- Prisma nullable recoveryProbability and additive probabilitySource, modelVersion, predictionAt, probabilityEvidence (JSON), executionMode fields. Create/write helper preserves snapshotted candidate values and version. No post-outcome recomputation in execution, webhook, demo or override routes. Import does not invent missing historical probabilities/diagnosis confidence or overwrite existing audit snapshots. Existing audit rows reused; read failure prevents execution. Legacy rows labelled unknown rather than misrepresented as trained predictions. Direct SQL development migration provided, schema/client generated/validated; **actual migration/database persistence and database race conditions not tested**.
- New ML execution is simulation-only, predicts pending amount but creates no actual recovery links. Simulated payment outcome updates keep original score, clear pending estimated amount and tag demo confirmation. Actual webhook processing does not mark simulation rows as real receipts. External test-link and unsupported 10% discount override disabled in this checkpoint; frontend shows simulation, nullable/legacy probability, version/time; removes unsupported link button. Admin mutation now requires configured secret. Offline demo classifier uses deterministic source with truthful simulation reason (no LLM). Other legacy external-service source retained historically but not run; no actual external actions verified. Root README marks older workflow historical. No real revenue lift claim.

## Actual executed verification

- 99/99 cumulative Python tests (77 prior + 22 API checks): actual model ASGI probabilities compared with direct predictor, strict schema, action eligibility, nullable history, batch, service unavailable.
- 68/68 Node tests (48 prior + 20 integration-policy/client tests), 3/3 dashboard tests, backend TypeScript noEmit, Prisma client generation and schema validation, dashboard build passed. Previous heuristic policy tests now explicitly opt into offline provider; original behavior for ineligible mandate and no-action costs deliberately corrected. Warning only: npm http-proxy config, pytest plugin deprecation, dashboard bundle chunk-size.
- Real local HTTP smoke run twice: actual Uvicorn on ephemeral 127.0.0.1 port and actual Express HTTP routes, in-memory Prisma substitutes only. HTTP fixture predictions retry 0.30870058800551275, reminder 0.2228740801343592, discount 0.26258794067004515. Example actual route decision retry, probability 0.19383706785845128, ENV 18,584 paise, simulated pending at run time. Actual HTTP simulated paid update preserves probability/evidence, sets demo_confirmed, clears pending estimate. Fraud, unavailable ML service and disabled external links tested. No live DB, external payments, customer contacts, Razorpay, Gemini requests or deployment. Logs and rerunnable smoke checked in.
- All Stage 5 data/model/selection/notebook bytes retained (except README/requirements/progress changes) and no ML training or test reselection. Historical backend evaluation tools explicitly use legacy offline provider; original Monte Carlo methodology remains unsuitable for validated revenue uplift and will be addressed in Stage 7.

**Stage 6 gate:** local end-to-end ML simulation integration verified. Stage 7 still required for rigorous independent policy evaluation, broader database/concurrency checks where available, and final documentation. No production safety or actual revenue claims.

## Stage 7 — final offline verification and economic evaluation

- 50,000 fresh synthetic candidate events, 25 worlds (5 scenarios × 5 seeds), 37,829 eligible. The actual TypeScript policy bridge evaluates locked ML probabilities alongside guarded retry and the legacy heuristic with common eligibility, cost and chronological daily spend cap. Independent latent simulator truth is not supplied to decision logic. Common outcome uniforms and 100 repeated simulations per world estimate paired differences; exact conditional expected net is primary.
- Standard scenario (10,000 events): expected net INR 1,386,530 retry, 1,641,470 legacy, 1,861,049 ML; ML +34.22% vs retry, +13.38% vs legacy. Other scenario lifts vs retry / legacy: lower recovery +40.73% / +10.16%; higher failure mix +55.84% / +11.33%; changed behavior +73.59% / +15.96%; reduced discount response +9.41% / +28.07%. Reduced-discount response paired simulation interval vs retry spans zero (−26,778 to +301,937 INR). All numbers are synthetic, not real receipts. Uncapped comparison and world ranges preserved in JSON. A complete independent rerun produced byte-identical benchmark report. No retuning.
- 104 Python, 71 Node, 3 dashboard tests passed, total 178. TypeScript noEmit, Prisma schema validation, dashboard build passed, with nonblocking dependency/bundle warnings. Extended actual HTTP smoke: admin validation, invalid schema, concurrent inference, immutable decision snapshot, duplicate mocked webhook, bad signature, conflicting transitions, unavailable inference and disabled links passed. No live database; actual database migration, concurrent persistence and cross-instance budget reservation remain unverified.
- Actual warm local HTTP latency: 120 single requests p50 23.61 ms, p95 34.43 ms; 40 batches of 32 p50 27.07 ms, p95 33.67 ms. 160 timed requests, 1,400 contexts, 0 errors. Serial FastAPI only, not end-to-end production load.
- Executed two final notebooks (09 policy benchmark, 10 integration latency), with recorded actual benchmark/logs and charts; standalone Jupyter kernel startup failed in this environment, so cells executed via real in-process IPython. All previous frozen datasets, model and notebook artifacts preserved.
- Final report: ML_MODEL_TRAINING_REPORT.md. Stage 7 scripts and logs included. No actual payments, live credentials, external API calls or customer contact. Synthetic simulator uses fixed reference histories rather than policy-driven trajectories, excludes human labor/outcomes, and shares training simulator family. Real-world generalization and causal revenue lift remain unestablished.

**Phase 1 final gate:** all seven stages complete within offline simulation scope; real database and deployment verification explicitly remain outside the verified checkpoint.
