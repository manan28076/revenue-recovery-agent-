# Final repository polish — verification

Scope: documentation and presentation, CI workflow, and a public static recorded example. No changes to the model, backend runtime, migrations, database/Redis settings, auth tokens, or payment integrations.

## Local verification on 24 December 2026

- Backend: 128/128 tests with no project .env and no PostgreSQL/Redis service.
- Dashboard: 28/28 tests.
- Python: 113/113 tests, one deprecation warning.
- TypeScript check and dashboard production build passed.
- Portable frozen-model verification: 47,440 holdout predictions recomputed; maximum absolute difference 1.11e-16, frozen model hash unchanged.
- Measured test evidence and model dependencies remain at their original paths. Root historical reports moved into docs/reports.

The external review's 51/60 result is from an unknown exact checkout/environment; no individual failure output was supplied. The present backend suite has 128 tests, so this does not identify or independently resolve those nine failures.

GitHub Actions includes three jobs: Node/dashboard, PostgreSQL/Redis integration, and Python/model. The service job provisions disposable PostgreSQL and Redis containers, generates fresh local tokens in an ignored .env, applies migrations, checks ORM reads and zero real objects, then runs the existing live BullMQ queue/deduplication/worker smoke test. It is not a full cloud end-to-end test. Those service containers and the hosted Actions badge have not been run by the code author; inspect the first Actions run after pushing.

## Hosted evidence and public walkthrough

The hosted backend and authenticated dashboard were demonstrated by the maintainer. The new `dashboard/public/demo.html` is a static, credential-free record of the same synthetic run. It must be redeployed to the existing **new demo** Vercel project before its public URL works; no backend deployment is necessary to serve the static recording. Keep existing production projects unchanged. Do not publish any operator or viewer secret in source, screenshots, or the Vercel public environment.
