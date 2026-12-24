# Synthetic recovery data contract — v1.0.0

## Prediction task

At decision time t (immediately before assigning a link-based action), estimate P(Y=1 | X=x, A=a) among eligible transactions. Y=1 means that the **simulated** payment for that action is collected after t, before its link expiry and by t + 168 hours. Y=0 means it was not recovered by that definition. Every generated record is fully observed by its horizon in the simulator: no censored pending rows are labelled negative. One randomly assigned link action and one Bernoulli outcome are observed per synthetic transaction. Alternative actions are not observed for that transaction. The synthetic data cannot establish real treatment effects, calibration or production ROI.

The four action labels match backend/types.ts. They refer to test-mode payment-link settings, not actual direct charges, reminders sent, or mandate reschedulings. The observation window is seven days; the action expiry is 1, 168, 168 and 72 hours respectively for retry_payment, send_nudge, nudge_with_discount and reschedule_mandate. Current discount stays at 15%; INR is the only simulated currency. Do not extrapolate to other currencies or discount percentages.

## Model inputs (explicit allowlist in src/config.py)

| Field | Type and valid range | Inference source / missing handling |
|---|---|---|
| amount_paise | integer, 1,000–20,000,000 paise (synthetic support) | PaymentEvent.amount. No implicit rupee conversion; validate ranges. Other amounts should be flagged out-of-distribution, not silently clipped by inference. |
| attempt_count | int, 0–2 after policy gate | PaymentEvent.attempt_count; >=3 gated before prediction. |
| days_overdue | nullable int, 1–30 for admitted invoices | PaymentEvent.days_overdue; missing for other failure types. >30 gated. |
| diagnosis_confidence | float, 0.5–1 | ClassificationResult.diagnosis_confidence; lower confidence gated. It is not a recovery probability. |
| frustration_score | nullable float, 0–1 | ClassificationResult.frustration_score, unavailable -> missing. Synthetic proxy is noisy, not ground truth about people. |
| previous_recovery_attempts | nullable nonnegative int | Optional PaymentEvent.previous_recovery_attempts; prior actions before t, not current. Missing if field unavailable; no assumed zero. |
| hour_of_day_utc | int, 0–23 | UTC decision-time clock, not DB ingestion timestamp. |
| status | categorical, failed/abandoned/overdue | PaymentEvent.status; pre-decision only. Not terminal audit status. |
| failure_code | categorical | Exact seven FailureCode values in backend/types.ts. |
| root_cause | categorical | Exact seven RootCause values in backend/types.ts; imperfect diagnosis simulated independently of outcome. |
| payment_method | categorical, card/upi/netbanking/wallet/emandate | PaymentEvent.payment_method. |
| checkout_stage | categorical, otp/payment_selection/review/completed_form/n/a | PaymentEvent.checkout_stage. n/a is a real category; CSV reader preserves it. |
| is_subscription | bool | PaymentEvent.is_subscription. |
| customer_payment_history | nullable categorical, high_success/low_success/new_customer | Optional PaymentEvent.customer_payment_history. In simulation, based on settled pre-study payments and matured previous recovery observations. In application optional as schema does not guarantee it; missing if unavailable. |
| recovery_action | categorical | One candidate from validated eligible actions (see below). |
| day_of_week_utc | categorical Monday–Sunday | UTC decision-time clock. |

The feature schema uses amount_paise for clarity, mapped from backend amount (already stored in paise). Required fields except the explicitly nullable set must be present in inference. Unknown categories and out-of-distribution cases require explicit validation/handling during Stage 3 and Stage 6.

## Other CSV columns (NOT predictive inputs)

| Field | Meaning |
|---|---|
| transaction_id | Unique synthetic event ID, includes scenario namespace. Used for integrity only. |
| customer_id | Synthetic customer ID, repeated between events in the same scenario; group identifier only. |
| scenario | standard or one of four named robustness shifts. Never an input feature. |
| data_source | Always synthetic. |
| currency | Always INR, a constant scope guard (not a predictor). |
| prediction_at | ISO UTC decision timestamp; only the derived UTC time fields are used as predictors. |
| observation_end_at | prediction_at + 168 hours; used for label maturity checks. |
| recovered_at | nullable ISO UTC timestamp; present only when simulated successful; post-decision. |
| eligible_action_count | Number of eligible options at t (3 or 4). |
| action_propensity | 1 / eligible_action_count under the randomized synthetic policy. Metadata for bias analysis, not a predictor. |
| discount_percent | 15 for discount link, otherwise 0; completely determined by action, not an additional learnable feature. |
| action_expiry_hours | 1, 72 or 168, determined by action. |
| intervention_cost_paise | 800/1500/1500/1000 based on existing app constants; used in ENV later, not an input feature. |
| recovery_success | Target: 0 or 1. |

The allowlist excludes latent simulator probabilities, customer tendencies, underlying (unobserved) true causes, identifiers, post-action fields, scenario labels and metadata. In particular, existing audit RecoveryProbability/AmountRecovered are not predictors.

## Eligibility before prediction

- No suspected-fraud recovery actions, including raw fraud code even if classification differs.
- Retry count ceiling 3; diagnosis confidence at least 0.5; overdue cases older than 30 days excluded.
- For eligible contexts, all three ordinary link options are selectable. reschedule_mandate additionally requires a subscription and raw or predicted mandate evidence. This is a proposed conservative Phase 1 eligibility contract; existing strategy currently lacks the fourth-action gate and Stage 6 must reconcile it.
- Excluded events are counted by reason but not assigned a 0 label. No actual charge or customer communication is performed.
- No-action and manual review are outside the supervised label scope. The daily budget and positive ENV are applied by the existing policy later, not used to choose simulator assignments.

## Generation assumptions (not real-world evidence)

- 50,000 eligible labelled rows in standard data, 6,000 synthetic customer profiles; four shifted independent scenarios have 10,000 eligible rows each and 2,000 customer profiles; IDs never overlap.
- Random recurring customers: log-normal amount centers; log-normal transaction amounts with an invoice multiplier and clipped simulator support. Positive exponential interarrival times produce strictly increasing UTC decision timestamps.
- Configurable categorical failure weights; varied payment methods, imperfect diagnosis and confidence, probabilistic attempt counts, and noisy frustration scores.
- Initial artificial ordinary-payment history: some new customers have zero history, others have Poisson-sized histories with Bernoulli successes. Prior simulated recovery labels enter history only at maturity (t + 168h); pending observations are not used. History band is high_success when settled success rate >= 0.65, low_success otherwise. Prior actions count is available immediately because actions are assigned before t. Both history features are masked together in 45% of standard observations and 70% of changed_behavior observations; frustration masked in 12% of contexts. These are deliberate missingness assumptions, not measured rates.
- A separately written log-odds matrix plus nonlinear amount, attempts, latent customer, frustration, time and action interactions determines P(Y=1). Parameters are illustrative, not estimated from merchants or copied from the backend estimator. Bernoulli sampling avoids deterministic threshold labels. Successful collection timestamps are sampled within action expiry (beta-shaped delay).
- Uniform assignment of one eligible action creates known propensities without using ENV or a fitted model. It does not justify causal extrapolation to observational/real data.
- shifted scenarios: lower recovery (-0.65 log-odds), more difficult failure mix, changed customer/action response and missingness, reduced discount response (-0.85 log-odds).
- Reproducibility: explicit seeds per scenario, deterministic starting time, stable CSV serialization, dataset version and SHA-256 in manifest. Data generation validates both in-memory and reloaded CSVs.

## Evaluation plan (Stage 3 onwards)

Use group-aware splitting on the standard dataset, with customer identifiers excluded from features. Fit transforms only on training data; use validation/cross-validation for selection and calibration; final test data and robustness scenarios only for final evaluation. No classifier training or calibration performed in Stages 2–3. Stage 3 locked a seeded customer-group split and fit only the preprocessing transforms on the training partition. Generation validates data mechanically (including label representation), not predictive quality. If deployment eventually has authorized real outcomes, validate temporal and action-population shifts, actual eligibility and observation horizons before any use.

## Stage 3 transformation contract

The model input DataFrame must contain exactly the 16 declared feature columns. `feature_frame` selects these explicitly from raw records; `normalize_features` rejects missing required columns, extra/undeclared columns, malformed numerics and unknown category values. Optional unavailable values should be represented as null. All numeric ranges reflect the v1 eligible synthetic scope. Fraud and action eligibility are policy gates, not learned decisions.

- log1p(amount_paise) and log1p(imputed previous_recovery_attempts), then standard scaling. StandardScaler uses training moments.
- attempt_count and diagnosis_confidence standardized.
- days_overdue missing -> 0 sentinel plus missing flag, standardized; frustration_score and previous_recovery_attempts training medians plus explicit missing flag.
- hour_of_day_utc -> sin/cos of 2*pi*hour/24.
- one-hot encode all declared categorical domains, including explicit missing history; bool is normalized to true/false. Unknown categories raise an error rather than silently extrapolating.
- Stable transformed width: 55. Constant/rare indicator columns are retained so the feature order remains consistent. The scaler and imputer are fitted only on training data. Use a fresh preprocessing instance per CV fold.
- A missing optional field in Node/FastAPI must be explicitly mapped to null. Mandatory/unknown/invalid or out-of-scope inputs should safely defer during Stage 6 instead of receiving a fabricated probability.
