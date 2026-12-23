# Model Evaluation Evidence (Factory Stage 6/9)

**Date:** 2026-12-21 · **Scope:** Q-Trust CodeBERT models and Hugging Face
datasets linked by the project brief.

## 1. Source inspection (Hugging Face, checked 2026-12-21)

| Resource | Observed state |
|---|---|
| `KRISHNAPURI/q-trust-codebert` (linked in brief) | **Legacy v1 checkpoint — superseded.** Model card states 87.6% of its eval paths were inside training; no clean held-out F1 may be quoted. Base: `huggingface/CodeBERTa-small-v1`, 83.5M params, 2-label sequence classification ("uses crypto?"). |
| `KRISHNAPURI/q-trust-crypto-detector` (current model of record) | HF API: exists, last modified 2026-10-26, pipeline `text-classification`, downloads ~19 (monthly). Clean v4 held-out F1 **0.9205** de-duplicated / **0.9235** native at 0.50 gate, 0% train/eval path overlap. |
| `KRISHNAPURI/q-trust-datasets` | 10 subsets, 30,258 rows, 1.1 GB; licenses MIT; `MANIFEST.json` marks REAL vs SYNTHETIC_DEMO. RiskBench pairs, migration outcomes, temporal histories are explicitly synthetic demo data. |
| `KRISHNAPURI/q-trust-code-corpus-v4` | v4 training corpus 17,171 files / 58 repos (per model card / EXPERIMENTS E-14). Labels are regex-derived weak labels. |

The brief's CodeBERT link is therefore **not** the production model; the
codebase (`ml-inference/app.py`, docs) correctly targets
`KRISHNAPURI/q-trust-crypto-detector` (v4).

## 2. Reproducible artifact verification (executed)

Added `scripts/verify_codebert_eval.py` (stdlib only) and ran:

```
$ python scripts/verify_codebert_eval.py
lang=c           n=1098 f1=0.9431
lang=cpp         n=  29 f1=0.5000
lang=csharp      n=  13 f1=0.9600
lang=javascript  n= 223 f1=0.6667
lang=python      n= 204 f1=0.8000
lang=rust        n= 137 f1=0.9457
lang=shell       n=  50 f1=0.8919
lang=solidity    n=  10 f1=1.0000
lang=swift       n=   2 f1=0.0000
lang=typescript  n=  13 f1=0.0000
v1 overlap_fraction=0.8763 clean_heldout=False
primary keep_longest: n=1779 P=0.9264 R=0.9146 F1=0.9205 accuracy=0.9095
raw: n=2238 P=0.9201 R=0.9088 F1=0.9144
MODEL EVAL VERIFY: PASS
```

What the script checks (from `qtrust_ai/artifacts/eval_dedup_v4.json` and
`eval_leakage_audit.json`):
- Recomputes precision/recall/F1/accuracy from `tp/fp/fn/tn` for every
  de-duplication policy (raw, keep_first, keep_last, keep_longest,
  unique_content) within ±5e-4 of stored values.
- Asserts `gate == 0.5` and `raw_reproduces_shipped == true`.
- Asserts v4 train/eval path overlap == 0 and `clean_heldout == true`; logs v1
  overlap 87.63% / v3 92.24% (leaky, not clean estimates).
- Asserts the headline `0.9205` appears in `EXPERIMENTS.md` and the artifact.

Also executed: `python scripts/verify_metric_consistency.py` →
`METRIC CONSISTENCY: PASS (legacy v1 F1=0.9395 ...; clean v4 F1=0.9205 at gate
0.5; 246 contract test functions; no stale-F1 or planner-superiority claims)`.

## 3. Metrics table (model of record, v4)

| Split / policy | n | Precision | Recall | F1 | Notes |
|---|---:|---:|---:|---:|---|
| Raw pinned | 2,238 | 0.9201 | 0.9088 | 0.9144 | duplicate `(source,path)` rows included |
| Dedup keep_first | 1,779 | 0.9272 | 0.9145 | 0.9208 | bound |
| Dedup keep_last | 1,779 | 0.9288 | 0.9159 | 0.9223 | bound (not selected by score) |
| **Dedup keep_longest (primary)** | **1,779** | **0.9264** | **0.9146** | **0.9205** | label-blind pre-declared policy |
| Dedup unique_content | 2,224 | 0.9198 | 0.9137 | 0.9167 | stricter exact-content dedupe |
| Native split raw (E-16, same gate) | 2,566 | 0.9232 | 0.9238 | 0.9235 | reporting split |
| ML-alone at 0.50 gate (E-16) | 2,238 raw | 0.9253 | 0.8850 | 0.9047 | transformer alone, not ensemble |

**Claim discipline:** 0.9205 is the **deterministic+transformer ensemble** on
the deduplicated pinned split. `ml-inference` serves the transformer alone, so
its own headline metric is approximately **ML-alone F1 0.9047** (E-16); docs
and API responses must not pair 0.9205 with transformer-only inference.

## 4. Known limitations (do not overclaim)

1. **Regex weak labels:** `is_crypto` is keyword-derived; F1 is bounded by
   labeler error. Human-reviewed gold labels (≥300 blinded files) are the only
   evidence-backed lever (CTO audit 02 §3/§4).
2. **Calibration is weak on v4:** `calibration_v4.json` temperature
   `T=1.841566`, ECE 0.411→0.388 (not production-grade calibration; call it
   "temperature-scaled", not "well-calibrated"). The legacy v1 temperature
   1.2142 must not be used for v4.
3. **Uneven language coverage:** C F1 0.943, Rust 0.946, Python 0.800, JS 0.667,
   C++ 0.500; Solidity n=10, Swift n=2, TypeScript n=13 (not enough data to
   claim performance).
4. **Synthetic subsets:** RiskBench pairs (10k), migration outcomes (5k), and
   temporal histories (200) are SYNTHETIC_DEMO, not expert/enterprise results.
5. **Local reproducibility gap (CTO-K):** raw corpus/checkpoint are on Hugging
   Face, not in the repo; `eval_dedup_v4.json` records an absolute path from the
   training machine. A pinned `benchmark_manifest.json` + fetch-and-score
   `make eval` is still open. Current verification recomputes metrics from
   shipped artifacts, not live inference.
6. **GPU/CPU negatives recorded:** more epochs (E-14b), more data (E-14c),
   bigger base (E-18), training dedupe (E-17) did not beat the canonical recipe.

## 5. ML deployment honesty checks

- Backend `ai-migration.ts` reports `detector.engine` based on the actual ML
  service runtime (`codeberta-v4-onnx`, `codeberta-v4-pytorch`, or
  `deterministic-pattern-fallback`), and `probability: null`, `modelId: null`,
  `inferenceRan: false` when no transformer ran.
- `ml-inference` must load the v4 model with the v4 temperature and pinned
  revision; see `docs/factory/TEST_EVIDENCE.md` for verification status.

## 6. Acceptance evidence summary

| Criterion | Status |
|---|---|
| Metrics recomputable from shipped artifact | PASS (`verify_codebert_eval.py`) |
| Metric consistency gate | PASS (`verify_metric_consistency.py`) |
| Legacy v1 not used in production path | PASS (code/docs default to v4 detector) |
| Live `make eval` against pinned HF revision + checkpoint hash | OPEN (CTO-K) |
| Human-reviewed ≥300-file gold set with κ | OPEN (requires human labeling) |
| Inference-service container load `/health loaded:true` | OPEN/verify in env with HF download (compose healthcheck added) |
