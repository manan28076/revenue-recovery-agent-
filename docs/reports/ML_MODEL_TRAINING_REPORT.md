# Revenue Recovery Model — Phase 1 final report
23 December 2026 | Offline simulation checkpoint | Stages 1–7

## What was built
A reproducible supervised, action-conditional recovery-probability model, integrated with the existing expected-net-value policy via a local Python FastAPI service and a typed Node/Express HTTP client. No LLM call is required to predict probabilities. The selected model is XGBoost with a training-fold-fitted Platt-style sigmoid calibrator. The final model is frozen and hash-verified; operational simulation defers rather than inventing a probability on prediction failure. Eligibility checks precede inference. The strategy selects an eligible positive-ENV action under an estimated intervention cap and stores decision-time probabilities, model version, evidence and simulated outcomes separately.

```mermaid
flowchart LR
  A[Synthetic failure context] --> B[Eligibility and diagnosis]
  B --> C[FastAPI: locked XGBoost + calibration]
  C --> D[Node: per-action expected net value]
  D --> E[Budget and action selection]
  E --> F[Simulation-only execution and audit]
  F --> G[Dashboard]
```

## Model evidence
- 90,000 synthetic labelled rows from the original Stage 2 generator: 50,000 standard rows split into 35,036 train, 7,524 validation and 7,440 test, plus 40,000 shifted holdout rows. A grouped customer split prevents overlap between train, validation and final test. Preprocessing is fitted on training only.
- Dummy prior, logistic regression, and XGBoost trained; grouped CV and validation log loss used for selection. Platt and isotonic calibration evaluated before locking the final model.
- The standard independent 7,440-row final test: ROC-AUC 0.7045, average precision 0.4628, log loss 0.5242, Brier score 0.1739, 10-bin ECE 0.0066. Observed recovery rate 26.42%, mean prediction 25.93%. F1 at 0.5 is 0.2263 and recall 0.1399; classification at 0.5 is not the policy objective.
- Four additional 10,000-row synthetic robustness holdouts, kept out of selection. The test paired uncertainty intervals for calibrated vs raw XGBoost span zero, so calibration improvement is not established; in two shifted scenarios calibration worsened log loss. Results and calibration plots in Stage 5 reports.
- All pre-existing Stage 5 model, split and evaluation files remain unchanged.

## Stage 7 — policy comparison
Five scenarios, five new seeds each, 2,000 incoming events per seed: 50,000 total (37,829 eligible; 12,171 blocked). Three policies share the same constraints, action economics and virtual daily intervention budget (₹1,000). The legacy heuristic is explicitly offline; guarded retry retries only when eligible and allowed by the budget. The actual TypeScript decision logic receives the frozen ML probabilities, not latent outcome probabilities. Ground truth comes from a separate random-stream synthetic simulator, with common event uniforms across all policies. Exact conditional expected net value is the primary metric, and 100 repeated outcome draws per world compare simulated realized net value. Each scenario is a separate 10,000-event synthetic experiment; the values are not actual revenue.

| Scenario | Guarded retry expected net (INR) | Legacy expected net (INR) | ML expected net (INR) | ML lift vs retry | ML lift vs legacy |
|---|---:|---:|---:|---:|---:|
| Standard | 1,386,530 | 1,641,470 | 1,861,049 | 34.22% | 13.38% |
| Lower recovery | 842,770 | 1,076,709 | 1,186,068 | 40.73% | 10.16% |
| Higher failure mix | 1,017,293 | 1,423,969 | 1,585,369 | 55.84% | 11.33% |
| Changed behavior | 1,072,406 | 1,605,355 | 1,861,623 | 73.59% | 15.96% |
| Reduced discount response | 1,307,128 | 1,116,662 | 1,430,104 | 9.41% | 28.07% |

Standard: mean simulated realized net values are ₹13.96 lakh (retry), ₹16.37 lakh (legacy), and ₹18.56 lakh (ML). The paired 2.5–97.5% simulated difference interval for ML minus retry is ₹250,989 to ₹654,343; for ML minus legacy, ₹141,532 to ₹305,344. In reduced-discount response, the paired interval vs retry spans zero (−₹26,778 to ₹301,937). Thus positive expected uplift in all five scenarios is not a guarantee of positive realized improvement. The reduced response scenario uses the same 15% offer. Human outcomes and costs are excluded. The simulator family is related to training; these are not external real-merchant validations or causal estimates. An uncapped comparison is included as a diagnostic only. A full independent rerun produced a byte-identical report.

## Actual verification
| Check | Result |
|---|---|
| Python regression | 104 passed |
| Backend Node tests | 71 passed |
| Dashboard tests | 3 passed |
| Backend TypeScript noEmit | Passed |
| Prisma schema validation | Passed |
| Dashboard build | Passed (bundle size warning) |
| Local HTTP end-to-end | Passed; actual Express and FastAPI, in-memory Prisma |
| Eight concurrent inference calls | Identical valid results |
| Duplicate mocked webhook, invalid signature, conflicted transition, snapshot preservation | Passed |
| Live PostgreSQL migration and cross-instance reservation | Not executed / not verified |

All 178 automated tests passed. Smoke tests exercise actual local inference, while persistence is mocked. No database server or Docker executable was available in the test environment. Prior Prisma client generation and schema validation are not database execution. Warnings: pytest plugin deprecation, npm HTTP-proxy config, dashboard bundle size.

## Measured performance
160 timed sequential warm loopback HTTP requests (1,400 contexts), 20 warmups excluded, zero errors. Local FastAPI only; no Node/DB/external network. Batch throughput measures contexts per second in serial batched requests, not concurrent production traffic.

| Request mode | Count | p50 | p95 | p99 | Contexts/sec |
|---|---:|---:|---:|---:|---:|
| Single context | 120 | 23.61 ms | 34.43 ms | 56.17 ms | 39.58 |
| 32 contexts per batch | 40 | 27.07 ms | 33.67 ms | 49.42 ms | 1,134.17 |

Machine-specific results, not an SLA or load test.

## Reproduce the local simulation
Use Python 3.12 with ml-service/requirements.txt, and install Node project and dashboard dependencies from their existing lockfiles. From the project root:
```bash
npm ci
npm test
npx tsc --noEmit
npm --prefix dashboard ci
npm --prefix dashboard test
npm --prefix dashboard run build
```
From ml-service with its virtual environment active:
```bash
python -m pytest -q
python -m src.benchmark_recovery_policy
python -m src.legacy_integration_smoke
python -m src.benchmark_inference_latency
python -m src.build_benchmark_notebooks --in-process
```
The last command reads recorded artifacts and runs all notebook cells in IPython. Standalone Jupyter kernel startup failed in this environment; the in-process execution records real outputs and its mode. All ten notebooks are included and can be opened in Jupyter/VS Code. Latency reruns will naturally differ.

## Primary evidence and future boundaries
- `ml-service/notebooks/01_data_generation.ipynb` through `10_integration_latency.ipynb`: executed data, analysis, training, selection, final test, policy and integration notebooks.
- `ml-service/reports/stage7_policy_benchmark.json`, `stage7_latency.json`, plots and verification logs: actual measured results.
- `ML_MODEL_DEVELOPMENT_HISTORY.md`: full stage history.
- No live payments, customer contact, merchant data, genuine recovery figures, deployment, or production reliability claim. The budget is applied within a batch; durable cross-process atomic reservation and exactly-once behavior are not established. Future research requires genuinely independent labelled data, prospective policy evaluation and real database concurrency validation.

## Resume-safe wording
Built and evaluated an action-conditional XGBoost recovery-probability model with Platt calibration, served through FastAPI and integrated into a TypeScript ENV policy; achieved ROC-AUC 0.705 on 7,440 synthetic held-out records and 34.22% higher expected net value than guarded retry in a 10,000-event standard synthetic benchmark. Validated across 50,000 fresh simulated candidate events and 178 automated tests. Do not label these as real revenue recovered or production performance.
