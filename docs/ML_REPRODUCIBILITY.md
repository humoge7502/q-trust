# ML Reproducibility Guide (Mission 3)

How an independent developer reproduces Q-Trust's published ML results
from public artifacts. Every step below was executed in Mission 3
unless marked otherwise. Full provenance:
`reports/mission_3/03_model_dataset_provenance.md` +
`reports/mission_3/artifact-manifest.json`.

## 1. What exists where

| Artifact | Location | Size | Integrity anchor |
|---|---|---|---|
| v4 detector (canonical) | HF `KRISHNAPURI/q-trust-crypto-detector` | safetensors 333,822,200 B; onnx int8 83,848,733 B | LFS oid = SHA-256 (`bfffe1c7…` / `424203ca…`) |
| Legacy v1 model | HF `KRISHNAPURI/q-trust-codebert` | same safetensors size (different oid) | `f025d70e…`; duplicate copy at `crypto_codebert/` |
| Corpus v3 (pinned eval source) | HF datasets `q-trust-datasets/code_corpus_v3.json` | 185,153,370 B | LFS oid `a3bb8c57…`; **not** in published SHA256SUMS.txt (stale layout) |
| Corpus v4 (training) | HF `KRISHNAPURI/q-trust-code-corpus-v4/code_corpus_v4.json` | 197,850,423 B | LFS oid `e1d34191…` |
| .pt checkpoints (inspector/planner) | this repo | ~3 MB total | `models.sha256` (7/7 verified) |

A fresh clone contains **neither** the v4 checkpoint **nor** any corpus
(verified in a clean worktree). JSON eval reports are in
`qtrust_ai/artifacts/`.

## 2. Download (anonymous, no token needed)

```bash
# corpus v3 — pinned eval source (185 MB; ~4 min on this link)
curl -L -o code_corpus_v3.json \
  https://huggingface.co/datasets/KRISHNAPURI/q-trust-datasets/resolve/main/code_corpus_v3.json
shasum -a 256 code_corpus_v3.json
# expect a3bb8c578761a586a44802dbce82d3e2e20d35273d5454cd4896d9e2bc916dc1

# corpus v4 — training corpus (198 MB)
curl -L -o code_corpus_v4.json \
  https://huggingface.co/datasets/KRISHNAPURI/q-trust-code-corpus-v4/resolve/main/code_corpus_v4.json

# v4 checkpoint (only needed for ONNX re-export / local inference)
curl -L -o model.safetensors \
  https://huggingface.co/KRISHNAPURI/q-trust-crypto-detector/resolve/main/model.safetensors
```

## 3. Reconstruct the pinned split (VERIFIED in Mission 3)

```python
import json, sys
sys.path.insert(0, ".")
from qtrust_ai.discovery.data_split import split_corpus

corpus = json.load(open("code_corpus_v3.json"))["corpus"]
fit, cal, ev = split_corpus(corpus, seed=42)   # source-keyed SHA-256 buckets
# eval: 2238 raw records, 1779 unique (source,path), 459 duplicates,
#       1217 is_crypto — exact match to eval_dedup_v4.json
```

## 4. Re-run evaluation (needs ML deps)

```bash
pip install torch transformers onnx onnxruntime numpy   # versions: see §6
```

Paths are resolved by `scripts/_paths.py`; no script hardcodes a developer
machine path. Set these environment variables to point at your downloads:

- `QTRUST_DATASETS_DIR` — directory containing `code_corpus*.json` and
  `planner/data/real_cbom*`; defaults to the sibling `../q-trust-datasets`.
- `QTRUST_CODEBERT_CHECKPOINT` (or `QTRUST_CODEBERT_DIR`) — v1 CodeBERT
  checkpoint directory; defaults to the sibling `../q-trust-codebert`.
- The v4 checkpoint defaults to `qtrust_ai/artifacts/crypto_codebert_v4/`
  inside the repo (download from HF §2, or retrain §5); override with
  `--checkpoint` where accepted.

```bash
export QTRUST_DATASETS_DIR=/path/to/q-trust-datasets
export QTRUST_CODEBERT_CHECKPOINT=/path/to/q-trust-codebert

python scripts/evaluate_dedup_eval.py --gate 0.5     # expect F1 0.9205 keep_longest
python scripts/audit_eval_leakage.py                 # expect v1 .8763 / v3 .9224 / v4 0.0
python scripts/export_detector_onnx.py               # ONNX parity check vs torch
```

Canonical numbers + their provenance:
`reports/mission_3/02_canonical_ml_evaluation.md`.

## 5. Retrain (documented, not re-executed in Mission 3)

```bash
python scripts/train_discovery_v4.py --hf-epochs 3 --max-len 256
```

Config (`training_config.json` on HF): base
`huggingface/CodeBERTa-small-v1`, lr 2e-5, batch 16, seed 42,
14,933 fit examples, CPU. Original run: torch 2.14.1+cpu,
transformers 5.20.2 (`onnx/export_report.json`). Retraining is
**not** expected to reproduce weights bit-exactly (no deterministic
kernel guarantees recorded); evaluation numbers are the contract.

## 6. What is NOT reproducible from a fresh clone (honest list)

- Bit-exact checkpoint weights (HF copy is the reference).
- `SHA256SUMS.txt` verification of the root corpora — the published
  file predates the current layout (covers `Q-Trust_Dataset_Collection/…`).
  Use LFS oids in `artifact-manifest.json` instead.
- Near-duplicate leakage measurement (never computed).
- Corpus v4 → v3 lineage diff (v4_dedup file exists; mapping undocumented).

## 7. Runtime paths (which engine produced a result?)

| Surface | Engine | Model loaded? |
|---|---|---|
| Backend `POST /v1/scan/snippet` | regex pattern engine v1 | **No** (`model: null`) |
| Backend repo scan | Python worker (AST/rules) + detector map forwarded | worker-dependent |
| HF Space demo | transformers.js ONNX (v4 int8) in browser | Yes, client-side |
| Python `CryptoCodeDetector` | ensemble; hash fallback when torch absent | stub/fallback — labeled as such |
