# Phase 3 · Stage 1 — Explainable ML with TreeSHAP

## Status: implemented and verified in the local synthetic environment

The previous Phase 1/2 application and redesigned dashboard are the starting checkpoint. This stage improves explainability without training a new model, changing the frozen probability estimator, or altering the recovery strategy and virtual budget.

## Implementation

- **Exact TreeSHAP** using XGBoost's native `Booster.predict(pred_contribs=True, approx_contribs=False)`. This implements TreeSHAP without adding a redundant third-party SHAP package. The transformed feature contributions are summed back into all sixteen original input-feature groups, accounting for category encoding, missing indicators and cyclical time features.
- Verified numerically that the base raw margin plus all feature contributions reconstructs the raw XGBoost margin; the sigmoid of that margin matches the underlying raw probability; the full locked model's Platt calibration matches the previously recorded probability.
- `POST /v1/explain` accepts the same strict, complete eligible synthetic action set as the existing inference route. A non-blocking explanation guard rejects another concurrent explanation rather than accumulating unlimited requests; ordinary inference remains independently callable. The two operations share a short model lock.
- Model score client records the exact feature-only request it sent. It contains no transaction/customer identifiers or real payment credentials. The strategy persists this snapshot with immutable probability evidence in its existing JSON column. No database migration is needed. The existing audit, decision, budget and workflow commit remains authoritative.
- `GET /api/model-explanation/:transactionId` is a protected read endpoint for both local roles. Only synthetic decision records are eligible. It uses the stored request, not reconstructed features or client-supplied values. It validates frozen model version and hash, candidate set and calibrated probabilities, feature coverage, finite numeric values and grouped additive consistency. Deadline and loopback-only destination restrictions apply; the path has a bounded telemetry label.
- The redesigned dashboard's expandable audit details include an on-demand **Explain prediction** control, action selector, calibrated and raw probabilities, raw base/final log-odds, and signed feature bars. No fallback fabricated explanation. Older records without the exact prediction snapshot, fraud/unscored cases, and unavailable service conditions have explicit messages. The audit-list response removes the full request snapshot and instead includes an availability flag.
- Offline global diagnostic, reproducible plotting script, JSON and chart. New executed Jupyter notebook: `ml-service/notebooks/11_phase3_stage1_model_explainability.ipynb`. Its code cells execute actual model calculations and show data-driven global evidence. The notebook was executed through IPython in-process, not a separate Jupyter kernel.

## Offline results

Fixed sample of 1,024 rows from the existing 7,524-row synthetic validation partition, random seed 20261224. This is a descriptive diagnostic, not an independent test or a tuning procedure. No holdout used for selection.

| Result | Measured value |
|---|---:|
| Explained validation rows | 1,024 |
| Transformed feature columns | 55 |
| Raw feature groups | 16 |
| Maximum absolute grouped SHAP additivity error | 0.0000017481871 |
| Locked model SHA-256 | 67e5d59165f1e1c6658dc1f4a5e833ddd8f6426cf1880fdafbe2149b9cee529e |

Five highest mean absolute grouped contributions on this sample (uncalibrated log-odds):

| Feature | Mean absolute grouped TreeSHAP |
|---|---:|
| Recovery action | 0.29929 |
| Frustration score | 0.22086 |
| Attempt count | 0.16879 |
| Failure code | 0.14644 |
| Customer payment history | 0.14145 |

Ranking depends on the synthetic sample and model; these are not probability-point changes, real-world feature importance or causal effects. Grouped sums are not recomputed group Shapley values. Platt calibration is shown separately; decision policy also uses recoverable amount, cost and atomic budget enforcement.

## Verification

| Gate | Outcome |
|---|---|
| TypeScript typecheck | Passed |
| Backend unit/contract tests | 123/123 passed |
| Python ML/inference tests | 107/107 passed |
| Dashboard unit tests | 25/25 passed |
| Dashboard production build | Passed |
| Existing native security and workflow acceptance | 69/69 passed |
| Native HTTP-backed UI integration with new explanation coverage | 1/1 passed |
| Executed explanation notebook | Passed |

Native integration ran actual disposable PostgreSQL, Redis, FastAPI with the frozen XGBoost model, Express API, durable worker, and React DOM acceptance. It exercised the newly persisted request, TreeSHAP response, three original eligible actions, sixteen signed contributions, read-only authenticated viewer access, unauthorized rejection, no request snapshot exposure in the audit listing, post-override match to immutable original candidate probabilities, and zero actual verified revenue. It also retained prior viewer/worker/override checks. No mocked model values in the native integration. Unit tests cover malformed/non-additive, wrong release, different probability, duplicate/missing features and actions, timeout, historical/unscored availability, and frontend error behavior as appropriate.

Evidence files: `ml-service/reports/phase3_stage1/` (typecheck, backend, Python, UI, build, global diagnostics, notebook, gate and native UI logs). Previous locked model, datasets, preprocessing, original training notebook and benchmark reports remain byte-identical to the preceding release.

## Run or reproduce

Use README local setup and generated local roles. Run any non-fraud ML-scored synthetic simulation, expand the audit row and request the explanation. Choose different candidate actions. Viewer can inspect explanations but cannot mutate the decision.

From `ml-service` with the existing pinned venv:

```bash
python -m src.phase3_stage1_explain
python -m src.build_phase3_stage1_notebook
python -m pytest -q
```

From project root:
```bash
npm test
npm run verify:types
npm --prefix dashboard run build
npm --prefix dashboard test
```

## Decisions and limitations

- Native exact TreeSHAP implementation rather than adding a separate SHAP dependency. The feature grouping, fixed diagnostic sample and 5e-5 additivity tolerance were chosen for a transparent, reproducible diagnostic.
- Explanations are computed on demand, not materialized historical SHAP arrays. Old decisions lacking their actual inputs are intentionally not reconstructed; if model release changes, an explanation for that historical release will require access to its original artifact. The current route only supports the frozen v1 release.
- Grouped raw score attributions do not imply explanations for economic or budget decisions, calibrated percentage-point effects, or causes of recovery. Synthetic only, no actual merchant data, no live payment changes.
- Functional DOM integration verified the UI; browser rendering and cross-device visual evaluation are still not verified because the local Chromium executable was unavailable. No claim of production security, latency SLA or real-world performance.

Next planned phase stage: **Data drift and model performance monitoring**.
