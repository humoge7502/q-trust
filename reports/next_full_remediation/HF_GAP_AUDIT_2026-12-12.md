# Q-Trust — Deep Gap Audit: GitHub Repo × Hugging Face Assets

**Date:** 2026-12-12 · **Scope:** `github.com/humoge7502/q-trust` (via the local checkout,
branch `docs/mission2-redteam-addendum`, mainline `2572c3d`) cross-checked against
`KRISHNAPURI/q-trust-codebert`, `KRISHNAPURI/q-trust-datasets`,
`KRISHNAPURI/q-trust-scanner`, plus the two siblings they reference
(`q-trust-crypto-detector`, `q-trust-code-corpus-v4`).
**Method:** live HF pages/cards/file-trees fetched first-hand; every local claim verified
against source, manifests, and artifacts in this repo. Sandbox egress to HF's REST API was
truncated, so HF evidence comes from rendered pages/raw files; anything not fetched is
marked NOT VERIFIED, never assumed.

---

## Executive verdict

**The four public assets are genuinely one project: the same author, the same artifacts,
and — unusually — the same confessions.** The HF model card for v1 openly declares its
87.6% train/eval leakage and "Superseded" status; the local leakage-audit artifact proves
it numerically (v1 87.63%, v3 92.24%, v4 0.0%). The checkpoint hashes published inside the
HF v1 repo's `reports/models.sha256` match this repo's `models.sha256` **byte-for-byte on
all 7 entries**, and `sha256sum -c` passes locally. That is real, verifiable provenance.

The gaps are not about honesty of the artifacts — they are about **where the truth lives
and what the runtime actually uses**:

1. **The v4 detector checkpoint (and the code corpora) exist only on Hugging Face.**
   `qtrust_ai/artifacts/crypto_codebert_v4/` is gitignored and absent locally; the corpora
   (`code_corpus_v*.json`, 155–203 MB each) are not in this repo at all. Anyone cloning
   GitHub alone cannot reproduce the Space, the export script's default run, or the
   detector's training. HF is the single source of truth for the ML weights — a bus-factor
   and reproducibility risk the repo never states.
2. **No production code path loads the HF detector.** The backend snippet scanner is a
   regex engine (`engine: "qtrust-pattern-ast-v1"`) that stamps HF lineage metadata
   (`model_id`, `clean_eval_f1: 0.9205`) onto its responses; the Python ML detector
   (`qtrust_ai/discovery/code_detector.py`) is a documented stub with deterministic
   fallback scoring. The only place the v4 ONNX model actually runs is the browser Space.
   The README's "Code discovery model" row and the API's `detector` block therefore
   describe a model the shipped scanner does not execute.
3. **Three F1 numbers circulate for v4 (0.8966 / 0.9077 / 0.9205)** depending on artifact:
   training report (pinned/native, duplicate-inflated) vs dedup eval (0.9205, the one
   cited everywhere). Each is defensible, but nothing in the repo tells a reader which to
   quote — the leakage audit's own conclusion still says "0.8966 pinned / 0.9077 native is
   the only trustworthy number", contradicting the README's headline 0.9205.
4. **The Space is alive but thin**: static SDK, Running, correct file set
   (index.html/style.css/README), correctly pointing at the v4 detector repo. Its
   interactive classification could not be exercised from this sandbox (JS shell; egress
   blocked) — recorded as NOT VERIFIED, not as failure. One inconsistency: the Space was
   submitted under the user-supplied URL `q-trust-scanner` (correct), but its card footer
   (`deploy/hf-space/README.md`, the source of truth for the Space repo) carries
   `models:`/`datasets:` frontmatter pointing at `q-trust-crypto-detector` /
   `q-trust-code-corpus-v4` — both exist, so this is consistent, merely indirect.

Everything else cross-checks cleanly (see §Verified-consistent).

---

## Asset-by-asset findings

### 1. `KRISHNAPURI/q-trust-codebert` (model, v1 legacy)

- **What it is:** CodeBERTa-small fine-tune (83.5M params, 2-label, 256-token cap),
  `model.safetensors` 334 MB + duplicated under `crypto_codebert/`, `onnx/model_quantized.onnx`
  83.9 MB, plus `gnn/model_ddp_v3.pt`, `rl/rl_agent_real.pt`, `side-channel/anomaly_model.pt`,
  `reports/{models.sha256, benchmark_comparison.json, training_report_real.json}`.
- **Card honesty: exemplary.** YAML declares `base_model: huggingface/CodeBERTa-small-v1`,
  dataset link, MIT; body states "Superseded", the 87.6% leakage finding (audit 2026-10-23),
  "not a clean generalization estimate", successor F1s, weak-label caveat, "not a misuse
  detector / no SOTA claim", recall 0.877 on CryptoAPI-Bench caveat. Local card source:
  `deploy/hf-cards/q-trust-codebert.md` — matches the live card.
- **Gap G-A1 (duplication):** the same 334 MB safetensors appears twice (root +
  `crypto_codebert/`). Harmless but doubles storage/download confusion; which copy is
  canonical is unstated. The live `config.json` (RobertaForSequenceClassification, 6 layers,
  768 hidden, 52k vocab) matches CodeBERTa-small.
- **Gap G-A2 (bundle sprawl):** GNN/RL/side-channel `.pt` files ride along in a
  "codebert" repo. Their hashes in `reports/models.sha256` match this repo's planner/
  inspector checkpoints exactly (verified §Verified-consistent) — provenance is fine, but a
  consumer downloading "the codebert model" also gets three unrelated models with no
  per-file explanation in the card body.
- **Gap G-A3 (legacy model still runnable):** the card's own usage snippet loads v1
  (`pipeline(..., model="KRISHNAPURI/q-trust-codebert")` → `LABEL_1 0.99` example). Anyone
  following the snippet gets the leak-trained model with a confident example output. The
  "Superseded" banner mitigates; a deprecation warning *in the snippet itself* would close it.

### 2. `KRISHNAPURI/q-trust-crypto-detector` (model, v4 current — not in the user's list, found via cards)

- **What it is:** 756 MB repo: `model.safetensors` 334 MB, `onnx/` (fp32 + int8 ~84 MB per
  card), `training_config.json`, `artifacts/`. Card states the dedup-digest primary metric
  (gate 0.50, P 0.9264 / R 0.9146 / **F1 0.9205**, n=1,779), license **apache-2.0** (note:
  v1 card says MIT — different licenses for sibling artifacts of one project), base
  CodeBERTa-small-v1, dataset `q-trust-code-corpus-v4`.
- **Gap G-A4 (license drift):** v1 = MIT, v4 detector = Apache-2.0, v4 corpus = Apache-2.0
  with per-file upstream terms, datasets bundle = MIT, Space = Apache-2.0. A consumer
  bundling all four gets three regimes with no cross-reference. Pick one project license
  or document the split on each card.
- **Gap G-A5 (checkpoint not in GitHub):** `training_config.json` exists on HF; locally,
  `qtrust_ai/artifacts/crypto_codebert_v4/` (the export script's default input) does not
  exist and is gitignored (`.gitignore:160 qtrust_ai/artifacts/`). `scripts/export_detector_onnx.py`
  therefore cannot run from a fresh clone. The weights' only home is HF.
- **Gap G-A6 (Space loads from HF at runtime):** `deploy/hf-space/index.html:166`
  `const MODEL = "KRISHNAPURI/q-trust-crypto-detector"` — correct target, but the Space's
  correctness depends on HF availability + transformers.js CDN behavior; no local fallback
  or pinned revision. Acceptable for a demo; worth one line in the Space README.

### 3. `KRISHNAPURI/q-trust-datasets` (dataset bundle, 1.1 GB)

- **What it is:** umbrella bundle — `code_corpus.json` (155 MB) through `code_corpus_v5.json`
  (203 MB), TLS scans (283 hosts, 2026-09-18), NVD CVEs (407×16 libs), vendor data (16),
  `qtrust_data/` medallion (bronze/silver 277, gold, 51 raw captures), `planner/data/estates_v1/`
  (500 synthetic graphs), `inspector/data/traces_v1/` (5 liboqs traces ×10K),
  `traces_real_54/`, `real_cboms/`, `SHA256SUMS.txt` (991 kB, "6,006-file release bundle"),
  per-directory `MANIFEST.json` with `REAL`/`SYNTHETIC_DEMO` status. Viewer: 10 subsets,
  30,258 rows, 934 downloads/mo.
- **Card honesty: strong.** States regex weak labels throughout, RiskBench = synthetic demo,
  "never publish demo data as expert results", third-party corpora (SolidiFI/SmartBugs/EIPs/
  WebAuthn) explicitly **not** re-hosted.
- **Gap G-A7 (umbrella vs canonical corpus confusion):** the v4 detector's card points at a
  *separate* dataset repo (`q-trust-code-corpus-v4`, 198 MB, viewer broken with
  `TooBigContentError`), while this bundle also carries `code_corpus_v4_dedup.json` (171 MB).
  Two homes for "v4 corpus" with no stated relationship. A researcher cannot tell which is
  canonical without reading `scripts/push_to_hf.py`.
- **Gap G-A8 (viewer split ≠ raw bundle):** the HF viewer exposes 10 parquet subsets
  (30,258 rows) while the repo root is dominated by multi-hundred-MB JSON files the viewer
  doesn't surface as datasets. Fine functionally; the DATASETS.md (8.14 kB) presumably
  explains, but the landing card should say "start with DATASETS.md" in its first lines.
- **Gap G-A9 (provenance of eval dedup):** `eval_dedup_v4.json` records the corpus path as a
  Windows absolute path on another machine (`C:\Users\Devesh tiwari\...`). Provenance is
  honest but non-portable; a content hash of the corpus file would serve better. (The
  bundle's own `SHA256SUMS.txt` presumably covers this — not fetched here due to egress;
  NOT VERIFIED line-by-line.)
- **Gap G-A10 (stale counts risk):** lineage counts v1→v5 (13,973 → 17,831 files) are stated
  in the card; the corpus-v4 repo claims 17,171 records/58 repos while README:461 claims
  the same 17,171/58. Consistent today; will drift silently on the next corpus version.

### 4. `KRISHNAPURI/q-trust-scanner` (Space)

- **What it is:** static SDK Space, Running (fetched live), 4 files
  (`.gitattributes`, `README.md` 1.87 kB, `index.html` 13.4 kB, `style.css` 15.1 kB) —
  byte-consistent with the in-repo source `deploy/hf-space/` (same filenames; sizes
  plausible). Card: models=`q-trust-crypto-detector`, datasets=`q-trust-code-corpus-v4`,
  license apache-2.0, short_description matches the repo README.
- **Runtime:** NOT VERIFIED interactively from this sandbox (JS-rendered shell;
  `hf.space` subdomain fetch 404'd through the sandbox proxy; REST egress truncated).
  The container state is "Running" per HF's own page. The in-browser WASM/ONNX claim
  ("runs locally, no upload") matches the code: transformers.js `pipeline("text-classification",
  MODEL, ...)` with the quantized ONNX (`deploy/hf-space/index.html:254`), with an explicit
  load-failure message path (line 266). Privacy claim = accurate by construction.
- **Gap G-A11 (no uptime/version badge hygiene):** Space README (live) still says
  experiments "E-14c v5 training was a recorded negative" — current as of push time; will
  stale silently. Low severity.
- **Gap G-A12 (README demo row overstates stack):** `README.md:220` "paste code, get
  crypto-usage classification (runs locally via ONNX, no upload)" — true **of the Space**.
  But `README.md:461`'s "Code discovery model" row sits in the product capability table,
  implying the shipped product has this model. It doesn't (§Gap G-A13).

### 5. GitHub repo ↔ HF cross-consistency

- **Gap G-A13 (the big one — lineage labels vs runtime):** `backend/src/services/snippet-scan.ts:239-256`
  returns `engine: "qtrust-pattern-ast-v1"` **and** `model_id: "KRISHNAPURI/q-trust-crypto-detector"`,
  `clean_eval_f1: 0.9205`. A pinned test (`backend/tests/hackathon-features.test.ts:32`)
  asserts the model_id. Consumers of the API will reasonably believe the HF model performed
  the scan. Either run the model (ONNX Runtime is already a backend dep lineage via
  onnxruntime-web?) or rename the fields to `lineage_model_id` / drop `clean_eval_f1` from
  the response. As shipped, this is the single most misleading seam in the project.
- **Gap G-A14 (Python ML path is a stub):** `qtrust_ai/discovery/code_detector.py:11` —
  "CryptoCodeBERT stub that falls back deterministically"; `_deterministic_score` (hash-seeded)
  stands in when torch/transformers absent, and "static-rule hits decisive: the trusted
  deterministic layer cannot be vetoed by the ML fallback" (line 14). Honest in code,
  invisible in product claims. The calibration module (`calibration.py`) is real and
  matched to `paper/analysis/codebert_eval.json`, so the *evaluation* machinery exists —
  the *inference* wiring does not.
- **Gap G-A15 (docs drift vs artifacts):** `GAP_ANALYSIS_REPORT.md` (2026-10-23) predates the
  v4 cleanup claims it audits; it still describes the stale pre-reanalysis F1-vs-0.9395
  discrepancy as a live error and `broadcast/` on Base Sepolia as fact. Mission-2 §07
  found no broadcast artifacts in the current tree. The report is a useful fossil; it
  should carry a "superseded in part" banner (correction note), or a reader will treat its
  TL;DR as current.
- **Gap G-A16 (README throughput of numbers):** README cites F1 0.9205 (dedup), 0.9235
  (native), legacy 0.9395 "retained as a record" — all reconcilable via artifacts, but the
  leakage audit's conclusion text (`eval_leakage_audit.json`) still calls 0.8966/0.9077
  "the only trustworthy number". One canonical sentence + artifact pointers would end the
  three-number ambiguity.

## Verified-consistent (checked first-hand, no gap)

- **Hash correspondence (strongest evidence):** HF `q-trust-codebert/reports/models.sha256`
  == repo `models.sha256` on all 7 entries (anomaly, side_channel ×2, planner ×4);
  `planner/models.sha256` is the consistent planner-relative copy; local
  `shasum -a 256 -c models.sha256` → all OK.
- **Leakage story:** `eval_leakage_audit.json` per-checkpoint overlaps (v1 1559/1779 =
  87.63%, v3 92.24%, v4 0) and per-repo table match both HF cards' claims and README:461.
- **F1 0.9205 provenance:** `eval_dedup_v4.json` line 59 `f1: 0.9205` at gate 0.5 on the
  pinned digest split (seed 42, repo-disjoint); 0.8966 (`training_report_v4.json:47`) and
  0.9077 (`:122`) are the duplicate-inflated pinned/native figures — reconciled, see G-A16.
- **Config correspondence:** HF v1 `config.json` = RobertaForSequenceClassification,
  6 layers/768/12 heads/52k vocab — matches CodeBERTa-small and the local card claims.
- **Space wiring:** live Space file set == `deploy/hf-space/` source names; `MODEL` constant
  points at the v4 detector (not the legacy v1); card frontmatter models/datasets resolve
  to existing repos; push script (`scripts/push_to_hf.py`) names all five IDs consistently.
- **Dataset card status discipline:** REAL/SYNTHETIC_DEMO manifests, weak-label disclosure,
  no-rehost statement for third-party corpora — all present live on HF.
- **GitHub surface:** README badges/links (lines 94, 220, 544) resolve to the live Space/
  dataset/model URLs above; `inspector/README.md:116` dataset link valid.

## NOT VERIFIED (egress limits — stated, not assumed)

- Interactive Space classification (model load + inference in browser).
- Line-by-line `SHA256SUMS.txt` contents of the dataset bundle (991 kB) vs local files.
- Whether HF `onnx/model_quantized.onnx` (v1: 83.9 MB; v4: ~84 MB) byte-matches a fresh
  `scripts/export_detector_onnx.py` run (checkpoint absent locally — G-A5).
- Live GitHub repo file tree beyond this checkout (assume = origin main `2572c3d` at audit).

## Recommended fixes (priority order)

1. **G-A13**: rename snippet-scan detector fields to lineage-only semantics (or wire real
   ONNX inference). Update the pinned test accordingly. *(correctness of claims)*
2. **G-A5/A6**: state HF-as-source-of-truth in README's ML section; add a
   `huggingface_hub.snapshot_download` bootstrap script so a fresh clone can fetch the v4
   checkpoint + corpus with one command; pin a revision in the Space loader.
3. **G-A16**: one canonical metrics sentence (README + leakage-audit conclusion +
   training report) naming dedup F1 0.9205 as primary and 0.8966/0.9077 as
   duplicate-inflated ancestors.
4. **G-A4**: unify or cross-document licenses across the five HF repos.
5. **G-A7**: declare which corpus-v4 home is canonical; link from both cards.
6. **G-A3**: add a "legacy — do not use for inference" comment inside the v1 card's
   usage snippet; delete the duplicate safetensors copy (G-A1) at next push.
7. **G-A15**: banner GAP_ANALYSIS_REPORT.md as a dated fossil with pointer to this audit.

## Sources

- https://huggingface.co/KRISHNAPURI/q-trust-codebert (+ `/tree/main`, `/tree/main/onnx`, `/tree/main/crypto_codebert`, `/tree/main/reports`, raw `README.md`, `config.json`, `reports/models.sha256`)
- https://huggingface.co/KRISHNAPURI/q-trust-crypto-detector (+ `/tree/main`)
- https://huggingface.co/datasets/KRISHNAPURI/q-trust-datasets (+ `/tree/main`)
- https://huggingface.co/datasets/KRISHNAPURI/q-trust-code-corpus-v4
- https://huggingface.co/spaces/KRISHNAPURI/q-trust-scanner (+ `/tree/main`)
- Local: `models.sha256`, `planner/models.sha256`, `qtrust_ai/artifacts/{eval_leakage_audit,eval_dedup_v4,training_report_v4}.json`, `backend/src/services/snippet-scan.ts`, `qtrust_ai/discovery/code_detector.py`, `deploy/hf-space/`, `deploy/hf-cards/`, `scripts/{push_to_hf,export_detector_onnx}.py`, `README.md`
