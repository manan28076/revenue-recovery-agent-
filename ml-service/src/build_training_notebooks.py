"""Build the Stage 4 training/evaluation notebooks, executing real pipelines."""
from pathlib import Path
import argparse
import nbformat
from nbclient import NotebookClient
from .build_data_generation_notebook import execute_in_process

ROOT=Path(__file__).resolve().parents[1]
M=nbformat.v4.new_markdown_cell
C=nbformat.v4.new_code_cell
START="""from pathlib import Path
import sys
root=Path.cwd()
if root.name=='notebooks':
    root=root.parent
assert (root/'src'/'train_models.py').exists()
sys.path.insert(0,str(root))
import pandas as pd
from IPython.display import display, Image
from src.train_models import train_family
"""

def notebook(cells):
    nb=nbformat.v4.new_notebook(cells=cells)
    nb.metadata.kernelspec={"name":"python3","display_name":"Python 3","language":"python"}
    nb.metadata.language_info={"name":"python"}
    return nb

def logistic_notebook():
    return notebook([
        M("""# Revenue Recovery Model — Dummy baseline and Logistic Regression
**Phase 1 / Stage 4.** Train genuine probabilistic classifiers using synthetic data. Four fixed, stratified customer-grouped folds are created exclusively from the locked training partition. Every candidate/fold fits fresh preprocessing on that fold's fitting rows. Tune using pooled out-of-fold log loss, not accuracy. The final test partition and all four shifted scenarios remain closed. No real probability accuracy has been established."""),
        C(START+"""from src.split_data import load_partition
from src.config import FEATURE_COLUMNS
train=load_partition('train')
print('Training shape:', train.shape, '| Customers:', train.customer_id.nunique())
print('Raw input width:',len(FEATURE_COLUMNS))
print('Only training data used for tuning.')
display(train.recovery_success.value_counts().sort_index().rename('rows').to_frame())"""),
        M("""## DummyClassifier (class prior)
This baseline emits the training-fold recovery frequency, independently of features. Its accuracy at threshold 0.5 can look high simply because the majority class is non-recovery. Log loss and Brier score provide meaningful probability baselines."""),
        C("""dummy=train_family('dummy')
display(pd.Series(dummy['selected_oof_metrics']).rename('training OOF metric').to_frame())
print('Saved full pipeline:',dummy['artifact'])"""),
        M("""## Logistic Regression
Uses a sigmoid of a linear score over the transformed features. L2 regularization (inverse strength C) helps control overfitting and coefficient instability. Search four C values with identical grouped folds; minimize pooled log loss. No weighting or resampling changes the probability target. The final family model is refitted on all training rows."""),
        C("""lr=train_family('logistic_regression')
display(pd.DataFrame([{'params':str(c['params']), 'OOF log loss':c['oof_metrics']['log_loss'],
                       'OOF Brier':c['oof_metrics']['brier_score'],'OOF ROC-AUC':c['oof_metrics']['roc_auc'],
                       'seconds':c['elapsed_seconds']} for c in lr['candidates']]))
print('Selected:',lr['selected_params'])
print('Saved:',lr['artifact'],'| Round-trip exact:',lr['roundtrip_identical'])"""),
        M("""## Interpretation
Coefficients apply to the encoded/scaled features, not raw rupee or categorical values. They describe association under the synthetic simulator; they do not prove causal action effects. Stage 5 will evaluate and calibrate probability outputs before final model selection."""),
        C("""from src.train_models import load_trusted_model
model,meta=load_trusted_model('logistic_regression')
coef=pd.DataFrame({'feature':meta['transformed_feature_names'],'coefficient':model.named_steps['model'].coef_[0]})
coef['absolute']=coef.coefficient.abs()
display(coef.sort_values('absolute',ascending=False).head(12))""")
    ])

def xgb_notebook():
    return notebook([
        M("""# Revenue Recovery Model — XGBoost training
**Phase 1 / Stage 4.** Gradient-boosted decision trees can represent nonlinearities and interactions between payment context and proposed actions. We use CPU histogram trees, six predeclared configurations and the same fixed customer-grouped folds as Logistic Regression. Each fit uses fresh preprocessing. Choose parameters with pooled training out-of-fold log loss; no final-test, validation-label or shifted-scenario use during tuning.

Tree counts are tuned explicitly; no early stopping on the outer-fold evaluation rows. No class balancing or automatic probability calibration is applied."""),
        C(START+"""import xgboost
from src.train_models import GRIDS
print('XGBoost version:', xgboost.__version__)
display(pd.DataFrame(GRIDS['xgboost']))"""),
        C("""xgb=train_family('xgboost')
display(pd.DataFrame([{'configuration':str(c['params']),'OOF log loss':c['oof_metrics']['log_loss'],
                       'OOF Brier':c['oof_metrics']['brier_score'],'OOF ROC-AUC':c['oof_metrics']['roc_auc'],
                       'seconds':c['elapsed_seconds']} for c in xgb['candidates']]))
print('Selected parameters:', xgb['selected_params'])
print('Final train fit seconds:', xgb['final_training_seconds'])
print('Saved full pipeline:',xgb['artifact'])
print('Native estimator artifact:',xgb['native_estimator']['file'])
print('100-row round-trip identical:',xgb['roundtrip_identical'])"""),
        M("""## Feature importance (descriptive)
XGBoost's default tree importance summarizes feature gain. It is not a causal or per-decision explanation. Correlated predictors and the synthetic behaviour model influence importance. Use complete pipelines for raw inputs; the native estimator file alone expects transformed features."""),
        C("""from src.train_models import load_trusted_model
model,meta=load_trusted_model('xgboost')
imp=pd.DataFrame({'feature':meta['transformed_feature_names'],'gain_importance':model.named_steps['model'].feature_importances_})
display(imp.sort_values('gain_importance',ascending=False).head(12))
print('Model is trained but uncalibrated. Final selection remains Stage 5.')""")
    ])

def evaluation_notebook():
    return notebook([
        M("""# Revenue Recovery Model — Uncalibrated validation comparison
**Phase 1 / Stage 4.** Compare the three frozen fitted pipelines on the standard validation partition. The final test and shifted datasets remain untouched. Report a fixed 0.5 threshold only for conventional classification metrics; actual ENV decisions will use recovery probabilities, not this threshold. Probability accuracy uses Brier score and log loss; ROC-AUC and average precision measure ranking. Average precision is the primary precision-recall summary."""),
        C(START+"""from src.evaluate_models import evaluate_validation
report=evaluate_validation()
table=pd.DataFrame(report['validation_models']).T
display(table[['n','accuracy','precision','recall','f1','roc_auc','average_precision','log_loss','brier_score']])
print('Scope:',report['scope'])
print('Lowest validation log loss (provisional, uncalibrated):',report['lowest_validation_log_loss'])"""),
        C("""for name in report['figures']:
    display(Image(filename=str(root/'reports'/name)))"""),
        M("""## Validation subgroups
Compare performance by assigned action, failure code, payment method and amount band. Small subgroup estimates are noisy. Different actions have different eligibility populations; these rates are descriptive, not causal estimates of action effectiveness."""),
        C("""for name,sub in report['subgroups'].items():
    print(name)
    display(pd.DataFrame(sub['recovery_action'])[['value','n','positive_rate','mean_predicted_probability','roc_auc','average_precision','brier_score','log_loss']])
print('Final test used:',report['test_used'],'| Robustness datasets used:',report['robustness_used'])"""),
        M("""## Next stage
Stage 5 will fit calibration methods using training out-of-fold predictions, compare calibration on validation, fix one final model/calibrator and only then evaluate untouched test and shifted synthetic populations. No deployment or production claims are warranted from this synthetic evaluation.""")
    ])

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("which",choices=("logistic","xgboost","evaluation"))
    parser.add_argument("--in-process",action="store_true")
    parser.add_argument("--no-execute",action="store_true")
    args=parser.parse_args()
    files={"logistic":("04_logistic_regression.ipynb",logistic_notebook),
           "xgboost":("05_xgboost.ipynb",xgb_notebook),
           "evaluation":("06_model_evaluation.ipynb",evaluation_notebook)}
    name,fn=files[args.which]
    nb=fn();path=ROOT/"notebooks"/name
    nbformat.write(nb,path)
    if not args.no_execute:
        try:
            if args.in_process:
                execute_in_process(nb)
                nb.metadata["stage4_execution"]=dict(nb.metadata.pop("stage2_execution"))
            else:
                NotebookClient(nb,timeout=900,kernel_name="python3",resources={"metadata":{"path":str(ROOT)}}).execute()
                nb.metadata["stage4_execution"]={"mode":"jupyter_kernel"}
        finally:
            nbformat.write(nb,path)
        nbformat.validate(nb)
        print(f"Executed {name} using {nb.metadata['stage4_execution']['mode']}")

if __name__=="__main__":
    main()
