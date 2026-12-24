# Model card — recovery-probability-v1.0.0

## Intended use
Estimate P(synthetic recovery | failure context, eligible recovery action) for a local academic simulation. The score drives expected-net-value comparisons; it is not a binary fraud detector, an actual payment authorization, or a merchant-level real-world prediction.

## Training and evaluation
- Dataset: 90,000 generated synthetic rows (50,000 standard and 40,000 shifted). Standard customer-group split: train 35,036; validation 7,524; test 7,440. Customer and transaction overlaps between partitions: zero.
- Candidates: dummy prior, logistic regression, XGBoost. Train-only preprocessing and grouped train cross-validation; choose on validation log loss. Platt and isotonic calibration compared. Frozen XGBoost + Platt was selected before opening test/shifted holdouts. Calibration fit used train out-of-fold predictions, not test labels.
- Inputs: 16 decision-time features including amount, failure reason, method, attempts, action, time and history category. Labels, recovery timestamps, transaction/customer IDs, and observation window endpoints are not predictors.
- Locked model file: `ml-service/artifacts/recovery_probability_v1.joblib`. SHA-256 `67e5d59165f1e1c6658dc1f4a5e833ddd8f6426cf1880fdafbe2149b9cee529e`. Only load trusted bundled joblib; integrity hash does not sandbox deserialization.

## Frozen synthetic final-test evidence

| Metric | Standard test |
|---|---:|
| Rows | 7,440 |
| ROC-AUC | 0.7045 |
| Average precision | 0.4628 |
| Log loss | 0.5242 |
| Brier score | 0.1739 |
| ECE (10 equal-width bins) | 0.0066 |
| F1 at 0.5 | 0.2263 |

The low threshold F1/recall is important: this is a probability estimator for an economic policy, not a high-accuracy binary classifier. Platt's improvements versus raw XGBoost are not statistically established by the paired clustered intervals; some shifted scenarios worsen log loss. No real merchant labels, external validation, causal estimate, fairness validation, or production calibration.

## Policy
For eligible action a: ENV(a) = calibrated P(recovery | context, a) × recoverable amount(a) − intervention cost(a). Discount changes the recoverable amount. Only positive expected-value eligible actions within the virtual budget are considered; unsafe/unavailable/no-positive-action cases defer or do nothing. The durable worker fences writes and commits a reserved-cost ledger with the synthetic decision. Actual funds stay zero.

The Phase 1 policy experiment compared guarded retry, legacy heuristic and locked ML in five fresh simulated scenarios (50,000 total events). Standard scenario: +34.22% expected net value relative to guarded retry (+13.38% vs legacy). Reduced-discount response had a paired simulated difference interval spanning zero. Synthetic-family assumptions and observational one-step policy horizon limit generalization. Do not claim actual revenue uplift.

## Reproduction and evidence
See `ml-service/notebooks/` (ten executed notebooks), `ml-service/reports/stage5_selection_lock.json`, `stage5_holdout_metrics.json` and `stage7_policy_benchmark.json`. From ml-service run `python -m src.phase2_stage7_model_verify` to load only the existing trusted checkpoint and re-predict all frozen holdouts, compare per-row scores and metrics; no fitting or record modification. The UI reads the same report JSON files through authenticated `/api/model-evidence`.
