"""Executed Stage 5 notebook checkpoints, preserving the frozen selection."""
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
assert (root/'src'/'calibration.py').exists()
sys.path.insert(0,str(root))
import pandas as pd
from IPython.display import display, Image
from src.select_calibrated_model import select_and_lock, read_json, SELECTION, LOCK
from src.evaluate_holdouts import evaluate_locked, visualize
"""
def calibration_nb():
    return [
        M("""# Revenue Recovery ML — Probability calibration and final selection
**Phase 1 / Stage 5.** A well-calibrated 0.30 probability should correspond approximately to 30% observed recoveries among comparable predictions. Calibrate on training out-of-fold scores, not in-sample predictions or test outcomes. Stage 4 base pipelines and grouped folds are frozen. Compare identity, Platt-style sigmoid calibration of probability log-odds (fixed C=1000), and monotonic isotonic regression. Dummy prior is the nonselected baseline. Select minimum validation log loss, then Brier score and candidate ID for ties. In a new run, the next cell performs selection; on the delivered checkpoint it validates and reuses the already locked selection, without refitting."""),
        C(START+"""report,lock=select_and_lock()
print('Calibration rows:',report['calibration_fit_rows'],'| Customers:',report['calibration_fit_customers'])
print('Validation rows:',report['validation_rows'])
display(pd.DataFrame([{'candidate':r['candidate'],**{k:r['validation_metrics'][k] for k in ['log_loss','brier_score','roc_auc','average_precision','ece_10_equal_width_bins']}} for r in report['candidates']]).sort_values('log_loss'))
print('Selected:',lock['selected_candidate'])
print('Calibration parameters:',lock['selected_calibrator'])
print('Artifact SHA-256:',lock['artifact_sha256'])"""),
        M("""## Reliability and proper scoring rules
Plot mean prediction against observed rate within 10 fixed equal-width probability bins. Empty bins are omitted. ECE is the sample-weighted absolute within-bin calibration gap; it is bin-dependent, not a proper scoring rule. Log loss is the predefined selection metric. Do not assume calibration is a significant improvement merely because the selected validation score is smallest."""),
        C("""for f in visualize(report):
    display(Image(filename=str(root/'reports'/f)))"""),
        C("""from src.select_calibrated_model import load_final_model
from src.split_data import load_partition
from src.preprocess import feature_frame
from src.model_metrics import positive_probability
model,lock=load_final_model()
probe=load_partition('validation').iloc[:5]
display(probe[['recovery_action','amount_paise','recovery_success']].assign(raw=positive_probability(model.base_model,feature_frame(probe)),calibrated=positive_probability(model,feature_frame(probe))))
print('Selection locked before holdouts:', not lock['holdout_evaluated_before_lock'])"""),
        M("""Stage 4 hyperparameters were tuned using these same training OOF folds; this is not nested CV. Mapping trained on fold-model scores transfers approximately to the final full-train model. Validation is model selection, not a final unbiased estimate. The next notebook executes final evaluation only after validating the saved lock. No real merchant outcomes are implied.""")]
def holdouts_nb():
    return [
        M("""# Revenue Recovery ML — Final holdout and robustness evaluation
**Phase 1 / Stage 5.** Open the standard 7,440-row unseen-customer test and four independent 10,000-row simulated shift datasets only after verifying the selection lock. No fitting, selection or threshold tuning here. Compare the frozen model to the same family without calibration and the dummy prior. On a previously completed checkpoint, validate and reuse saved evaluation outputs rather than opening holdouts again."""),
        C(START+"""holdouts=evaluate_locked()
print('Locked candidate:',holdouts['selected_candidate'])
print('Rows:',holdouts['total_rows'],'| Customers:',holdouts['total_customers'])
display(pd.DataFrame([{'dataset':name,'rows':d['rows'],'customers':d['customers'],**{k:d['metrics']['final'][k] for k in ['positive_rate','mean_predicted_probability','roc_auc','average_precision','log_loss','brier_score','ece_10_equal_width_bins']}} for name,d in holdouts['datasets'].items()]))"""),
        C("""from src.select_calibrated_model import read_json, SELECTION
for f in visualize(read_json(SELECTION),holdouts)[2:]:
    display(Image(filename=str(root/'reports'/f)))"""),
        M("""## Paired cluster bootstrap and subgroup diagnostics
400 seeded resamples of whole customers estimate sampling uncertainty in Brier and log loss; same sampled customer clusters for raw and calibrated predictors. A paired interval spanning zero does not establish a clear improvement. These are descriptive synthetic intervals, not confidence about future real merchant traffic."""),
        C("""test=holdouts['datasets']['standard_test']
display(pd.DataFrame([{'predictor':k,'log_loss':m['log_loss'],'brier_score':m['brier_score'],'ROC_AUC':m['roc_auc'],'AP':m['average_precision'],'log_loss_95%_CI':test['bootstrap']['metrics'][k]['log_loss'],'Brier_95%_CI':test['bootstrap']['metrics'][k]['brier_score']} for k,m in test['metrics'].items()]))
print('Paired calibrated minus raw intervals:',test['bootstrap']['paired_final_minus_raw'])
display(pd.DataFrame(test['final_subgroups']['recovery_action']))"""),
        M("""## Limits of robustness
A lower underlying recovery environment can leave the frozen model overpredicting; changed behavior can lead to underprediction. The reduced-discount scenario changes the synthetic response to a fixed 15% offer, not the actual discount rate. Do not tune on these datasets. A future deployable system needs labelled real merchant data, prospective validation, drift monitoring, a safe deferral mechanism and economic-policy evaluation. No live payment execution occurred.""")]
def main():
    p=argparse.ArgumentParser();p.add_argument("which",choices=("calibration","holdouts"))
    p.add_argument("--in-process",action="store_true");p.add_argument("--no-execute",action="store_true")
    args=p.parse_args()
    name,fn={"calibration":("07_probability_calibration.ipynb",calibration_nb),
             "holdouts":("08_final_test_robustness.ipynb",holdouts_nb)}[args.which]
    nb=nbformat.v4.new_notebook(cells=fn())
    nb.metadata.kernelspec={"name":"python3","display_name":"Python 3","language":"python"}
    path=ROOT/"notebooks"/name;nbformat.write(nb,path)
    if not args.no_execute:
        try:
            if args.in_process:
                execute_in_process(nb)
                nb.metadata["stage5_execution"]=dict(nb.metadata.pop("stage2_execution"))
            else:
                NotebookClient(nb,timeout=900,kernel_name="python3",resources={"metadata":{"path":str(ROOT)}}).execute()
                nb.metadata["stage5_execution"]={"mode":"jupyter_kernel"}
        finally:
            nbformat.write(nb,path)
        nbformat.validate(nb)
        print(f"Executed {name} using {nb.metadata['stage5_execution']['mode']}")
if __name__=="__main__":
    main()
