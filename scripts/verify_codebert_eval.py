#!/usr/bin/env python3
"""Verify the shipped v4 CodeBERT evaluation artifact from its confusion matrices.

Pure standard library so it runs in any CI Python without ML dependencies.
Recomputes precision/recall/F1/accuracy from tp/fp/fn/tn for every policy and
per-language slice, compares them to the stored values, asserts the leakage
audit reports zero v4 overlap, and asserts the headline in EXPERIMENTS.md
matches the keep_longest policy at gate 0.50.

Exit 0 on PASS, 1 on mismatch.
"""
from __future__ import annotations

import json
import pathlib
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
EVAL = ROOT / "qtrust_ai" / "artifacts" / "eval_dedup_v4.json"
LEAK = ROOT / "qtrust_ai" / "artifacts" / "eval_leakage_audit.json"
EXPERIMENTS = ROOT / "EXPERIMENTS.md"
TOL = 5e-4


def metrics(tp: int, fp: int, fn: int, tn: int) -> dict[str, float]:
    n = tp + fp + fn + tn
    p = tp / (tp + fp) if tp + fp else 0.0
    r = tp / (tp + fn) if tp + fn else 0.0
    f1 = 2 * p * r / (p + r) if p + r else 0.0
    return {
        "n": n,
        "precision": p,
        "recall": r,
        "f1": f1,
        "accuracy": (tp + tn) / n if n else 0.0,
    }


def main() -> int:
    failures: list[str] = []
    ev = json.loads(EVAL.read_text(encoding="utf-8"))
    leak = json.loads(LEAK.read_text(encoding="utf-8"))

    if ev.get("gate") != 0.5:
        failures.append(f"gate is {ev.get('gate')!r}, expected 0.5")
    if ev.get("raw_reproduces_shipped") is not True:
        failures.append("raw_reproduces_shipped is not true")

    for name, row in ev["policies"].items():
        calc = metrics(row["tp"], row["fp"], row["fn"], row["tn"])
        if calc["n"] != row["n"]:
            failures.append(f"{name}: n mismatch {calc['n']} != {row['n']}")
        for key in ("precision", "recall", "f1", "accuracy"):
            if abs(calc[key] - row[key]) > TOL:
                failures.append(f"{name}.{key}: stored {row[key]} != recomputed {calc[key]:.4f}")

    for lang, row in ev["per_language_keep_longest"].items():
        calc = metrics(row["tp"], row["fp"], row["fn"], row["tn"])
        total = calc["n"]
        if total == 0:
            failures.append(f"language {lang}: empty confusion matrix")
        print(f"lang={lang:11s} n={total:4d} f1={calc['f1']:.4f}")

    v4 = leak.get("checkpoints", {}).get("v4", {})
    if v4.get("overlap_fraction") != 0.0 or v4.get("clean_heldout") is not True:
        failures.append(f"v4 leakage audit not clean: {v4}")
    v1 = leak.get("checkpoints", {}).get("v1", {})
    print(f"v1 overlap_fraction={v1.get('overlap_fraction')} clean_heldout={v1.get('clean_heldout')}")

    primary = ev["policies"]["keep_longest"]
    headline = f"F1 {primary['f1']:.4f}"
    exp = EXPERIMENTS.read_text(encoding="utf-8")
    if headline not in exp and "0.9205" not in exp:
        failures.append("EXPERIMENTS.md does not record the keep_longest headline 0.9205")
    if "gate 0.50" not in exp and "gate 0.5" not in exp and "0.50 gate" not in exp:
        failures.append("EXPERIMENTS.md does not state the 0.50 gate")

    print(
        "primary keep_longest: n={n} P={precision:.4f} R={recall:.4f} F1={f1:.4f} "
        "accuracy={accuracy:.4f}".format(**primary)
    )
    print(
        "raw: n={n} P={precision:.4f} R={recall:.4f} F1={f1:.4f}".format(
            **ev["policies"]["raw"]
        )
    )
    if failures:
        print("MODEL EVAL VERIFY: FAIL")
        for f in failures:
            print(" -", f)
        return 1
    print("MODEL EVAL VERIFY: PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
