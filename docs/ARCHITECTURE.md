# Architecture and correctness boundaries

```mermaid
flowchart LR
  UI[React local dashboard] -->|Bearer + idempotency key| API[Express API]
  API -->|atomic admission| DB[(PostgreSQL: requests, workflow, attempts, audit, budget)]
  RECON[Worker reconciliation] -->|scan due rows| DB
  RECON -->|publish stable wakeup| Q[(Redis / BullMQ)]
  Q --> W[Durable worker]
  W -->|claim lease + fencing token| DB
  W -->|eligible action contexts| ML[FastAPI: frozen XGBoost + Platt]
  ML --> W
  W -->|ENV + atomic budget guard + commit| DB
  UI -->|poll workflow and operations| API
```

1. **Admission:** operator submits an allowed synthetic failure code with UUID idempotency key. PostgreSQL stores the immutable payload and durable workflow transactionally. Repeated identical payload returns same ID; changed payload with same key conflicts.
2. **Wakeup and retries:** Redis is a broker, not authoritative state. The reconciler scans due workflow rows and publishes stable attempt IDs. Lease/fencing prevents old workers committing after supersession. Bounded retries, circuit breaker, durable terminal failures and recovery after process loss. No promised exactly-once external operations.
3. **Model:** eligibility/risk rules precede typed local ML HTTP inference. Validate release identity, returned probabilities, complete action set and action economics. No external LLM or payments. Invalid model response or service outage fails/defer safely; no invented probability.
4. **Decision:** ENV derives from probability, discounted expected recoverable amount, and intervention cost; choose eligible positive value subject to reservation cap. Transaction atomically stores event, audit, provenance, ledger and terminal workflow state. Overrides change synthetic outcomes and append history without editing decision-time model evidence. Real verified amount always zero.
5. **Dashboard:** separate authenticated read/write roles, same-origin assets, simulator, audit, human review, health and latency metrics, offline locked evaluation. The actual receipt ledger is synthetic and not mixed with policy benchmark evidence.

## Key API surface
| Route | Access | Purpose |
|---|---|---|
| GET /api/session | Both roles | Current role |
| POST /api/simulation-jobs | Operator | Durable admission (UUID Idempotency-Key) |
| GET /api/simulation-jobs/:id | Both | Poll persisted workflow |
| GET /api/simulation-jobs/failed | Both | Terminal failure history |
| GET /api/report | Both | Synthetic ledger; real funds always zero |
| GET /api/audit-log | Both | Decision evidence |
| GET /api/model-evidence | Both | Locked offline model and policy metrics |
| GET /api/model-explanation/:transactionId | Both | Read-only TreeSHAP for saved ML inputs; unavailable for older or unscored decisions |
| POST /api/simulate-webhook-event | Operator | Synthetic outcome only |
| POST /api/override | Operator | Audited synthetic review |
| GET /api/override-history/:id | Both | History |
| GET /api/operations | Both | Actual local dependency probes and telemetry |

All user-facing HTTP routes are bound to loopback. The retired real webhook, external link and Q&A routes cannot perform external actions. Legacy evaluation endpoints and source files are preserved for history, not advertised as current ML evidence. Process-local rate limiting and bearer roles are demonstration controls, not production identity/security architecture.


### Phase 3 Stage 1 — explainability

The score client captures the exact feature-only request it transmitted to the locked local model. The strategy attaches that request to the existing probability evidence JSON, which is atomically committed alongside the decision and preserved on overrides or budget deferral. The audit list exposes an availability flag rather than the input snapshot. The authenticated read-only explanation route loads the committed synthetic row, forwards its stored request to loopback `POST /v1/explain`, checks the locked model release, all candidate probabilities, feature coverage and raw margin additivity. A bounded deadline and fast busy response prevent unbounded explanation concurrency. No explanation is required on the normal prediction path. The dashboard fetches explanations only when requested; previous or unscored decisions do not get retrospective guesswork.

TreeSHAP is calculated on the fitted XGBoost transformed columns and then summed by original input feature. Contributions explain the uncalibrated log-odds; the separate Platt-calibrated probability is matched against the stored score. They do not explain causal effects or the economics/budget decision itself.
