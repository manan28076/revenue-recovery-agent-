"""Stage 5 calibration primitives; fit only against chosen Stage 4 train OOF scores."""
from __future__ import annotations
import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.isotonic import IsotonicRegression
from .model_metrics import validate_probabilities, positive_probability, metrics

EPS = 1e-6
METHODS = ("identity", "platt", "isotonic")
N_BINS = 10


def logit_scores(p):
    p = np.clip(validate_probabilities(p, len(p)), EPS, 1-EPS)
    return np.log(p/(1-p)).reshape(-1, 1)


class ProbabilityCalibrator:
    """Identity, sigmoid of log-odds (Platt-style), or monotonic isotonic map."""
    def __init__(self, method):
        if method not in METHODS:
            raise ValueError("Unknown calibration method")
        self.method = method

    def fit(self, p, y):
        y = np.asarray(y)
        if y.ndim != 1 or set(y.tolist()) != {0, 1}:
            raise ValueError("Calibration requires both binary outcome classes")
        p = validate_probabilities(p, len(y))
        self.mapping_ = None
        if self.method == "platt":
            # Fixed weak L2 regularization, never selected using validation/test.
            self.mapping_ = LogisticRegression(C=1000, solver="lbfgs", max_iter=1000)
            self.mapping_.fit(logit_scores(p), y)
            if self.mapping_.coef_[0, 0] < 0:
                raise ValueError("Unexpected decreasing Platt mapping")
        elif self.method == "isotonic":
            self.mapping_ = IsotonicRegression(increasing=True, out_of_bounds="clip",
                                                y_min=EPS, y_max=1-EPS)
            self.mapping_.fit(p, y)
        self.n_fit_ = len(y)
        return self

    def predict(self, p):
        if not hasattr(self, "n_fit_"):
            raise ValueError("Calibrator is not fitted")
        p = validate_probabilities(p, len(p))
        if self.method == "identity":
            return p
        if self.method == "platt":
            q = self.mapping_.predict_proba(logit_scores(p))[:, 1]
        else:
            q = self.mapping_.predict(p)
        return validate_probabilities(np.clip(q, EPS, 1-EPS), len(p))

    def describe(self):
        out = {"method": self.method, "fit_rows": self.n_fit_,
               "calibrated_probability_clip": [EPS, 1-EPS] if self.method != "identity" else None}
        if self.method == "platt":
            out.update({"slope": float(self.mapping_.coef_[0, 0]),
                        "intercept": float(self.mapping_.intercept_[0]), "C": 1000})
        elif self.method == "isotonic":
            out.update({"knots": len(self.mapping_.X_thresholds_), "out_of_bounds": "clip"})
        return out


class RecoveryProbabilityModel:
    """Complete predictor: strict raw-feature pipeline + immutable calibration map.

    This wrapper is for eligible action predictions only; policy/API eligibility,
    economic limits and external actions are not implemented here.
    """
    def __init__(self, base_model, calibrator, model_version):
        self.base_model = base_model
        self.calibrator = calibrator
        self.model_version = model_version
        self.classes_ = np.array([0, 1])

    def predict_proba(self, X):
        p = self.calibrator.predict(positive_probability(self.base_model, X))
        return np.column_stack([1-p, p])


def calibration_bins(y, p, n_bins=N_BINS):
    y = np.asarray(y)
    if y.ndim != 1 or not len(y) or not np.isin(y,[0,1]).all() or n_bins < 2:
        raise ValueError("Invalid calibration inputs")
    p = validate_probabilities(p, len(y))
    index = np.minimum((p*n_bins).astype(int), n_bins-1)
    out = []
    for i in range(n_bins):
        mask = index == i
        n = int(mask.sum())
        out.append({"lower": i/n_bins, "upper": (i+1)/n_bins, "n": n,
                    "mean_predicted": float(p[mask].mean()) if n else None,
                    "observed_rate": float(y[mask].mean()) if n else None})
    return out


def probability_report(y, p):
    m = metrics(y,p)
    bins = calibration_bins(y,p)
    m["ece_10_equal_width_bins"] = float(sum(b["n"]*abs(b["mean_predicted"]-b["observed_rate"])
                                           for b in bins if b["n"])/len(y))
    m["calibration_bias"] = float(np.mean(p)-np.mean(y))
    m["reliability_bins"] = bins
    return m
