"""Independent acceptance gates for portable inference and experimental refits.

Frozen inference has a very narrow absolute error allowance based on float32
machine epsilon. Fresh training is a different experiment: compare two
same-environment refits and evaluate generalization on the original validation
partition, never substitute the refit for the frozen model.
"""
import numpy as np

from .model_metrics import validate_probabilities

# XGBoost returns float32 probabilities; four machine epsilons allow small
# backend rounding differences plus the fitted calibration step.
PORTABLE_PROBABILITY_ATOL = float(4 * np.finfo(np.float32).eps)
# Engineering non-regression limits on the existing validation partition.
# These are not confidence intervals or evidence of real-merchant performance.
REFIT_METRIC_LIMITS = {"log_loss": 0.01, "brier_score": 0.005, "roc_auc": 0.01}
PORTABLE_METRIC_LIMITS = {"roc_auc": 1e-4, "average_precision": 1e-4,
                          "log_loss": 1e-5, "brier_score": 1e-6,
                          "ece_10_equal_width_bins": 1e-4}


def assert_portable_probabilities(actual, expected):
    expected = np.asarray(expected, dtype=float)
    actual = validate_probabilities(actual, len(expected))
    expected = validate_probabilities(expected, len(expected))
    np.testing.assert_allclose(actual, expected, rtol=0, atol=PORTABLE_PROBABILITY_ATOL,
                               equal_nan=False)


def assert_refit_quality(actual, reference):
    """Fail on meaningful degradation; do not require the same fitted trees."""
    for metric, limit in REFIT_METRIC_LIMITS.items():
        current, baseline = actual[metric], reference[metric]
        if not np.isfinite([current, baseline]).all():
            raise ValueError(f"Nonfinite refit metric: {metric}")
        degradation = baseline-current if metric == "roc_auc" else current-baseline
        if degradation > limit:
            raise AssertionError(f"Refit validation {metric} degraded by {degradation:.8g} (limit {limit})")
