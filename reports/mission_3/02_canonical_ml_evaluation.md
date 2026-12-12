# Mission 3 — 02 Canonical ML Evaluation (Phase 2)

Question answered: does exactly one canonical, reproducible evaluation
exist for the published detector, and are the other numbers honestly
labeled? **Yes for the HF v4 checkpoint, with defined limits below.**
Machine-readable twin: `metric-registry.json` (same directory).

## Pipeline reconstruction (from repo code, read first-hand)

1. **Split** — `qtrust_ai/discovery/data_split.py`: source-keyed SHA-256
   buckets (`qtrust-code-split-v1:{seed}:{source}`, seed 42). Buckets
   0–1 = evaluation (20%), bucket 2 = calibration, 3–9 = fit.
   Corpus-size-independent, so eval sets stay comparable across corpus
   versions. The pinned eval = corpus-v3 digest split, 8 repos,
   2,238 raw records / 1,779 unique `(source, path)`.
2. **Training** — `scripts/train_discovery_v4.py`: CodeBERTa-small-v1
   fine-tune, 3 epochs, batch 16, max_len 256, CPU, 14,933 fit examples.
   New v4 repos forced into training so the pinned eval stays
   byte-identical to v3's. Checkpoint:
   `qtrust_ai/artifacts/crypto_codebert_v4` (gitignored, HF-only).
3. **Gate selection** — `scripts/analyze_ensemble_threshold.py`: raw
   per-file ML probabilities + static flags recorded once; gate swept
   without re-inference. Discipline enforced in code: *select on
   native split, report on pinned*. Legacy 0.85 gate → selected 0.50.
4. **Leakage audit** — `scripts/audit_eval_leakage.py` →
   `eval_leakage_audit.json`: exact-path overlap of each checkpoint's
   training corpus with the pinned eval: **v1 1559/1779 = 0.8763,
   v3 1641/1779 = 0.9224, v4 0/1779 = 0.0**. v1/v3 scores on this split
   are memorization, not held-out estimates.
5. **Dedup re-measurement** — `scripts/evaluate_dedup_eval.py` →
   `eval_dedup_v4.json`: the eval split carries 459 duplicate records
   (194 keys with differing code, 22 with conflicting labels). Four
   policies recomputed at gate 0.5; raw row asserts reproduction of the
   shipped number (`raw_reproduces_shipped=true`).

## Canonical result (single designated headline)

**E-CANON-V4-DET-2026-10-26** — v4 checkpoint, gate 0.5, pinned split,
`keep_longest` dedup: n=1779, TP932/FP74/FN87/TN686,
**P 0.9264 / R 0.9146 / F1 0.9205**, accuracy 0.9095, FN rate 0.0854.

Why `keep_longest`: label-blind selection of the most complete version
of each path (the artifact's stated rationale); the other policies are
sensitivity bounds (F1 0.9167–0.9223), not rivals.

## Arithmetic verification (this session)

All 8 P/R/F1 triples recomputed from stored confusion counts:
**MATCH 8/8** (`evidence/eval-arithmetic-check.txt`). The artifacts are
internally consistent; the earlier confusion was labeling, not math.

## What the canonical number does and does not mean

- It describes the **HF CodeBERTa detector checkpoint** evaluated
  offline. It does **not** describe backend snippet results (regex,
  Phase 1), repo-scan output, or the Python stub/fallback.
- Near-duplicate leakage beyond exact `(source, path)` was **not**
  measured. "0.0 overlap" = exact-path only. NOT VERIFIED beyond that.
- No confidence intervals exist in artifacts; none invented.
- The eval scripts hardcode a Windows corpus path
  (`C:\Users\Devesh tiwari\...` in `evaluate_dedup_eval.py`,
  `DATASETS` in two sibling scripts) — fresh-clone reproduction needs
  a path override (Phase 3).

## Gate alignment

`scripts/verify_metric_consistency.py` already pins 0.9205/0.9144 and
0.9395/0.9279/0.9514. No gate change needed; this registry is the
canonical pointer the gate's numbers refer to. Retry-after-correction
figures (0.8966/0.9077) remain quotable only as historical rows above.
