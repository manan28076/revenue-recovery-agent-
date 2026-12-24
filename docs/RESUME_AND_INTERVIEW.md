# Resume and interview guide

Use only results you can explain and reproduce. Make the synthetic scope explicit.

## Concise resume entry

**Revenue Recovery Model | Python, XGBoost, FastAPI, TypeScript, PostgreSQL, Redis/BullMQ, React**
- Built an action-conditional XGBoost recovery-probability model with Platt calibration and a cost-aware expected-net-value decision policy; evaluated on a grouped 7,440-row synthetic test set (ROC-AUC 0.705).
- Compared locked ML, legacy heuristic and guarded retry over 50,000 synthetic policy events; achieved 34.22% higher expected net value vs guarded retry on the standard 10,000-event simulation (not real recovered revenue).
- Engineered durable asynchronous simulation processing with idempotent admissions, atomic virtual budget reservations, lease-fenced workers, retries, circuit breaker, audit history and dependency monitoring; native 180-job regression completed with zero terminal failures.

## Explain the project in 45 seconds
Payment failures do not all merit another retry. I built a synthetic failure-recovery system that estimates action-specific recovery probability with a calibrated ML model. It compares eligible actions by expected net value, accounting for discount and intervention cost, and enforces a shared virtual budget. I use PostgreSQL as the source of truth, Redis/BullMQ for wakeups, and fenced workers for durable processing. Every simulated action and override is audited. I evaluated prediction quality on unseen synthetic customers and compared the policy with guarded retry. The largest limitation is that the model was trained and evaluated on synthetic data, not real merchant outcomes; the application does not execute payments.

## Questions to prepare
- Why not random transaction split? Prevent the same customer appearing in train and holdouts.
- Why log loss and calibration? The business decision uses probability magnitudes, not a fixed 0.5 threshold.
- Why separate eligibility from inference? Risk rules and action constraints must be enforced before comparing economics.
- How is ENV calculated? Expected recoverable amount minus intervention cost. Discount changes recovery amount, and budget reservation is a separate atomic constraint.
- Why use PostgreSQL and Redis? Durable request and state are authoritative in DB; broker wakeup is replaceable. Reconciliation re-publishes due work.
- How are duplicates prevented? UUID idempotency key + canonical payload, unique constraints, stable attempt IDs, revision and lease fencing.
- What if ML or Redis fails? Bounded retry, shared ML circuit breaker, durable reconciliation. No fake score or external action.
- What does 34.22% mean? Standard synthetic expected net value relative to guarded retry, under a shared virtual budget. It is not actual revenue recovery or a production test.
- What is unknown? Real merchant performance, causal lift, external deployment, cross-browser/device visual QA, full production security and throughput.
