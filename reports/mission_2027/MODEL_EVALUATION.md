# Q-Trust — Model Evaluation (Mission 2027)

**Baseline:** `ac5d884e` (2027-01-02). All figures below were read from
committed artifacts in this session; no model was retrained or re-uploaded.

## Authoritative detector of record: CodeBERTa v4

| Field | Value | Verified source |
|---|---|---|
| Evaluation ID | `E-CANON-V4-DET-2026-10-26` | `reports/mission_3/metric-registry.json` |
| Checkpoint | `KRISHNAPURI/q-trust-crypto-detector` (v4, CodeBERTa-small-v1 fine-tune) | `metric-registry.json`, `README.md` |
| Split | pinned digest split of corpus v3 (seed 42, repo-disjoint, 8 repos), de-duplicated (`keep_longest`) | `metric-registry.json` |
| Eval size | **1,779** files | `eval_dedup_v4.json` |
| Gate | 0.50 (selected on native split, never on reported split) | `metric-registry.json` |
| Confusion | tp=932, fp=74, fn=87, tn=686 | `eval_dedup_v4.json` |
| Precision / Recall / F1 | **0.9264 / 0.9146 / 0.9205** (recomputed in session: 932/1006=0.92644, 932/1019=0.91462, 1864/2025=0.92049) | arithmetic verified |
| Leakage | 0.0 exact-path overlap with v4 training corpus | `metric-registry.json` |
| Scope | Applies to HF browser-ONNX detector only; NOT the backend regex/pattern engine (`qtrust-pattern-ast-v1`, `model: null`) or hash fallback (`ml-fallback-hash`) | `AGENTS.md` invariant 3 |

### Explicitly non-canonical / forbidden historical numbers

- `0.9395` (legacy v1) — **87.63% exact-path overlap** (1,559/1,779) with v1 training corpus (`eval_leakage_audit.json`). Must never be quoted as generalization performance.
- Correction re-audit: `0.9525` is not reproduced and is forbidden by `scripts/verify_metric_consistency.py`.
- v3 overlap **92.24%** — likewise invalid held-out.
- v4 sensitivity rows (`0.9208 / 0.9223 / 0.9167` keep-first/last/unique-content), raw pinned split `0.9144`, legacy 0.85 gate `0.8966`, native split `0.9077` — historical/sensitivity only.

## Planner (GNN + RL) artifacts present

`planner/results/` holds `benchmark_v3.json`, `benchmark.json`, `benchmark_ddp.json`,
`benchmark_real_v3.json`, `real_cbom_loo_42.json`, `real_cbom_loo_40.json`,
`outcome_loo_42.json`, `rl_benchmark.json`, `rl_benchmark_cpu_repro.json`,
`planner_strengthening.json`, `real_cbom_loo_cpu_repro.json`.
`planner/tests` and `qtrust_ai/tests` pytest passed (with skips for optional torch).

No training or evaluation was re-run in this session (torch absent on host);
artifacts untouched and consistent with `docs/TRUTH_AUDIT.md` and
`EXPERIMENTS.md`.

## ML inference service (`services/ml-inference/`)

`python -m pytest services/ml-inference/tests -q` → **13 passed**.

## Hugging Face parity

No network write/upload performed. Model-of-record policy (§G of the mission)
is respected: only v4 clean F1 0.9205 is the headline; README points legacy v1
to lineage-only. No secrets or private data uploaded.
