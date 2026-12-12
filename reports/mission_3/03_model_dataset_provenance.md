# Mission 3 — 03 Model & Dataset Provenance (Phase 3)

Method: HF Hub API (`/api/...` + `/tree/...?expand=true`) fetched this
session (HTTP 200, real payloads in `evidence/hf-*-api.json` /
`hf-tree-*.json`), HEAD etag probes for LFS identity, and one full
185 MB corpus download with hash verification. The earlier sessions'
sandbox truncation did not recur.

## Fresh-clone test (clean worktree of HEAD)

| Question | Answer (VERIFIED) |
|---|---|
| Checkpoint in clone? | **No** — `qtrust_ai/artifacts/crypto_codebert_v4` absent (gitignored) |
| Corpora in clone? | **No** — no `code_corpus*.json` anywhere in tree |
| Exporter runs? | **No** — `ModuleNotFoundError: numpy` first; checkpoint path absent behind it |
| Eval scripts portable? | **No** — 3 scripts hardcode `C:\Users\Devesh tiwari\...` |
| Split reconstructible? | **Yes, exactly** — downloaded corpus-v3 → `split_corpus(seed=42)` → 2238 raw / 1779 unique / 459 dup / 1217 crypto, matching `eval_dedup_v4.json` |
| Corpus integrity? | **Yes** — downloaded SHA-256 `a3bb8c57…` == HF LFS oid. But published `SHA256SUMS.txt` (990,931 B, 6009 lines) covers the OLD `Q-Trust_Dataset_Collection/` layout and contains **no line for the current root corpora** — stale checksum file (owner-actionable, Phase 5) |
| Anonymous download works? | **Yes** — API 200, resolve 200, no token. ~230 s for 185 MB on this link |

## Canonical artifact pointers

- **Detector (canonical):** `KRISHNAPURI/q-trust-crypto-detector`
  @ `ed44915d…`, Apache-2.0 tag, 751,594,686 B used storage.
  `model.safetensors` 333,822,200 B oid `bfffe1c7…`;
  `onnx/model_quantized.onnx` 83,848,733 B oid `424203ca…`;
  `training_config.json` (CodeBERTa-small-v1, 3 ep, lr 2e-5, seed 42).
- **Legacy v1:** `KRISHNAPURI/q-trust-codebert` @ `c97d0a8d…`, MIT tag.
  Root `model.safetensors` and `crypto_codebert/model.safetensors` are
  **byte-identical** (same oid `f025d70e…`, confirmed by tree + HEAD).
  `reports/models.sha256` matches repo `models.sha256` 7/7 (.pt only).
- **Datasets bundle:** `KRISHNAPURI/q-trust-datasets` @ `dc65593b…`,
  MIT tag, 847 siblings, 1,078,522,805 B. Root corpora v1–v5 with LFS
  oids in `artifact-manifest.json`.
- **Corpus v4:** `KRISHNAPURI/q-trust-code-corpus-v4`, Apache-2.0 tag,
  `code_corpus_v4.json` 197,850,423 B oid `e1d34191…`.
  (Prior notes saying `q-trust-corpus-v4` were wrong — that ID 401s;
  correct ID confirmed via author listing.)
- **Space:** `KRISHNAPURI/q-trust-scanner` @ `d4b68b33…`, runtime
  RUNNING (API), 4 files, card license apache-2.0.

Machine-readable manifest: `artifact-manifest.json` (this directory).

## Reproduction procedure

`docs/ML_REPRODUCIBILITY.md` — download commands, verified hashes,
split reconstruction, the three path blockers, retrain command, and
the honest NOT-reproducible list. No large artifacts committed.

## Verdicts

| Claim | Verdict |
|---|---|
| HF artifacts exist at documented IDs with recorded hashes | VERIFIED |
| Fresh clone reproduces published numbers unaided | **FAILED** (checkpoint + corpora + ML deps + hardcoded paths all missing) |
| Split/eval numbers reconstructible from public corpus | VERIFIED (exact counts) |
| Published SHA256SUMS.txt covers current corpora | **FAILED** (stale layout; use LFS oids) |
| .pt manifest integrity (repo + HF copy) | VERIFIED 7/7 both |
