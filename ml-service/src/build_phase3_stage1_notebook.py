"""Build and execute the Phase 3 Stage 1 model explainability notebook."""
from pathlib import Path
import nbformat
from .build_stage2_notebook import execute_in_process
ROOT=Path(__file__).resolve().parents[1]
M=nbformat.v4.new_markdown_cell
C=nbformat.v4.new_code_cell
def main():
    nb=nbformat.v4.new_notebook(cells=[
        M("# Revenue Recovery Model — Phase 3, Stage 1: Explainable ML\n\nThis notebook runs exact XGBoost TreeSHAP on the original frozen predictor, with no refit or holdout tuning. It groups transformed columns (one-hot categories, missing indicators and cyclic time) by their original feature. The output is an additive explanation of raw model log-odds, not calibrated probability points."),
        C("""from pathlib import Path
import sys
root = Path.cwd()
if root.name == "notebooks":
    root = root.parent
if str(root) not in sys.path:
    sys.path.insert(0, str(root))
import numpy as np
import pandas as pd
from scipy.special import expit
from IPython.display import display, Image
from src.select_calibrated_model import load_final_model
from src.preprocess import feature_frame
from src.split_data import load_partition
from src.explain_model import explain_frame, feature_groups
model, lock = load_final_model()
print(lock["model_version"], lock["artifact_sha256"])
print("Model family:", lock["family"], "| Calibration:", lock["calibration_method"])
print("Transformed columns:", len(feature_groups(model.base_model.named_steps["preprocess"])))"""),
        M("## 1. Check a decision-level explanation\n\nA positive contribution increases the raw model score, and a negative contribution decreases it. The complete set sums to the raw margin difference; the calibrated probability is separately returned by the original Platt wrapper."),
        C("""frame = feature_frame(load_partition("validation").sample(8, random_state=20261224))
result = explain_frame(model, frame)
from src.config import FEATURE_COLUMNS
contrib = pd.DataFrame({"feature":FEATURE_COLUMNS,"contribution":result["contributions"][0]})
display(contrib.sort_values("contribution",key=abs,ascending=False))
base, margin = result["base_raw_margin"][0],result["raw_margin"][0]
print("Base raw margin:", base)
print("Sum + base:",base+contrib.contribution.sum())
print("Raw margin:",margin)
print("Raw probability:",float(expit(margin)))
print("Calibrated probability:",result["calibrated_probability"][0])
assert abs(base+contrib.contribution.sum()-margin)<5e-5
np.testing.assert_array_equal(result["calibrated_probability"], model.predict_proba(frame)[:,1])"""),
        M("## 2. Compare features across a fixed synthetic validation sample\n\nThe mean absolute grouped attribution is a model diagnostic, not a measure of causal effects. This sample is from the validation partition, not a fresh test set. The script can reproduce the report independently."),
        C("""import json
report = root / "reports" / "phase3_stage1"
evidence=json.loads((report / "global_explanation.json").read_text())
assert evidence["artifact_sha256"]==lock["artifact_sha256"]
display(pd.DataFrame(evidence["importance"]))
display(Image(filename=str(report / "global_explanation.png")))
print("Sample rows:",evidence["sample_rows"])
print("Maximum additive error:",evidence["max_abs_additivity_error"])
print(evidence["limitation"])"""),
        M("## 3. Integration boundaries\n\nThe worker persists the exact feature-only input in its decision-time probability evidence. The authenticated audit route asks the same locked model for explanations and rejects mismatched probability, release or additivity. Unscored and pre-Stage-1 decisions do not get invented explanations. Feature contributions explain the prediction only; the expected-net-value strategy and budget reservation remain separate. Explanations are computed on request, never required to complete a recovery decision. No real payment processing or production causal claim.")
    ],metadata={"kernelspec":{"name":"python3","language":"python","display_name":"Python 3"},"language_info":{"name":"python"}})
    execute_in_process(nb)
    nb.metadata["phase3_stage1_execution"]={"mode":"ipython_in_process","note":"Python code cells executed, with real frozen model output and recorded global diagnostics."}
    path=ROOT/"notebooks"/"11_phase3_stage1_model_explainability.ipynb"
    nbformat.write(nb,path)
    print("Executed notebook:",path.name)
if __name__=="__main__":main()
