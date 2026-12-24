"""Immutable, reproducible customer-group partition for the standard dataset."""
from pathlib import Path
import argparse
import hashlib
import json

import numpy as np
import pandas as pd

from .config import DATASET_VERSION, FEATURE_COLUMNS, TARGET
from .validate_data import read_dataset

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data/raw/transactions.csv"
RAW_MANIFEST = ROOT / "reports/dataset_manifest.json"
SPLIT_DIR = ROOT / "data/processed"
SPLIT_SEED = 20261228
PARTITIONS = ("train", "validation", "test")
VERS = "grouped-v1.0.0"

def sha256_file(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()

def load_standard(raw: Path = RAW, manifest: Path = RAW_MANIFEST) -> pd.DataFrame:
    meta = json.loads(manifest.read_text())
    expected = meta["scenarios"]["standard"]
    if meta["dataset_version"] != DATASET_VERSION or sha256_file(raw) != expected["sha256"]:
        raise ValueError("Standard dataset hash/version differs from generation manifest")
    df = read_dataset(raw)
    if (len(df) != expected["config"]["rows"] or not df.scenario.eq("standard").all()
            or not df.data_source.eq("synthetic").all()):
        raise ValueError("Invalid standard dataset")
    return df

def make_assignments(df: pd.DataFrame, seed: int = SPLIT_SEED) -> pd.DataFrame:
    """Partition customers, never labels. Approximate row fractions by grouping."""
    if df.transaction_id.isna().any() or df.customer_id.isna().any() or df.transaction_id.duplicated().any():
        raise ValueError("Invalid grouping IDs")
    groups = np.array(sorted(df.customer_id.unique()))
    if len(groups) < 10:
        raise ValueError("Need at least 10 unique customers for three partitions")
    groups = np.random.default_rng(seed).permutation(groups)
    n_train, n_val = int(.70 * len(groups)), int(.15 * len(groups))
    mapping = {customer: part for part, group in zip(PARTITIONS,
        (groups[:n_train], groups[n_train:n_train+n_val], groups[n_train+n_val:]))
        for customer in group}
    result = df[["transaction_id", "customer_id"]].copy()
    result["partition"] = result.customer_id.map(mapping)
    return result.sort_values("transaction_id").reset_index(drop=True)

def verify_assignments(df: pd.DataFrame, assignments: pd.DataFrame) -> dict:
    if list(assignments.columns) != ["transaction_id","customer_id","partition"]:
        raise ValueError("Invalid assignment schema")
    if assignments.isna().any().any() or assignments.transaction_id.duplicated().any():
        raise ValueError("Missing or duplicate assignment")
    if len(assignments) != len(df) or set(assignments.transaction_id) != set(df.transaction_id):
        raise ValueError("Assignment coverage differs from raw dataset")
    pairs = df[["transaction_id","customer_id"]].merge(
        assignments, on="transaction_id", validate="one_to_one", suffixes=("_raw","_assigned"))
    if not pairs.customer_id_raw.eq(pairs.customer_id_assigned).all():
        raise ValueError("Transaction/customer mapping changed")
    if set(assignments.partition) != set(PARTITIONS):
        raise ValueError("Missing or invalid partition")
    if assignments.groupby("customer_id").partition.nunique().max() != 1:
        raise ValueError("Customer group leakage across partitions")
    return {part: {"rows": int((assignments.partition == part).sum()),
                   "customers": int(assignments.loc[assignments.partition == part, "customer_id"].nunique())}
            for part in PARTITIONS}

def create_splits(raw: Path = RAW, raw_manifest: Path = RAW_MANIFEST,
                  out: Path = SPLIT_DIR, seed: int = SPLIT_SEED) -> dict:
    df = load_standard(raw, raw_manifest)
    assignments = make_assignments(df, seed)
    counts = verify_assignments(df, assignments)
    out.mkdir(parents=True, exist_ok=True)
    assign_path = out / "split_assignments.csv"
    meta_path = out / "split_manifest.json"
    encoded = assignments.to_csv(index=False, lineterminator="\n").encode()
    # A previously established split may be reproduced but never silently replaced.
    if assign_path.exists() and assign_path.read_bytes() != encoded:
        raise ValueError("Existing split differs; refuse to change the locked split")
    meta = {"dataset_version": DATASET_VERSION, "split_version": VERS, "seed": seed,
        "method": "seeded unique-customer permutation; 70/15/15 by customer, no labels consulted",
        "raw_sha256": sha256_file(raw), "assignment_sha256": hashlib.sha256(encoded).hexdigest(),
        "target": TARGET, "excluded_holdouts": ["lower_recovery","higher_failure_mix","changed_behavior","reduced_discount"],
        "feature_columns": list(FEATURE_COLUMNS), "partitions": counts,
        "customer_overlap": 0, "transaction_overlap": 0, "fit_partition": "train",
        "test_policy": "Only unlock for final post-selection evaluation. No stage-3 test EDA or transformation.",
        "scope": "Grouped synthetic customer holdout, not temporal prospective or real-world validation."}
    manifest_bytes = (json.dumps(meta, indent=2)+"\n").encode("utf-8")
    if meta_path.exists() and meta_path.read_bytes() != manifest_bytes:
        raise ValueError("Existing split manifest differs; refuse to change the locked split")
    # An identical replay must be read-only. Writing text on Windows can
    # convert LF to CRLF and invalidate the hashes in the model selection lock.
    if not assign_path.exists():
        assign_path.write_bytes(encoded)
    if not meta_path.exists():
        meta_path.write_bytes(manifest_bytes)
    return meta

def load_partition(partition: str, *, allow_test: bool = False, raw: Path = RAW,
                   raw_manifest: Path = RAW_MANIFEST, out: Path = SPLIT_DIR) -> pd.DataFrame:
    if partition not in PARTITIONS:
        raise ValueError("Unknown partition")
    if partition == "test" and not allow_test:
        raise ValueError("Final test set locked; use explicit allow_test only after selection")
    meta = json.loads((out / "split_manifest.json").read_text())
    assign_path = out / "split_assignments.csv"
    if (meta["split_version"] != VERS or meta["dataset_version"] != DATASET_VERSION
            or meta["raw_sha256"] != sha256_file(raw)
            or meta["assignment_sha256"] != sha256_file(assign_path)):
        raise ValueError("Locked split hash/version mismatch")
    df = load_standard(raw, raw_manifest)
    assignments = pd.read_csv(assign_path, dtype=str)
    if verify_assignments(df, assignments) != meta["partitions"]:
        raise ValueError("Split metadata mismatch")
    ids = set(assignments.loc[assignments.partition.eq(partition),"transaction_id"])
    return df.loc[df.transaction_id.isin(ids)].reset_index(drop=True)

if __name__ == "__main__":
    print(json.dumps(create_splits(),indent=2))
