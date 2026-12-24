"""Build and execute the Stage 2 notebook against the actual generator."""
from pathlib import Path
import argparse
import os
import nbformat
from nbclient import NotebookClient

ROOT = Path(__file__).resolve().parents[1]
NOTEBOOK = ROOT / "notebooks" / "01_data_generation.ipynb"

def build_notebook():
    nb = nbformat.v4.new_notebook()
    nb.metadata.kernelspec = {"name":"python3","display_name":"Python 3","language":"python"}
    nb.metadata.language_info = {"name":"python"}
    nb.cells = [
        nbformat.v4.new_markdown_cell("""# Revenue Recovery Model — Synthetic dataset generation
**Phase 1 / Stage 2.** The target is whether an eligible simulated payment-link action produces a completed payment within its expiry and within a common seven-day observation horizon. All data is synthetic. No model is trained in this notebook, and no real customer, payment gateway, or external APIs are used.

The current backend provides four action labels. We keep the actual action names, 15% discount and money amounts in paise. We use randomized eligible action assignment and sample recovery outcomes from a separate synthetic model; this avoids using the existing decision engine's predictions as outcome labels."""),
        nbformat.v4.new_code_cell("""from pathlib import Path
import sys
root = Path.cwd()
if root.name == 'notebooks':
    root = root.parent
assert (root / 'src' / 'generate_data.py').exists(), 'Open the notebook from ml-service or notebooks'
sys.path.insert(0, str(root))
import pandas as pd
from IPython.display import display
from src.config import (ACTIONS, FEATURE_COLUMNS, SCENARIOS, DATASET_VERSION, HORIZON_HOURS)
from src.generate_data import generate_all
from src.validate_data import read_dataset
print('Dataset version:', DATASET_VERSION)
print('Outcome window:', HORIZON_HOURS, 'hours')
display(pd.DataFrame(ACTIONS).T.rename_axis('action'))"""),
        nbformat.v4.new_markdown_cell("""## Synthetic behaviour and point-in-time features
The generator creates recurring simulated customers, positively skewed amounts, varied failure categories and imperfect classifications. Customers have private simulated tendencies (not model inputs). Optional history fields reflect only information available before the current action; prior outcomes enter history only once the entire observation window has matured.

For every eligible event, the assigned action is drawn uniformly from its eligible set and the assignment probability is recorded. Fraud, retry-ceiling, low-confidence or overdue cases outside the policy are excluded from this labelled dataset, not assigned artificial failure labels. The probability function uses independent synthetic action/context log-odds, nonlinear amount effects and unobserved variation. A Bernoulli draw creates the binary label.

The standard dataset is for development; four separately seeded shifted populations are reserved for robustness tests after model selection."""),
        nbformat.v4.new_code_cell("""display(pd.DataFrame([{'scenario': s.name, 'rows': s.rows, 'seed': s.seed,
                       'customer_pool': s.customers} for s in SCENARIOS]))
manifest = generate_all(root / 'data' / 'raw', root / 'reports')
summary = pd.DataFrame([
    {'scenario': name, 'rows': item['validation']['rows'],
     'customers': item['validation']['unique_customers'],
     'excluded before action': sum(item['audit']['excluded_by_gate'].values()),
     'checks passed': sum(item['validation']['checks'].values()),
     'all checks passed': item['validation']['passed'],
     'usage': item['usage']}
    for name, item in manifest['scenarios'].items()
])
display(summary)
assert summary['all checks passed'].all()"""),
        nbformat.v4.new_markdown_cell("""## Confirm standard dataset schema and coverage
Inspect counts, missingness and feature columns only. More detailed analysis and all train/validation/test splitting are scoped to Stage 3. Shifted scenario outcomes stay reserved for later evaluation."""),
        nbformat.v4.new_code_cell("""df = read_dataset(root / 'data' / 'raw' / 'transactions.csv')
print('Shape:', df.shape)
print('Predictor count:', len(FEATURE_COLUMNS))
print('Unique synthetic customers:', df.customer_id.nunique())
print('Target counts:')
display(df.recovery_success.value_counts().sort_index().rename('records').to_frame())
print('Observed action counts:')
display(df.recovery_action.value_counts().rename('records').to_frame())
print('Optional feature missingness:')
display(df[list(FEATURE_COLUMNS)].isna().sum().loc[lambda s: s > 0].rename('missing').to_frame())
assert len(df) == 50_000
assert set(df.recovery_success.unique()) == {0, 1}
assert not df.transaction_id.duplicated().any()"""),
        nbformat.v4.new_code_cell("""import matplotlib.pyplot as plt
from IPython.display import Image
counts = df.recovery_action.value_counts().sort_values()
labels = {'retry_payment':'Retry link', 'send_nudge':'Reminder link',
          'nudge_with_discount':'15% discount link', 'reschedule_mandate':'Reschedule link'}
fig, ax = plt.subplots(figsize=(8, 3.8))
bars = ax.barh([labels[a] for a in counts.index], counts.values, color='#087f8c')
ax.bar_label(bars, fmt='%d', padding=5)
ax.set_xlim(0, counts.max()*1.18)
ax.set_xlabel('Number of eligible synthetic attempts')
ax.set_title('Standard dataset — observed action coverage')
ax.spines[['top','right']].set_visible(False)
fig.tight_layout()
path = root / 'reports' / 'stage2_action_coverage.png'
fig.savefig(path, dpi=150, bbox_inches='tight')
plt.close(fig)
display(Image(filename=str(path)))"""),
        nbformat.v4.new_markdown_cell("""## Deliverables and limitations
The CSV files and SHA-256 hashes are recorded in `reports/dataset_manifest.json`. The feature allowlist excludes identity, action propensities, simulation scenario, expiry/cost redundant action metadata, latent variables and outcomes. The data dictionary describes exactly which features exist in the original backend and how missing values will map.

Synthetic results identify performance under made-up simulator assumptions only. They do not establish real recovery probability, causal business effect or realized revenue improvement. No actual payment has been attempted. Stage 2 ends after validation; training and calibration come in later stages."""),
    ]
    return nb

def execute_in_process(nb):
    """Execute Python notebook cells through IPython without opening local sockets.

    Used for restricted execution environments where a standalone kernel cannot
    bind sockets. The notebook records this execution mode explicitly.
    """
    from IPython.core.interactiveshell import InteractiveShell
    from IPython.utils.capture import capture_output
    shell = InteractiveShell.instance()
    os.environ.setdefault("MPLBACKEND", "Agg")
    old_cwd = Path.cwd()
    os.chdir(ROOT)
    try:
        nb.metadata["stage2_execution"] = {
            "mode": "ipython_in_process",
            "note": "Code cells executed in shared IPython interpreter; standalone kernel sockets unavailable."
        }
        count = 0
        for cell in nb.cells:
            if cell.cell_type != "code":
                continue
            count += 1
            with capture_output(stdout=True, stderr=True, display=True) as captured:
                result = shell.run_cell(cell.source, store_history=True)
            cell.execution_count = count
            cell.outputs = []
            if captured.stdout:
                cell.outputs.append(nbformat.v4.new_output("stream", name="stdout", text=captured.stdout))
            if captured.stderr:
                cell.outputs.append(nbformat.v4.new_output("stream", name="stderr", text=captured.stderr))
            for output in captured.outputs:
                cell.outputs.append(nbformat.v4.new_output("display_data", data=output.data,
                                                           metadata=output.metadata))
            result.raise_error()
    finally:
        os.chdir(old_cwd)

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--no-execute", action="store_true")
    parser.add_argument("--in-process", action="store_true", help="Execute cells via IPython without local sockets")
    args = parser.parse_args()
    nb = build_notebook()
    nbformat.write(nb, NOTEBOOK)
    if not args.no_execute:
        # Explicit kernel working folder for imports and deterministic artifacts.
        try:
            if args.in_process:
                execute_in_process(nb)
            else:
                client = NotebookClient(nb, timeout=240, kernel_name="python3",
                         resources={"metadata":{"path":str(ROOT)}})
                client.execute()
                nb.metadata["stage2_execution"] = {"mode":"jupyter_kernel"}
        finally:
            nbformat.write(nb, NOTEBOOK)
        print(f"Executed {NOTEBOOK.name} using {nb.metadata['stage2_execution']['mode']}")

if __name__ == "__main__":
    main()
