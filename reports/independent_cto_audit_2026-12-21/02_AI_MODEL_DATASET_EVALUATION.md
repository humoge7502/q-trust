# AI Model & Dataset Evaluation (independent)

**Snapshot:** 2026-12-21. Sources: `EXPERIMENTS.md` (E-13..E-19),
`qtrust_ai/artifacts/*`, `ml-inference/app.py`, `docs/TRUTH_AUDIT.md`,
`DATASETS.md`, and the Hugging Face pages for `q-trust-codebert`,
`q-trust-crypto-detector`, `q-trust-datasets`, `q-trust-code-corpus-v4`.

The project's own honesty about leakage is a strength I verified rather than
assumed. The remaining problems are consolidation and claim discipline.

---

## 1. What the evidence actually supports (verified)

- **Model of record:** `CodeBERTa-small` fine-tune, corpus v4, 3 epochs,
  max_len 256, batch 16, CPU. Clean held-out (0% train/eval path overlap):
  **F1 0.9205 de-duplicated (1779 files) / 0.9235 native (2566) at gate 0.50**,
  from `eval_dedup_v4.json` + E-16. Precision/recall trade at the 0.50 gate is
  honest (P 0.9264 / R 0.9146 dedup).
- **Leakage correction verified:** `eval_leakage_audit.json` shows 87.6% exact
  path overlap for v1 (92.2% v3) on the naive split → v1's old F1 0.9395 is
  superseded. The link the mission gives (`KRISHNAPURI/q-trust-codebert`) is that
  legacy v1 checkpoint; production must point at `q-trust-crypto-detector`.
- **Recorded negatives are real and valuable:** more epochs (E-14b), more data
  (E-14c, v5), bigger base (E-18 codebert-base), and training dedupe (E-17)
  **did not** beat the canonical recipe. This is a credible local-optimum result.
- **Baseline beat:** TF-IDF+LogReg 0.6675 vs 0.9205 → the fine-tune is doing real
  work, not memorisation on this split.
- **Data labelling honesty:** v4 corpus labels are **regex-derived** (`is_crypto`
  = keyword present). The card states this. That means the metric upper-bounds
  the *labeler*, not cryptographic truth.

---

## 2. Defects and risks (verified)

**A1 — Wrong temperature shipped for v4.** `ml-inference/app.py` and Dockerfile
use `QTRUST_CODEBERT_TEMPERATURE=1.2142`. That value is `calibration.json`
(v1-era, n=2415). v4's own calibration artifact is `calibration_v4.json`:
**T = 1.841566**. Applying the v1 temperature to v4 mis-calibrates the output.

**A2 — v4 calibration quality is poor, "calibrated" overstates.** `calibration_v4.json`
records ECE **0.411 → 0.388** after fitting — still very high (a well-calibrated
binary classifier is <0.05–0.10). `ml-inference` calls the service
"temperature-calibrated"; that is technically true but materially misleading for
v4. *Fix:* either re-fit calibration (e.g. on the de-duplicated native predictions
with a proper split, report Brier/ECE), or downgrade the claim to "temperature-
scaled (v4 ECE ≈ 0.39, not production-calibrated)".

**A3 — Claimed F1 is the ensemble metric, the service runs the transformer only.**
0.9205 comes from fusing the transformer with the deterministic layers (E-16);
ML-alone is **0.9047**. `ml-inference` runs only the transformer and returns a
single threshold, yet the surrounding docs present 0.9205 as its headline.
*Fix:* either move the deterministic ensemble into the service, or label the
service's own metrics (ML-alone) and stop citing the ensemble F1 next to a
transformer-only call.

**A4 — Deployment cannot load the model (Stage 2 blocker).** `ml-inference`
requirements install `onnxruntime`, `transformers`, `numpy` — **no `torch`** — and
Dockerfile/compose set **no `QTRUST_CODEBERT_ONNX_PATH`**. `_load_model()` skips
the ONNX branch (empty path) and calls `AutoModelForSequenceClassification`
(needs torch) → runtime `unavailable`, `/predict` 503. The backend then silently
falls back to deterministic (honest fallback, but the "AI migration" feature is
not actually served).
*Fix:* bake/download `onnx/model.onnx` (the model card advertises an fp32 + int8
export), set `QTRUST_CODEBERT_ONNX_PATH`, pin `QTRUST_CODEBERT_REVISION` to a
commit SHA + record a SHA-256, and add a compose healthcheck asserting
`loaded:true`.

**A5 — Unpinned model revision + fail-open auth.** `MODEL_REVISION` defaults to
`main` (supply-chain risk; E-18 elsewhere pinned a SHA). `_check_auth` returns
early when `API_KEY` is empty (fail-open). *Fix:* require a SHA revision (or
local ONNX file with hash) and fail closed in production if `QTRUST_ML_API_KEY`
is unset.

**A6 — Engine label dishonesty under PyTorch runtime.** Backend hard-codes
`engine: "codeberta-v4-onnx"` even when the service reports `runtime: "pytorch"`.
*Fix:* pass through the real runtime in the detector identity (the invariant
"ML honesty" deserves this).

**A7 — Dataset reproducibility gap.** `qtrust_data/` is almost empty in the
working tree; `eval_dedup_v4.json` references an absolute path on another
machine (`C:\Users\Devesh tiwari\...`). A reviewer cannot reproduce the headline
metric from the repo alone. *Fix:* a `make eval` that fetches the pinned HF
dataset revision + checkpoint SHA and reproduces the numbers, with a
`MANIFEST.json` of hashes (the repo says the datasets package has one; the repo
itself should not depend on an ad-hoc local path).

**A8 — Label noise is the binding constraint (already proven).** E-14c/E-19
show newer-vintage sources score worse (P −10.4 on post-v1 sources) and the
reviewed-label queue exists (`qtrust_data/label_review_queue_v1.jsonl`). No
further epochs/size/data-dedupe experiment will move the number. The only
evidence-backed lever is **human-reviewed labels**.

**A9 — Synthetic datasets must stay labelled.** RiskBench pairs, migration
outcomes, and temporal snapshots are `SYNTHETIC_DEMO`. This is already honestly
marked in `DATASETS.md` and file manifests; the risk is downstream reuse in a
benchmark or pitch without the label. *Fix:* encode `data_origin` in every
consumer (metrics, API responses, model cards) so synthetic rows can never be
aggregated silently with real rows.

**A10 — Language coverage is uneven.** Per E-16 de-duplicated pinned view:
C++ F1 ~0.50, Python ~0.80, JS ~0.67, Solidity 1.0 (n small, ~10 files), Rust
0.946. The model card says 12 languages; the low-resource languages (C++, JS)
are materially weaker. *Fix:* report per-language F1 in the model card and the
service health endpoint; do not claim uniform multi-language performance.

---

## 3. Reproducible evaluation benchmark (design — recommend implementing)

A reviewer-run benchmark that OpenCode can ship:

1. **Frozen artifacts:** pin corpus revision hash, checkpoint SHA-256, tokenizer
   revision, ONNX hash, calibration params in one `benchmark_manifest.json`.
2. **Splits:** digest-keyed repo-disjoint split (`qtrust_ai/discovery/data_split.py`),
   plus the pinned/de-duplicated views. Report raw and `keep_longest` and
   `unique_content` (already computed) — do not pick the max.
3. **Metrics (fixed set):** per-split P/R/F1 at a declared threshold, ECE(10-bin),
   Brier, calibration temperature, per-language F1, FN rate, and **bootstrap 95%
   CI** (n≈1,779 → ±~0.012 F1; the ~0.002 differences the project chased in E-17c
   are inside noise — that is the right way to say "no improvement").
4. **Statistical honesty:** single-run results get a seed-replicate budget or are
   explicitly labelled single-run; the 0.0025 GPU-control delta is noise, not a win.
5. **Baselines:** TF-IDF+LogReg (have it), plus a simple regex-only rule layer,
   so the transformer's marginal value is visible.
6. **Ensemble harness:** score the deterministic layers + transformer once, report
   both ML-alone and ensemble at the gate, so the 0.9047 vs 0.9205 distinction is
   impossible to confuse.
7. **Leakage audit as a gate:** fail the benchmark if any eval `(source, path)`
   appears in train, or if a corpus revision changes without re-running the audit.
8. **Reviewed-label gold set (the real upgrade):** have 1–2 people label ≥300
   blinded boundary files from newer-vintage sources; report model F1 vs review
   agreement (Cohen's κ) and use it to prove/disprove label-noise as the ceiling.
   This is the only experiment the evidence says can raise the real number.

---

## 4. Alternatives — evidence-based comparison

Do **not** rewrite. The evidence (E-14b/c/E-18) already shows more epochs, more
data, and a bigger base model lose to the canonical recipe. Based on that:

| Option | Expected gain | Cost / risk | Recommendation |
|---|---|---|---|
| Keep CodeBERTa v4 (current) | baseline 0.92 | already trained | **Ship** |
| Retrain same recipe on human-reviewed labels | **only lever with evidence** | 300–1000 reviewed labels | **Do this first** |
| codebert-base + tuned recipe | E-18 lost at batch 8; confounded | GPU, needs batch-8-fair retest | Test only after labels |
| Modern code encoder (e.g. starcoder/graphcodebert) | unknown; no evidence here | deployment cost, latency | Only with a benchmark run |
| Deeper static analysis (AST/dataflow), not ML | improves *call-site* precision, not "is-crypto" | engineering, complementary | **High value** for enterprise CBOMs |
| Regex-only / TF-IDF baseline | 0.67 / cheap | low | Keep as baseline + fallback |

Latency/cost note (hypothesis, must be measured): the transformer at max_len 256
on CPU is the dominant inference cost; the int8 ONNX export (~84 MB per the
model card) is the right deployment target for the microservice — measure p50/p95
and tokenisation cost before claiming any latency SLA.

---

## 5. Acceptance criteria for the ML workstream

- `ml-inference` boots in compose with `loaded:true`, pinned SHA revision + ONNX
  hash, fail-closed API key, and a test asserting the temperature equals the v4
  calibration artifact.
- Service reports `ml_alone_f1` (0.9047-style) separately from any ensemble F1;
  no doc pairs 0.9205 with transformer-only inference.
- A `make eval` reproduces 0.9205/0.9144/0.9039 from pinned artifacts with no
  absolute path on another machine.
- Model card lists per-language F1, the regex-label limitation, synthetic-data
  markers, and the v1-legacy warning (the mission-linked `q-trust-codebert` is
  v1; the card should say so and link to v4).
- A reviewed-label gold set (≥300 blinded boundary files) exists with κ reported.
