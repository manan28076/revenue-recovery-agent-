# Recovery probability service

FastAPI serves a frozen XGBoost model with Platt calibration. It estimates recovery probability for each eligible synthetic action; the TypeScript backend owns eligibility, expected-net-value decisions, budgets, and audit persistence. No external payment or messaging provider is used.

## Run

Python 3.12, from `ml-service/`:

```bash
python -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
python -m uvicorn app.main:app --host 127.0.0.1 --port 8001
```

On Windows, activate with `.venv\Scripts\Activate.ps1`. Keep this internal inference API on loopback.

| Endpoint | Purpose |
|---|---|
| `GET /health` | Model availability and locked release identity |
| `GET /v1/model` | Feature and action contract |
| `POST /v1/predict` | Single context, all eligible actions |
| `POST /v1/predict-batch` | Ordered batch (1–64 contexts) |

Requests contain synthetic decision-time features, not customer/transaction IDs. Invalid requests return 422; inference failures return 503. See [data dictionary](DATA_DICTIONARY.md) and [model card](../docs/MODEL_CARD.md).

## Model and evaluation

- 90,000 synthetic examples; standard customer-group split: 35,036 train, 7,524 validation, 7,440 test.
- Train-only preprocessing/grouped cross-validation; compare dummy, logistic regression and XGBoost.
- Fit calibration on training out-of-fold predictions, select by validation log loss, then evaluate frozen holdouts without refitting.
- Standard held-out ROC-AUC 0.7045, log loss 0.5242 and Brier score 0.1739. These are synthetic-model metrics, not real-merchant performance.

`notebooks/` contains the analysis and training workflow; `src/` contains reusable implementation; `artifacts/`, `data/` and `reports/` contain the frozen model and reproducibility evidence.

## Verify the existing checkpoint

```bash
python -m pytest -q
python -m src.verify_frozen_model --portable
python -m src.benchmark_recovery_policy
```

For a fresh independent reproduction, use a separate copy and run the pipeline in order:

```bash
python -m src.generate_data
python -m src.split_data
python -m src.eda
python -m src.preprocess
python -m src.train_models all
python -m src.evaluate_models
python -m src.select_calibrated_model
python -m src.evaluate_holdouts
```

Do not overwrite locked selection or holdout evidence to tune the existing model. Only load trusted local artifacts. The policy benchmark uses simulated outcomes and cannot establish real recovery lift.

[Local integration setup](../docs/LOCAL_SETUP.md) · [Training report](../docs/reports/ML_MODEL_TRAINING_REPORT.md) · [Model portability](../docs/MODEL_PORTABILITY.md) · [Historical engineering notes](https://github.com/manan28076/revenue-recovery-agent-/tree/19183f56818c55f705ba13ea12fc1ba86ae791c8/ml-service)
