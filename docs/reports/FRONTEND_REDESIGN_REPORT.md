# Revenue Recovery Model — frontend redesign

**Status:** complete implementation and functional verification for the local synthetic environment.

## What changed

The React dashboard has been redesigned as a professional recovery operations console. The visual system uses a dark slate/teal navigation rail, light neutral workspace, restrained typography, consistent cards, status colors, accessible focus rings and page layouts that adapt to smaller screen widths. Charts are drawn from the API totals using accessible numeric labels rather than fake time-series data. No remote fonts or images are required.

### Workspaces

| Workspace | Implemented behavior |
|---|---|
| Overview | Actual API-derived audited failures, amount at risk, expected net value, simulated outcomes, actual funds and budget reservation. Outcome donut, diagnosis and policy bars, recent decisions, simulated amount by action. |
| Audit trail | Search by transaction ID, raw or readable failure cause/action, and outcome; outcome filter; 10-record pagination; expandable individual decision details; origin/model provenance; original value and costs; outcome/override controls; audited override history. |
| Human Review | The same decision inspector, scoped to escalated or failed records. Sidebar count comes from the current audit snapshot. |
| Operations | Existing real dependency probes, queue and job status, latency, worker information, circuit state and failed jobs with the refreshed design. |
| Model evidence | Dedicated offline evidence screen: held-out ROC-AUC, average precision, log loss, Brier score, calibration error, model version, artifact hash and comparative policy results. Frozen evidence is separate from changing local reports. |

The simulator preserves the existing durable admission, idempotency-key persistence, job identity checks, polling, timeout/retry handling, failed-job history and explicit synthetic-only outcomes. It remains mounted while an operator navigates between pages, and completed simulations take the operator to the audit trail.

## Near-real-time behavior and access

- Session authorization, report and audit records refresh together every five seconds. One request batch can run at a time; a pending refresh is coalesced and run after the active batch completes.
- A manual Refresh control and last-successful-update timestamp are provided. A failed refresh displays a stale-data notice rather than fake success; authorization rejection removes the token and clears protected report and audit data. Disconnect aborts outstanding refresh requests and clears the session.
- Simulator status polls every 750 ms while a job is tracked; displayed messages are based on acknowledged job states and actual outcomes. No fabricated progress percentage.
- Operator pages expose existing synthetic controls; viewers can read but not mutate. Overrides still require a reason. External payment links and actual funds remain disabled.
- Client-side filtering and pagination do not reduce the backend audit response size. No new backend endpoint or model change was required.

## Verified results

| Check | Result |
|---|---|
| TypeScript + Vite production build | Passed |
| React / Vitest UI suite | 22/22 passed, 6 test files |
| Native local acceptance gate | 69/69 passed |
| React DOM acceptance backed by real local HTTP | 1/1 passed |
| New behavior regression coverage | Search/filter/pagination, API-derived amounts/review navigation, stale data, disconnect/abort, coalesced polling, authorization rejection |
| Previous backend, ML artifacts, datasets, notebooks, historical reports | Byte-for-byte identical to prior completed Phase 1/2 ZIP |

The native verifier started fresh disposable PostgreSQL, Redis, FastAPI, API and a background worker. The HTTP-backed UI acceptance exercised viewer/administrator session behavior, frozen model evidence, zero actual funds, read-only audit, native service health, disconnect and token removal, synthetic ML workflow completion, decision inspection and operator override persisted in the database. The final database report verified exactly two synthetic decisions, simulated recovered amounts and zero verified real funds. No live merchant or real payment action was used.

Evidence: `ml-service/reports/frontend_refresh/build.log`, `ui_tests.log`, `native_final_gate.log`, `native_final/dashboard_native_ui.log`, and `native_final/security_metrics.json`. Previous training and evaluation reports remain intact; retraining is unnecessary for frontend-only changes.

## Run the redesigned dashboard

Follow the existing local setup in README.md. Rebuild the dashboard from the repository root using:

```bash
npm --prefix dashboard ci
npm --prefix dashboard run build
```

Start the local ML service, background worker, and API using the README commands; open http://127.0.0.1:4000 and use a generated local operator/viewer token from your local .env file. For UI development, the existing Vite development command proxies local API requests.

## Scope and limitations

- Live local monitoring uses polling, not WebSockets or server-sent events.
- Real HTTP and component interactions were tested. A functioning Chromium/browser rendering engine was unavailable in the execution environment; pixel-level visual inspection, touch behavior and subjective animation smoothness were not verified. The responsive CSS is implemented, but should be inspected manually at desktop/tablet/phone widths.
- The ML outputs and financial amounts are synthetic. No real-merchant validation, live revenue recovery, or production readiness is claimed.
- The visual design, layout, labels, grouping, page size, and color system were selected for the user without imposing a pre-existing proprietary product interface.
