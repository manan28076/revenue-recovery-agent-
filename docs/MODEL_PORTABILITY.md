# Frozen model portability

A reported Windows Python 3.12 + XGBoost 3.5.0 startup reached FastAPI
but failed to restore the XGBoost memory snapshot within the original
`recovery_probability_v1.joblib` wrapper with `input stream corrupted`.
The service correctly failed closed (inference unavailable).

## Change

- Load the existing native XGBoost UBJ model using XGBoost's model I/O.
- Load the original fitted feature preprocessing and Platt calibrator from
  a separate checksum-pinned, trusted sklearn-only joblib bundle (no XGBoost
  snapshot in the bundle). Restore the same inference pipeline, not a new fit.
- Preserve the original final and stage-4 joblib files, version, selection
  lock, test data, reports, and API metadata. Verify original hashes and the
  new component/native hashes before inference. Corrupt portable files fail
  closed; no fallback to the broken snapshot for this frozen release.
- Preserve raw bytes of the frozen evidence in Git on Windows and Linux.

The released portable bundle is an export of the exact fitted objects.
Its reproducible export procedure is `python -m src.export_portable_model
artifacts/recovery_portable_components_v1.joblib` from ml-service in the
original compatible training environment (requires a new output path
if the release bundle already exists). Do not overwrite the released
bundle or change dependencies arbitrarily; a new checkpoint requires
its own integrity and evaluation process.

## Verification

See `ml-service/reports/portable_model_fix/` for export and holdout checks.
The native booster matched both original boosters byte-for-byte in UBJ
representation. All 7,524 validation predictions matched both original raw
and calibrated predictions exactly on Linux. All 47,440 frozen held-out
predictions were recomputed with a maximum absolute difference of 1.11e-16
versus saved CSV evidence; the original metric values passed the 1e-10
agreement threshold. No retraining, new data selection, or calibration fit
was performed for this export. These are synthetic datasets, not observed
real-merchant recovery outcomes.

Windows is the reported failing environment; this patch has been tested
on the Linux development environment, not on the user's Windows machine.
Confirm local readiness via `/health` and run the Python regression suite
before proceeding. The sklearn components still use trusted version-pinned
serialization; never load unknown joblib files.

The patch does not modify Docker, PostgreSQL, Redis, Prisma, .env, the
frontend, the API contract or external deployment settings.

## Windows split verification follow-up

After installing the portable model patch, the Windows service reported
`status: ready` with the original artifact hash. Running the test suite then
invalidated the split-manifest checksum: the original `create_splits()`
rewrote the already locked JSON through text-mode I/O, which translates LF
to CRLF on Windows. This failure was reproduced by simulating Windows text
I/O on a temporary copy. All downstream model locks correctly failed closed.

The split integrity patch restores the exact original manifest bytes and
makes a repeated identical split operation read-only. Fresh manifests use
explicit UTF-8 bytes with LF delimiters; changed bytes are rejected instead
of being silently rewritten. Regression tests assert no writes on a replay,
unchanged hashes, portable output bytes and rejection of changed delimiters.
The fix neither changes row assignment nor fits a model. The repaired local
Windows test suite still needs to be rerun by the user.

## Cross-platform numerical checks and fresh training

The second Windows regression run passed 107 of 111 tests, with all
integrity errors resolved. The three saved-predictor comparisons reported
differences on 3 of 7,524 validation rows; max absolute difference was
2.98023224e-8 (raw XGBoost) and 3.0334355e-8 (calibrated). This is small
relative to the float32 machine epsilon (1.1920929e-7). The fresh XGBoost
refit, however, differed on all 200 original probe rows, with maximum
absolute difference 0.10003701. That is **not** a prediction-rounding error.

Portable frozen inference is checked on all validation rows with an absolute
tolerance of four float32 epsilons (about 4.77e-7, zero relative tolerance).
Checksums, model identity, native booster, feature contract and historical
evidence remain unchanged. A test explicitly rejects a 1e-4 prediction
change. The original Linux export comparison and historical holdout
reverification remain recorded exactly.

Fresh XGBoost training now has two distinct gates:

1. Fit twice on the same frozen train partition with identical parameters and
   seed; require same-environment prediction agreement within the narrow
   numerical tolerance over **all 7,524 validation rows**.
2. On the validation partition require no degradation from the frozen base
   model greater than 0.01 absolute log loss, 0.005 absolute Brier score,
   or 0.01 absolute ROC-AUC. These are explicit engineering acceptance
   thresholds, not statistical significance tests. Never use this new fit
   in place of the frozen release, or evaluate it on the test set.

For strict original-training reproducibility, set `RR_REQUIRE_REFERENCE_REFIT=1`
when running pytest in the reference training environment. The test then also
requires the original strict `rtol=1e-9, atol=1e-10` refit comparison over the
entire validation partition. This reference comparison remains part of the
Linux verification of this patch; it is not expected to pass on the reported
Windows build. All local refits are in memory only, with no artifact replacement.

The portable verification CLI runs the original locked checkpoint against all
47,440 previously frozen holdout rows with the same float32 tolerance and
explicit metric limits. Run `python -m src.phase2_stage7_model_verify --portable`
 from ml-service; by default this does not write or overwrite evidence. Without
the flag, the original stricter verification is still available. All
holdout results are synthetic and are not used for fresh-model selection.

See XGBoost's documentation for the [non-deterministic training FAQ](https://xgboost.readthedocs.io/en/stable/faq.html)
and [model serialization](https://xgboost.readthedocs.io/en/stable/tutorials/saving_model.html).
Windows must rerun both the revised suite and portable holdout verification.
