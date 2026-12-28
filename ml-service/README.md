# Phase 2 — Stage 6 (local security acceptance)

The frozen ML model and all training/evaluation data and notebooks remain unchanged. The new native gate runs this actual FastAPI service, a durable worker, API, PostgreSQL and Redis on isolated loopback ports. See [Stage 6 report](../docs/reports/LOCAL_SECURITY_REPORT.md). No live payment or external LLM credentials.

# Phase 2 Stage 5 monitoring and load test

The frozen model, all training/evaluation data and notebooks are unchanged. The API probes this service's local `/health` endpoint and verifies the expected model version/hash. Worker-side inference timing measures actual local HTTP calls. The native test runner is `python -m src.verify_operations_load --postgres-bin-dir /path/to/postgresql/bin --redis-binary /path/to/redis-server`. See [Stage 5 report](../docs/reports/OBSERVABILITY_AND_LOAD_REPORT.md). No real payments or production capacity is claimed.

---

# Phase 2 Stage 4 native fault injection

Frozen training data, model artifacts and notebooks unchanged. Run `python -m src.verify_fault_recovery --postgres-bin-dir /path/to/postgresql/bin --redis-binary /path/to/redis-server` inside the active ML environment with Node dependencies installed. The real model is exercised through a local fault proxy; failures are not faked successful inference. See [Stage 4 report](../docs/reports/FAULT_RECOVERY_REPORT.md).

---

# Phase 2 Stage 3 real database and multi-worker acceptance

No ML artifact, training data, notebook, or holdout metrics changed. With installed Node and Python dependencies, run from this directory: `python -m src.verify_idempotency_budget --postgres-bin-dir /path/to/postgresql/bin --redis-binary /path/to/redis-server`. See [Stage 3 report](../docs/reports/IDEMPOTENCY_AND_BUDGET_REPORT.md) for actual results and limits. The earlier Stage 1 PostgreSQL gate now passes in a separate disposable database, and Stage 3 tests real PostgreSQL, Redis and two independent worker processes.

---

# Phase 2 Stage 2 queue acceptance

The frozen model and synthetic holdouts remain unchanged. Run `python -m src.verify_redis_queue` with Docker or `python -m src.verify_redis_queue --redis-binary /path/to/redis-server` with a native Redis executable. The acceptance now starts real Redis/BullMQ/Express/ML, uses in-memory Prisma only, and tests a graceful Redis AOF restart. See [Stage 2 report](../docs/reports/ASYNC_QUEUE_REPORT.md). Real PostgreSQL remains pending.

---

# Phase 2 Stage 1 database test runner

Phase 1 model/data unchanged. See [Stage 1 report](../docs/reports/DATABASE_PERSISTENCE_REPORT.md). With the local virtual environment active, `python -m src.verify_postgres_persistence` runs the HTTP/fixture smoke; `python -m src.verify_postgres_persistence --postgres` needs Docker and runs the new isolated PostgreSQL schema and acceptance checks. Actual PostgreSQL testing remains blocked in this execution environment.

---

# Revenue Recovery ML service — Stages 2–7

This directory implements a reproducible synthetic data simulator, locked group split, training-only EDA, preprocessing, and supervised model training for the action-conditional recovery probability model. The TypeScript backend integrates the locked probability model through a local FastAPI HTTP service, for simulation only. No real payments, customer contacts or external API calls are made. **Synthetic data is not evidence of real recovery effectiveness.**

## Setup

Tested on Python 3.12. Create an isolated environment from this directory.

```bash
python -m venv .venv
# Linux/macOS
source .venv/bin/activate
# Windows PowerShell: .venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
```

## Generate datasets or rerun notebook

```bash
python -m src.generate_data
python -m pytest -q
python -m src.build_data_generation_notebook
```

The notebook builder creates and executes `notebooks/01_data_generation.ipynb` using the Python kernel. It can be opened in Jupyter or VS Code for individual cell execution; the notebook sources import the same reusable generator (no duplicate algorithms). If standalone Jupyter kernel sockets are unavailable (as in the execution sandbox used for this checkpoint), use the socket-free **actual IPython cell execution** mode: `python -m src.build_data_generation_notebook --in-process`. The executed notebook records that mode in metadata and contains real captured tables and a PNG chart. This is not a standalone kernel-run verification. To create an unexecuted notebook: `python -m src.build_data_generation_notebook --no-execute`. To run a small development dataset in a separate directory: `python -m src.generate_data --standard-only --rows 1200 --output-dir /tmp/recovery-dev-data --reports-dir /tmp/recovery-dev-reports`. Do not overwrite the canonical data with development subsets.

## Layout

- `src/config.py`: version, model inputs, supported actions, eligibility and scenarios.
- `src/generate_data.py`: point-in-time simulation, randomized action assignment, sampled outcomes, versioned CSV artifacts.
- `src/validate_data.py`: schema, temporal, label, action and history validations.
- `src/build_data_generation_notebook.py`: reproducible Jupyter notebook generation/execution.
- `notebooks/01_data_generation.ipynb`: dataset generation notebook.
- `data/raw/transactions.csv`: standard synthetic development dataset (50,000 eligible events).
- `data/raw/scenario_*.csv`: four independently seeded 10,000-event robustness holdouts.
- `reports/dataset_manifest.json`: configuration, file hashes, counts and actual validation results.
- `reports/stage2_action_coverage.png`: basic action coverage from notebook.
- `tests/test_simulator.py`: generator, eligibility, reproducibility, temporal, schema and CSV tests.
- `DATA_DICTIONARY.md`: feature and outcome contract, assumptions and limitations.

Use `src.validate_data.read_dataset` to read CSVs so the legitimate checkout stage "n/a" is not interpreted as null. The generator never trains a model. Only the standard dataset may be used to fit and select a model; scenario datasets are held out for robustness testing. In Stage 3, split standard by customer grouping, keep IDs out of predictors, and fit preprocessing on training data only.

## Stage 3: locked EDA and preprocessing

```bash
python -m src.split_data
python -m src.eda
python -m src.preprocess
python -m pytest -q
# Normal standalone Jupyter kernel, if available:
python -m src.build_preprocessing_notebooks eda
python -m src.build_preprocessing_notebooks preprocessing
# Socket-free IPython cell execution alternative:
python -m src.build_preprocessing_notebooks eda --in-process
python -m src.build_preprocessing_notebooks preprocessing --in-process
```

- `data/processed/split_assignments.csv` and `split_manifest.json`: immutable seeded customer-group 70/15/15 split of standard dataset; no label information consulted. Rows: 35,036 / 7,524 / 7,440. Do not regenerate with a new seed or change split after seeing outcomes.
- `src/split_data.py`: verify raw and assignment hashes; customer/transaction coverage and zero overlap. Public functions reject final test access unless explicit allow_test=True. This is a workflow guard, not data encryption.
- `src/eda.py`, `notebooks/02_eda.ipynb`, `reports/stage3_eda_summary.json` and four PNG charts: training-only EDA.
- `src/preprocess.py`, `notebooks/03_preprocessing.ipynb`, `artifacts/preprocessor.joblib`, `reports/preprocessing_manifest.json`: exact 16 inputs to 55 transformed features. Numeric log/scaling, imputation and explicit missing indicators, deterministic categorical domains and hour-cycle encoding. Fit on train; transform validation without refitting. Unknown and invalid values rejected explicitly. Optional fields absent at inference must map to null before supplying the complete DataFrame. Eligibility and OOD handling still need the Phase 1 Node/API adapter.
- `tests/test_preprocessing.py`: grouped-split, schema, leakage control, finite transformation, unknown/optional inputs, training statistics and serialization tests.
- The notebooks contain actual captured output from socket-free in-process IPython execution. Standalone Jupyter startup was not independently verified.

Do not load the reference preprocessor and fit a classifier on transformed train data for cross-validation; instead use a fresh `make_preprocessor()` in a scikit-learn Pipeline for every train fold. Keep feature selection based on the contract and training data. Use customer groups in CV, use train-only out-of-fold predictions if calibrating with CV, validate selected candidates on the validation partition, and evaluate the terminal test + robustness datasets only after fixing the final model/calibration. No final-test or robustness transformations or detailed EDA in Stage 3. Stage 2 already inspected whole-dataset counts for generation integrity; final holdout is not a cryptographically blind data set. Grouped evaluation tests synthetic unseen customers, not chronological drift or real merchants.

## Stage 4: trained probability models

```bash
python -m src.train_models all
python -m src.evaluate_models
python -m pytest -q
# Alternatively, train and evaluate by executing the notebook builders:
python -m src.build_training_notebooks logistic --in-process
python -m src.build_training_notebooks xgboost --in-process
python -m src.build_training_notebooks evaluation --in-process
```

Omit `--in-process` where a normal standalone Jupyter kernel is available. The three delivered notebooks contain actual in-process IPython outputs. The code can be opened in local Jupyter; normal standalone execution was not verified in this sandbox. Re-executing training replaces the corresponding local model artifacts and metadata; run evaluation again afterward.

- **Dummy prior**, **Logistic Regression**, and **XGBoost** are genuinely fitted scikit-learn pipelines. Use the full pipeline with the raw 16-field contract. Each CV fold fits a fresh preprocessing pipeline and classifier. Use four fixed stratified customer-grouped folds on the training partition only. Tune four regularization settings for logistic regression and six tree configurations for XGBoost. Select by pooled training out-of-fold log loss, then refit on all 35,036 training rows. No class weighting, oversampling or early stopping on the outer fold.
- `notebooks/04_logistic_regression.ipynb`, `05_xgboost.ipynb`, `06_model_evaluation.ipynb`: completed training, tuning, feature-gain and evaluation notebooks.
- `artifacts/{dummy,logistic_regression,xgboost}_v1.joblib`: full fitted pipelines; `xgboost_estimator_v1.ubj`: estimator only, needs the matching preprocessing. Only load trusted local artifacts; checksums protect integrity, not against malicious pickle files.
- `data/processed/cv_fold_assignments.csv`, `stage4_oof_*.csv`: train-only fold assignments and chosen models' out-of-fold probabilities for calibration.
- `reports/stage4_*_training.json`: search results, metrics, selected parameters, dependencies, artifact hashes, feature names. `stage4_cv_folds.json`: locked grouped folds. `stage4_validation_metrics.json`, `data/processed/stage4_validation_predictions.csv`, four validation PNG plots: frozen-model validation predictions and subgroup metrics.
- XGBoost 3.5.0 CPU-only package on Linux x86_64, standard xgboost package elsewhere; only the installed Linux CPU setup was verified.

### Actual uncalibrated validation results (7,524 synthetic rows)

| Model | Log loss ↓ | Brier ↓ | ROC-AUC ↑ | Average precision ↑ | Accuracy at 0.5 |
|---|---:|---:|---:|---:|---:|
| Dummy prior | 0.5761 | 0.1938 | 0.5000 | 0.2628 | 73.72% |
| Logistic regression | 0.5433 | 0.1813 | 0.6659 | 0.3988 | 73.84% |
| XGBoost | 0.5235 | 0.1740 | 0.7053 | 0.4504 | 74.79% |

Logistic regression selects C=0.1. XGBoost selects depth 5, 150 trees, learning rate 0.07, minimum child weight 10, lambda 5. XGBoost is the provisional best uncalibrated model by the primary probability metrics. It finds only 12.49% of recovered rows using a generic 0.5 cutoff; accuracy is inflated by the 73.72% negative class. The downstream expected-net-value policy should use the estimated probability, not the illustrative 0.5 cutoff. Average precision is preferred to trapezoidal PR-AUC for tied scores. Mandate-link subgroup estimates are noisier because of lower eligible sample counts; logistic regression has slightly lower Brier loss in that subgroup.

**At the end of Stage 4**, final test and shifted-scenario outcomes had not been evaluated. Stage 5 below completed calibration, validation selection and post-lock final evaluation. OOF scores also select hyperparameters; they are not unbiased external test estimates. All results reflect the synthetic generator and are not evidence of real merchant recovery or higher revenue. Stage 6 adds FastAPI and Node integration. Stage 7 adds complete integration tests and benchmarks.

## Stage 5: calibrated final model, final test and robustness

```bash
python -m src.select_calibrated_model
python -m src.evaluate_holdouts
python -m src.build_calibration_notebooks calibration --in-process
python -m src.build_calibration_notebooks holdouts --in-process
python -m pytest -q
```

On the delivered checkpoint these commands validate/reuse the locked selection and stored holdout evaluation. They do not retune or refit after test evaluation. On a fresh reproduction, first generate the Stage 2 data, Stage 3 split, and Stage 4 trained artifacts/OOF predictions, then run selection and only then holdout evaluation. Do not delete the lock to tune against previously examined outcomes. Any altered model after examining these outcomes needs a new independent evaluation population. Local Jupyter can execute the cells; socket-free IPython output was verified here, not normal standalone kernel startup.

### How selection works

- Calibration uses the 35,036 training OOF predictions from each Stage 4 non-dummy model, with no fitting on validation or test scores. Compare identity (no calibration), Platt-style sigmoid of clipped log odds (fixed weak regularization C=1000), and monotonic isotonic regression. Calibrated outputs clipped to [1e-6, 1-1e-6]; isotonic extrapolates by boundary clipping. Dummy prior is retained unchanged.
- Primary selection criterion: minimum validation log loss, ties broken by Brier then candidate ID. All seven candidates (six selectable, one dummy) are reported. No test/shifted evaluation before writing the immutable selection lock. Stage 4 OOF hyperparameters were selected using the same folds, not nested CV; calibration transfer to the full-training model is approximate.
- Selected: **XGBoost + Platt**. Validation log loss 0.52343401 vs 0.52347725 uncalibrated; Brier 0.17394129 vs 0.17396326. ECE (10 equal-width probability bins) 0.009785 vs 0.010909. The improvement is very small, not proof that calibration is materially beneficial.
- `artifacts/recovery_probability_v1.joblib`: full strict raw-feature predictor including preprocessing, trained estimator and calibration map. `reports/stage5_selection_lock.json`: artifact/hash, model version, selected family/calibration, raw feature and action contract, source and selection report hashes. Load using `from src.select_calibrated_model import load_final_model`, then `model, metadata = load_final_model()`; run `model.predict_proba(raw_feature_dataframe)[:, 1]`. Only trust locally generated artifacts. The wrapper assumes eligible action context; Stage 6 must separately enforce eligibility, fixed offer, input schema, timeouts and safe deferral. No live API or payment operation here.
- `reports/stage5_validation_comparison.json`, `data/processed/stage5_validation_predictions.csv`: all selection evidence. `stage5_holdout_started.json` records the lock before holdout access. `stage5_holdout_metrics.json`, `data/processed/stage5_predictions_*.csv`: frozen holdout results. Five plot PNG files (reliability, proper scoring comparison, shift bias). Notebook 07 and 08 have actual captured outputs.
- Standard test: 7,440 rows / 901 unseen customers, ROC-AUC 0.704547, average precision 0.462804, log loss 0.524155, Brier 0.173879, ECE 0.006559. Dummy log loss 0.577671 and Brier 0.194504. Raw XGBoost log loss 0.524210 and Brier 0.173911. Paired customer-bootstrap calibration-minus-raw log-loss interval [-0.00018047, +0.00007984] includes zero.
- Four shifts: 40,000 additional independently seeded rows. Final model outperforms dummy in log loss and Brier in all five populations. It is not invariant to distribution shifts: lower recovery observed 16.96%, predicted 25.88%; changed behavior observed 29.27%, predicted 26.10%; reduced-discount response observed 21.47%, predicted 25.87%. Reduced discount means weaker synthetic response to the same fixed 15% offer, not a new discount percentage. Calibration slightly worsens log loss versus raw XGBoost in the lower recovery and reduced discount scenarios.
- Report includes 400 paired seeded whole-customer bootstrap resamples per population for log loss and Brier intervals, subgroup metrics by assigned action/failure/method and sample warnings, 10-bin ECE and reliability bin counts. These describe sampling uncertainty under the simulator, not real merchant or simulator-model uncertainty. Do not report actual business revenue improvement from this stage.
- 77/77 cumulative tests passed, including 22 additional Stage 5 checks. Stage 6 below integrates the frozen model; Stage 7 remains (broader integration tests and policy evaluation).

## Stage 6: local inference and Node integration

API is a loopback-only simulation service, not a deployed merchant system. The locked artifact is loaded once at startup with hash checks. Input policy uses strict Pydantic fields, action eligibility, fixed 15% offer, INR paise, finite feature ranges, missing optional features as null, and exact complete eligible candidate set. It never accepts IDs, labels, or unexpected fields. Single requests estimate all eligible actions; batch requests accept 1–64 items and return ordered predictions. Invalid payloads return 422, unavailable model or inference failure 503. The model lock fixes v1 probability semantics and no test data are refit.

```bash
python -m uvicorn app.main:app --host 127.0.0.1 --port 8001
# In another shell, from this directory:
python -m src.ml_inference_smoke
python -m pytest -q
```

The smoke starts its own ephemeral loopback service; no separate server required. Routes: GET /health, GET /v1/model, POST /v1/predict, POST /v1/predict-batch. Request format: `mode: simulation`, `currency: INR`, `discount_percent: 15`, `context` with the 15 model inputs other than action, and `actions` enumerating all eligible actions. A response contains version/hash/family/calibration/action contract/ordered predictions. No external API calls. Do not expose this unauthenticated internal inference API publicly.

Node integration files are `backend/services/mlProbabilityClient.ts`, `backend/agents/strategyAgent.ts`, `backend/agents/executionAgent.ts`, `backend/db/auditSnapshot.ts`. Default ML scoring uses actual decision UTC hour/week, no IDs sent, 2500 ms default deadline covering body read, no heuristic fallback. Reject invalid or incomplete scores and mismatching model release/economics. Fraud, retries and uncertain/overdue contexts are stopped before scoring. Mandate reschedule limited to subscription/mandate context. Financial calculation (simulated): rounded eligible payable amount × P(recovery), rounded to paise, minus fixed estimated intervention cost. Choose largest positive ENV, else no action; preserve candidate evidence without charging hypothetical spend. A budget-state error or insufficient budget safely escalates; cap is per-batch estimated, not atomic across processes.

Audit schema now stores probability source, model version, decision timestamp, candidate evidence and simulation mode; recovery probability nullable where no automated decision is selected. Record new prediction once, use existing audit on repeat execution, do not recompute based on webhook/override/import or fabricate missing probabilities. Legacy imports have unknown provenance unless explicitly labelled. New demo pipeline creates simulated pending outcomes with no external link. Demo outcome updates clear pending expected amount, keep original probability and candidate evidence, and mark `demo_confirmed` rather than real funds. Disabled external link and unsupported 10% override endpoints return 409. Dashboard labels simulation/legacy and model version; admin mutation requires configured local secret. Existing legacy classifier and provider retained for explicit offline comparison, not ML outage fallback.

Actual evidence: 99 Python tests (22 new), 68 Node tests (20 new), 3 dashboard tests, TypeScript typecheck, Prisma generate & validate, dashboard production build all passed. `src.ml_inference_smoke` executed real two-service HTTP with in-memory Prisma delegates, tested confirmed outcome preserving probability, fraud, disabled external link route and ML outage. Direct fixture scores for retry, reminder, discount: 0.3087005880, 0.2228740801, 0.2625879407. Logs `reports/stage6_*.log`. Dashboard build reports a chunk-size warning; Python pytest plugin and npm environment config warnings do not fail tests. No actual DB migration, user credentials, payment links, external LLM requests or production deployment verified. Use Stage 7 for final policy simulation benchmark and broader tests, not the historical biased Monte Carlo.

## Stage 7 — final offline policy benchmark and testing

The frozen model is compared to the guarded retry and legacy offline heuristic using the actual TypeScript ENV strategy. Run from this directory with the virtual environment active:
```bash
python -m src.benchmark_recovery_policy
python -m src.legacy_integration_smoke
python -m src.benchmark_inference_latency
python -m src.build_benchmark_notebooks --in-process
```
The benchmark covers 50,000 fresh synthetic contexts, five scenarios, five new worlds per scenario; it uses a latent simulator independent of prediction scores and common random outcome draws. The primary comparison applies the same virtual daily budget and eligibility to every policy. A complete rerun was byte-identical. See the two final notebooks and [the final report](../docs/reports/ML_MODEL_TRAINING_REPORT.md) for actual values, paired simulation intervals, latency method and limits. Model selection is not repeated. Standalone Jupyter failed to start in this environment; all cells were executed with IPython in-process. 104 Python tests passed. Actual HTTP integration uses in-memory Prisma only; actual PostgreSQL migration and concurrent database reservation are not verified. No actual revenue or production performance claims.
