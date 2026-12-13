# DeFy'27 Audit — 06 Scientific & ML Integrity

Source: Agent 4 independent revalidation + lead first-hand checks.
Canonical record re-derived from artifacts, not trusted from docs.

## Canonical evaluation — VALID, with stated limits

Recomputed from `eval_dedup_v4.json` (keep_longest, gate 0.5, n=1779;
TP932/FP74/FN87/TN686): P 932/1006=**0.92644**, R 932/1019=**0.91462**,
F1 1864/2025=**0.92049**, accuracy **0.90950** — exact match to registry.
Leakage: v1 1559/1779=0.8763, v3 1641/1779=0.9224, v4 0.0 (exact-path).
Figure genealogy: 0.8966 = pinned-raw @gate0.85; 0.9077 = native-raw
@0.85; 0.9235 = native-raw @0.50 (gate-selection split — quoting it as
a headline would flatter); 0.9205 = canonical pinned-dedup@0.5.
Designating the *pinned* (conservative, cross-version) number over the
higher native-dedup 0.9298 was the correct, unflattering choice.

Limits (all admitted in registry): no confidence intervals anywhere;
near-duplicate leakage unmeasured (0.0 = exact-path only); 22 keys
with conflicting labels resolved positionally; per-language rows thin
(C recall 0.963 n=1098 vs JS 0.571, cpp 0.333 n=29, Swift n=2 —
several rows statistically meaningless).

## Inference-path integrity (the four engines)

| Engine | Real inference? | Failure behavior | Origin labeled? | Verdict |
|---|---|---|---|---|
| Backend snippet regex | N/A (rules) | no match → no finding | frozen pattern identity | CLEAN |
| Repo-scan worker (AST/rules) | N/A | 503 error JSON, nothing fabricated | per-finding detector + capabilities | CLEAN |
| HF Space ONNX | **Yes** (q8/wasm) | load/inference failure → error state, button disabled | model link + license line | CLEAN (inference itself NOT LIVE-VERIFIED) |
| Python `CryptoCodeDetector` | checkpoint **or hash fallback** | **hash score substitutes silently** (`_score_texts:685`) | **NO** — fallback findings stamped `method="ml"` + numeric confidence (`:909`); ML-decisive branch can flag crypto from hash alone (`:881-888`) | **DEFECT F-ML-1** |

Lead verification: read `:660-695,875-915` directly — defect confirmed
as Agent 4 described, with one mitigating scope fact it also noted:
the Fastify backend never calls this class (grep: offline
train/eval scripts only). Severity today: P1 (library integrity;
would become P0 the moment any live path wires it). **Must fix/hide
before the hackathon demo touches it**: add `method="ml-fallback-hash"`
(or refuse ML findings without a checkpoint) + result-level origin
field. ~1h fix (roadmap R-3).

Also: calibration fails open to raw score (documented, acceptable);
"algorithm" from Python ML path is a corpus-frequency guess, not a
second classifier (`:820-831`) — must never be presented as classified.

## Licensing (revalidated)

- Base `CodeBERTa-small-v1`: HF API + card README carry **no license**
  statement (Agent 4 fetch + Mission 3 fetch agree). Fine-tune card
  asserts MIT (`deploy/hf-cards/q-trust-codebert.md:2`) — unverified
  chain. 
- **New inconsistency (lead-verified):** HF Space footer says
  "Apache-2.0" (`index.html:158`) while model card says MIT.
- Corpus card hedges correctly (packaging license; per-file upstream
  terms retained) but lacks a per-source license table.

## Usefulness, honestly

The model answers "does this file use crypto?" — a triage ranking for
PQC inventory. At the canonical point FN≈8.5% of crypto files (the
harmful miss class for this product) and FPR≈9.7%. Screening value
real but modest (precision 0.926 vs 0.573 flag-everything at this
base rate); the differentiated claim (catching obfuscated crypto)
has **no adversarial-slice metric** in any artifact. Position ML as a
labeled recall net under deterministic engines — which, to its
credit, is how the current UI presents it.
