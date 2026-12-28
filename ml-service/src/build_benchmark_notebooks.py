"""Build executed final-stage evidence notebooks from actual benchmark artifacts."""
import argparse
from pathlib import Path
import nbformat
from nbclient import NotebookClient
from .build_data_generation_notebook import execute_in_process

ROOT = Path(__file__).resolve().parents[1]
M = nbformat.v4.new_markdown_cell
C = nbformat.v4.new_code_cell
START = """from pathlib import Path
import json
import pandas as pd
from IPython.display import display, Image
root = Path.cwd()
if root.name == 'notebooks':
    root = root.parent
reports = root / 'reports'
assert (reports / 'stage7_policy_benchmark.json').is_file()
"""
def policy():
    return [
        M("""# Revenue Recovery ML — Offline policy benchmark
**Phase 1 / Stage 7.** The frozen probability model is used by the actual TypeScript policy. Compare guarded retry, the legacy heuristic, and ML ENV under identical eligibility, costs and chronological daily caps. Fresh synthetic events and latent simulator probabilities—not the predicted scores—determine expected outcomes. Common event uniforms provide paired Monte Carlo comparisons. Run `python -m src.benchmark_recovery_policy` from ml-service to regenerate the evidence; this notebook reads the recorded result rather than refitting or tuning."""),
        C(START + """r = json.loads((reports / 'stage7_policy_benchmark.json').read_text())
print('Frozen model SHA-256:', r['artifact_sha256'])
print('Events:', r['incoming_total'], '| Worlds:', len(r['worlds']))
print('Eligible:', sum(s['eligible'] for s in r['scenarios'].values()))
print('Virtual daily cap in INR:', r['budget_paise_per_virtual_day'] / 100)
print(r['method'])"""),
        M("""## Primary capped expected net value
Expected net = latent recovery probability times recoverable amount (after any discount), minus automated intervention cost. This is a conditional simulator expectation, not actual money received. The cap is applied to intervention spend according to the existing policy."""),
        C("""def comparison(regime):
    rows = []
    for name, s in r['scenarios'].items():
        v = s['regimes'][regime]
        row = {'scenario': name, 'events': s['events'], 'eligible': s['eligible']}
        for p, m in v['policies'].items():
            row[p + '_expected_INR'] = m['expected_net_paise'] / 100
        for p, m in v['ml_vs'].items():
            row['lift_vs_' + p + '_percent'] = 100 * m['expected_relative_lift']
        rows.append(row)
    return pd.DataFrame(rows).round(2)
display(comparison('capped'))
display(Image(filename=str(reports / 'stage7_policy_net.png')))"""),
        M("""## Paired Monte Carlo and independent-world diagnostics
Each scenario uses five fresh worlds and 100 common outcome draws per world. Percentile intervals describe simulated outcome variation conditional on these generated contexts, not statistical confidence about real merchants. A lower bound below zero is a warning against claiming guaranteed benefit."""),
        C("""rows = []
for name, s in r['scenarios'].items():
    for baseline, a in s['regimes']['capped']['ml_vs'].items():
        low, high = a['paired_mc_95pct_simulation_interval_paise']
        rows.append({'scenario': name, 'baseline': baseline,
                     'simulation_mean_delta_INR': a['mc_mean_difference_paise']/100,
                     'simulation_low_INR': low/100, 'simulation_high_INR': high/100,
                     'worlds_with_positive_expected_difference': a['worlds_ml_expected_better']})
display(pd.DataFrame(rows).round(2))
display(Image(filename=str(reports / 'stage7_policy_lift.png')))"""),
        M("""## Uncapped diagnostic (not the primary comparison)"""),
        C("""display(comparison('uncapped'))
print((reports / 'stage7_policy_reproducibility.log').read_text().strip())"""),
        M("""## Interpretation and limitations
The reduced-discount-response scenario changes success probabilities for a fixed 15% offer. The benchmark uses the simulator family from training, although all benchmark contexts and random streams are fresh. Human handling cost/outcomes and policy-induced history changes are not modeled. No live payment, real revenue or causal efficacy is measured; results must not be used as a production forecast. No model or policy was selected using this benchmark.""")
    ]
def latency():
    return [
        M("""# Revenue Recovery ML — Local integration and latency evidence
**Phase 1 / Stage 7.** Read actual test logs and timed local HTTP results. Reproduce with `python -m src.legacy_integration_smoke`, `python -m src.benchmark_inference_latency`, and `python -m pytest -q` from ml-service. Node and dashboard commands are in the final report. These are offline simulation services."""),
        C(START + """lat = json.loads((reports / 'stage7_latency.json').read_text())
print(lat['measurement'])
print(lat['hardware'])
display(pd.DataFrame(lat['results']).T.round(3))
print('Timed requests:', sum(v['requests'] for v in lat['results'].values()))
print('Total contexts:', sum(v['requests']*v['contexts_per_request'] for v in lat['results'].values()))"""),
        C("""import matplotlib.pyplot as plt
df = pd.DataFrame(lat['results']).T
ax = df[['p50_ms', 'p95_ms', 'p99_ms']].plot.bar(rot=0, figsize=(7,4),
    color=['#2563eb','#14b8a6','#f59e0b'])
ax.set_ylabel('HTTP latency (ms)')
ax.set_xlabel('Request mode')
ax.set_title('Warm local inference requests')
ax.legend(['p50','p95','p99'])
ax.grid(axis='y', alpha=.25)
plt.tight_layout()
plt.savefig(reports / 'stage7_latency.png', dpi=140)
plt.close()
display(Image(filename=str(reports / 'stage7_latency.png')))"""),
        M("""## Regression and integration logs"""),
        C("""for file in ['stage7_python_tests.log','stage7_node_tests.log','stage7_dashboard_tests.log',
             'stage7_typecheck.log','stage7_prisma_validate.log','stage7_dashboard_build.log']:
    print(chr(10) + file)
    print(chr(10).join((reports / file).read_text().splitlines()[-8:]))"""),
        C("""print((reports / 'stage7_integration_smoke.log').read_text())"""),
        M("""## Boundaries
Latency is from serial requests to a warm local API, excluding Node, database and external networking. It is not a load test, production SLA, or end-to-end latency result. Express/FastAPI smoke uses real loopback HTTP with in-memory Prisma substitutes; schema validation is not an executed live PostgreSQL migration. Actual cross-instance atomic budget reservation and database concurrency remain unverified. No external payment operations were performed.""")
    ]
def main():
    p = argparse.ArgumentParser()
    p.add_argument('--in-process', action='store_true')
    args = p.parse_args()
    for name, fn in [('09_policy_benchmark.ipynb',policy),('10_integration_latency.ipynb',latency)]:
        nb = nbformat.v4.new_notebook(cells=fn())
        nb.metadata.kernelspec = {'name':'python3','display_name':'Python 3','language':'python'}
        path = ROOT/'notebooks'/name
        try:
            if args.in_process:
                execute_in_process(nb)
                nb.metadata['stage7_execution']=dict(nb.metadata.pop('stage2_execution'))
            else:
                NotebookClient(nb,timeout=180,kernel_name='python3',resources={'metadata':{'path':str(ROOT)}}).execute()
                nb.metadata['stage7_execution']={'mode':'jupyter_kernel'}
        finally:
            nbformat.write(nb,path)
        nbformat.validate(nb)
        print('Executed',name,nb.metadata['stage7_execution']['mode'])
if __name__=='__main__':
    main()
