"""Create and execute the Stage 3 EDA and preprocessing notebooks."""
from pathlib import Path
import argparse
import nbformat
from nbclient import NotebookClient
from .build_data_generation_notebook import execute_in_process

ROOT=Path(__file__).resolve().parents[1]
START="""from pathlib import Path
import sys
root = Path.cwd()
if root.name == 'notebooks':
    root = root.parent
assert (root / 'src' / 'split_data.py').exists()
sys.path.insert(0, str(root))
import pandas as pd
from IPython.display import display, Image
"""
M=nbformat.v4.new_markdown_cell
C=nbformat.v4.new_code_cell

def notebook(cells):
    nb=nbformat.v4.new_notebook(cells=cells)
    nb.metadata.kernelspec={"name":"python3","display_name":"Python 3","language":"python"}
    nb.metadata.language_info={"name":"python"}
    return nb

def eda_notebook():
    return notebook([
        M("""# Revenue Recovery Model — Exploratory data analysis
**Phase 1 / Stage 3.** All observations are synthetic. The dataset was generated in Stage 2. Before EDA, partition by customer ID using a reproducible seed with no target information. This estimates generalization to unseen synthetic customers within the same simulator, not a time-forward real merchant deployment. The final test and four shifted scenarios are reserved for Stage 5 or later. This notebook examines only the training partition."""),
        C(START+"""from src.split_data import create_splits, load_partition
from src.config import FEATURE_COLUMNS
split = create_splits()
display(pd.DataFrame(split['partitions']).T)
print('Customer overlap:', split['customer_overlap'])
print('Transaction overlap:', split['transaction_overlap'])
print(split['test_policy'])"""),
        M("""## Generate the train-only report
Inspect count, amount distribution, target balance, action/failure categories, payment methods, optional missingness, prior attempts and correlations. Recovery rates describe synthetic observations, not actual financial performance or causal effects."""),
        C("""from src.eda import run_eda
eda = run_eda()
print(eda['scope'])
print('Train rows:', eda['rows'], '| Customers:', eda['unique_customers'])
print('Training synthetic outcome rate:', f"{eda['recovery_rate']:.2%}")
print('Duplicate transactions:', eda['duplicate_transactions'])
display(pd.Series(eda['amount_inr_quantiles'], name='Amount (INR)').rename_axis('quantile').to_frame())
display(Image(filename=str(root/'reports'/eda['figures'][0])))"""),
        M("""## Assigned action, failure category and payment method
Counts accompany each rate; a low-count group is noisier. Discount amount is fixed by action, so comparing discount vs. no discount does not estimate a standalone discount-size effect."""),
        C("""for key in ('recovery_action', 'failure_code', 'payment_method', 'discount_percent'):
    print(key)
    display(pd.DataFrame(eda['rate_tables'][key]))
display(Image(filename=str(root/'reports'/eda['figures'][1])))"""),
        M("""## Missingness and retry count
Days overdue is a structural nullable field. History and frustration can be unavailable at inference; missing is not zero. Keep explicit indicators and an explicit missing category. The earliest source of all features is decision-time, not completed recovery."""),
        C("""display(pd.Series(eda['missing_counts'],name='Missing rows').loc[lambda s:s>0].to_frame())
display(pd.DataFrame(eda['rate_tables']['attempt_count']))
display(pd.DataFrame(eda['rate_tables']['hour_of_day_utc']))
display(Image(filename=str(root/'reports'/eda['figures'][2])))"""),
        C("""display(Image(filename=str(root/'reports'/eda['figures'][3])))
print('Pearson correlations are pairwise complete and descriptive, not causal.')
print('Do not select features using test data. No model has been trained.')"""),
        M("""## Stage 3 EDA decisions
- Preserve the original 16 feature contract; target and grouping IDs stay outside predictors.
- Log-transform amounts and previous recovery counts; scale continuous features for logistic regression.
- Constant sentinel + indicator for structural overdue missingness; training median plus indicator for optional numerical history/frustration; explicit missing history category.
- One-hot encode declared categorical domains and reject invalid categories.
- Represent UTC hour cyclically with sine and cosine; weekday remains categorical.
- The target is imbalanced. Do not resample or reweight solely to maximize accuracy; compare probability quality, calibration, ROC-AUC and PR-AUC in later stages. No test/robustness EDA or model selection here.""")
    ])

def preprocess_notebook():
    return notebook([
        M("""# Revenue Recovery Model — Preprocessing pipeline
**Phase 1 / Stage 3.** This notebook uses the locked customer split, fits transformations exclusively on training data, transforms validation without refitting, and saves a reference preprocessor. The test and scenario sets remain untransformed. No supervised classifier is fitted.

The explicit 16-feature contract prevents target/ID/scenario/label leakage. The Stage 4 model must call a fresh `make_preprocessor()` inside each cross-validation fold so preprocessing is fitted only on that fold's training data."""),
        C(START+"""from src.split_data import create_splits, load_partition
from src.config import FEATURE_COLUMNS
from src.preprocess import feature_frame, normalize_features, make_preprocessor, prepare
split = create_splits()
train = load_partition('train')
validation = load_partition('validation')
X_train = feature_frame(train)
X_validation = feature_frame(validation)
print('Raw shapes:', X_train.shape, X_validation.shape)
print('Customer overlap:', len(set(train.customer_id) & set(validation.customer_id)))
display(pd.DataFrame({'feature':FEATURE_COLUMNS,'missing_train':X_train.isna().sum().reindex(FEATURE_COLUMNS).values}))
assert tuple(X_train.columns) == FEATURE_COLUMNS"""),
        M("""## Fit only on training rows
Amount and previous recovery count use log1p and StandardScaler. Overdue days use a zero sentinel plus indicator; history count/frustration use learned training medians plus indicators. Categorical domains are declared by the schema; missing history has its own category. Time-of-day uses a 24-hour circular representation. A strict contract rejects missing required predictors, invalid ranges and unknown categories."""),
        C("""meta = prepare()
display(pd.DataFrame({'partition':['train','validation'],
    'rows':[meta['train_shape'][0],meta['validation_shape'][0]],
    'transformed features':[meta['train_shape'][1],meta['validation_shape'][1]],
    'all finite':[meta['finite_train'],meta['finite_validation']]}))
display(pd.Series(meta['train_fit_statistics'],name='training fit statistic').to_frame())
print('Test transformed:', meta['test_transformed'])
print('Robustness scenarios transformed:', meta['scenario_transformed'])
print('Serialized model-input columns:', len(meta['transformed_features']))
display(pd.DataFrame({'transformed_feature':meta['transformed_features']}))"""),
        M("""## Validate the persisted reference artifact
Load only the local trusted preprocessor created above. Demonstrate optional missing input handling, reject a malformed category, and confirm the persisted artifact has the same transformations as a fresh training-only fit. These are transformation checks, not classifier predictions."""),
        C("""import numpy as np
import joblib
persisted = joblib.load(root/'artifacts'/'preprocessor.joblib')
fresh = make_preprocessor().fit(X_train)
probe = X_validation.iloc[:100]
np.testing.assert_array_equal(persisted.transform(probe),fresh.transform(probe))
print('Round-trip checks: 100 validation rows identical.')
missing_probe=probe.iloc[:1].copy()
for f in ('frustration_score','days_overdue','previous_recovery_attempts','customer_payment_history'):
    missing_probe[f]=np.nan
assert np.isfinite(persisted.transform(missing_probe)).all()
print('All optional fields missing: finite output.')
bad=probe.iloc[:1].copy()
bad['payment_method']='unknown'
try:
    persisted.transform(bad)
except ValueError as error:
    print('Invalid category safely rejected:', str(error))
else:
    raise AssertionError('Invalid category was not rejected')
print('Ready for model training; no classifier is fitted.')"""),
        M("""## Deliverables
`data/processed/split_assignments.csv`, `split_manifest.json`, `artifacts/preprocessor.joblib`, and `reports/preprocessing_manifest.json` preserve the split, exact learned transforms, column names, validation checks and hashes. Load joblib files only from trusted sources. Stage 4 will build and train classifiers using the train/validation split; the final test will remain locked until selection and calibration are complete.""")
    ])

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("which",choices=("eda","preprocessing"))
    parser.add_argument("--in-process",action="store_true")
    parser.add_argument("--no-execute",action="store_true")
    args=parser.parse_args()
    filename="02_eda.ipynb" if args.which=="eda" else "03_preprocessing.ipynb"
    nb=eda_notebook() if args.which=="eda" else preprocess_notebook()
    path=ROOT/"notebooks"/filename
    nbformat.write(nb,path)
    if not args.no_execute:
        try:
            if args.in_process:
                execute_in_process(nb)
                nb.metadata["stage3_execution"]=dict(nb.metadata.pop("stage2_execution"))
            else:
                NotebookClient(nb,timeout=240,kernel_name="python3",resources={"metadata":{"path":str(ROOT)}}).execute()
                nb.metadata["stage3_execution"]={"mode":"jupyter_kernel"}
        finally:
            nbformat.write(nb,path)
        nbformat.validate(nb)
        print(f"Executed {filename} using {nb.metadata['stage3_execution']['mode']}")

if __name__=="__main__":
    main()
