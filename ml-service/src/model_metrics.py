"""Probability and threshold metrics; pure helpers shared by training and evaluation."""
import numpy as np
from sklearn.metrics import (accuracy_score, balanced_accuracy_score, precision_score, recall_score,
    f1_score, confusion_matrix, roc_auc_score, average_precision_score, precision_recall_curve,
    auc, log_loss, brier_score_loss)

def validate_probabilities(p, n: int) -> np.ndarray:
    p = np.asarray(p,dtype=float)
    if p.shape != (n,) or not np.isfinite(p).all() or ((p<0)|(p>1)).any():
        raise ValueError("Invalid positive-class probability vector")
    return p

def positive_probability(model, X):
    classes=np.asarray(model.classes_)
    if set(classes.tolist()) != {0,1}:
        raise ValueError("Expected binary class labels 0 and 1")
    return validate_probabilities(model.predict_proba(X)[:,int(np.where(classes==1)[0][0])],len(X))

def metrics(y,p,threshold=.5):
    y=np.asarray(y)
    if y.ndim!=1 or not len(y) or not np.isin(y,[0,1]).all():
        raise ValueError("Expected nonempty binary targets")
    if not 0<threshold<1:
        conceptual = "Threshold must be strictly between zero and one"
        raise ValueError(conceptual)
    p=validate_probabilities(p,len(y))
    decision=(p>=threshold).astype(int)
    two=np.unique(y).size==2
    tn,fp,fn,tp=confusion_matrix(y,decision,labels=[0,1]).ravel()
    if two:
        precision,recall,_=precision_recall_curve(y,p)
        roc=float(roc_auc_score(y,p))
        ap=float(average_precision_score(y,p))
        # Trapezoidal PR AUC can be misleading for ties (e.g. a constant prior);
        # average precision is the primary reported PR summary.
        pr_auc=float(auc(recall,precision))
    else:
        roc=ap=pr_auc=None
    return {
        "n":int(len(y)),"positive_count":int(y.sum()),"positive_rate":float(y.mean()),
        "accuracy":float(accuracy_score(y,decision)),
        "balanced_accuracy":float(balanced_accuracy_score(y,decision)) if two else None,
        "precision":float(precision_score(y,decision,zero_division=0)),
        "recall":float(recall_score(y,decision,zero_division=0)),
        "f1":float(f1_score(y,decision,zero_division=0)),
        "roc_auc":roc,"average_precision":ap,"pr_auc_trapezoidal":pr_auc,
        "log_loss":float(log_loss(y,p,labels=[0,1])),
        "brier_score":float(brier_score_loss(y,p)),
        "mean_predicted_probability":float(p.mean()),"min_probability":float(p.min()),
        "max_probability":float(p.max()),"threshold":float(threshold),
        "confusion_matrix":[[int(tn),int(fp)],[int(fn),int(tp)]]
    }
