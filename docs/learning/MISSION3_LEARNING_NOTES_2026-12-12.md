# Mission 3 Learning Notes (2026-12-12)

Companion to `PROJECT_ENGINEERING_HANDOVER_2026-12-12_MISSION2.md`.
Theme: **scientific integrity** — making claims, code, artifacts and
tests agree. PLI mode: QUICK LEARNING (deliver first, teach compactly);
exercise at the end.

## 1. The core lesson: a label is a claim

The backend snippet scanner was always a regex engine. The defect was
not the engine — regex matching is fine for snippet scanning — it was
**metadata**: responses stamped a Hugging Face model id and another
model's F1 onto regex output, a test *pinned* the false lineage, and
the UI repeated it. Three layers (service, schema, UI) all lied
consistently, which is why it survived: consistency feels like truth.

Fix pattern (generalizable): give the result a **versioned identity**
(`schema_version: 1`, `engine_type`, `inference.ran`, `model: null`),
freeze it (`Object.freeze`), close the response schema
(`additionalProperties: false`) so serialization can't smuggle fields,
and write tests that assert **absence** of the false fields — not just
presence of the true ones. Absence tests are what stop regressions.

Adversarial testing paid off immediately: probing `code: 42` revealed
Fastify's default AJV scalar coercion silently scanning mistyped JSON.
Root cause class: *framework default at a trust boundary*. Fix:
`ajv.customOptions.coerceTypes: false` (note: Fastify v5 nesting —
top-level `ajv.coerceTypes` is silently ignored, a trap worth
remembering) + full-suite proof nothing depended on coercion.

## 2. Evaluation integrity (the ML half)

Three F1 numbers (0.8966 / 0.9077 / 0.9205) looked contradictory until
the pipeline was reconstructed from code:

- **Split**: source-keyed SHA-256 buckets (seed 42) — stable under
  corpus growth, repo-disjoint by construction.
- **Leakage audit**: v1/v3 checkpoints trained on the very files they
  were "held out" on (87.6% / 92.2% exact-path overlap) → their scores
  are memorization. v4: 0.0 overlap.
- **Duplicates**: the eval split itself had 459 duplicate records
  (some with conflicting labels!) — dedup policy changes the number
  (0.9144 raw → 0.9205 keep-longest). We recomputed every P/R/F1 from
  confusion counts: 8/8 match. The math was always fine; the
  *labeling* was the bug.
- **Gate discipline**: select threshold on the native split, report on
  the pinned split. Selecting on the reported split is the classic
  quiet cheat; the script docstring forbids it explicitly.

Canonical-result pattern: one designated evaluation ID
(`E-CANON-V4-DET-2026-10-26`), machine-readable registry, everything
else labeled historical with a reason. This is what "one number"
means operationally.

## 3. Reproducibility is a chain, and it breaks at the weakest link

Fresh-clone test found the chain broken at four points: checkpoint
gitignored/HF-only, corpora not in repo, ML deps unpinned locally,
and eval scripts hardcoding `C:\Users\Devesh tiwari\...`. Yet the
*split* reproduced exactly from the public corpus (2238/1779/459) —
because the split function is pure and the corpus hash verified
against HF's LFS oid. Lesson: reproducibility lives in **pure
functions + content-addressed artifacts**, not in directory layouts.
HF LFS oids (SHA-256 of content) are a better integrity anchor than
the repo's own stale `SHA256SUMS.txt`, which predated the current
layout and silently covered nothing current.

## 4. Live verification levels (don't promote badges)

HF Space: deployment RUNNING ✓, source==deployed ✓, wiring ✓,
**live inference NOT VERIFIED** (browser pane origin-bound; sandbox
proxy 404s the subdomain while the API says RUNNING). Keeping the
four levels separate is the whole game — "RUNNING" is a deployment
fact, not an inference fact. Same pattern as Mission 2's Vercel
`DEPLOYMENT_PAUSED` header: read the actual header, don't guess
from status codes... 503 alone would have lied by omission.

## 5. Decisions worth reusing

- **Truthful separation over fake upgrade**: making the regex engine
  *actually* load ONNX in the backend was rejected — unverifiable
  perf/integrity locally, and unnecessary: the browser path already
  runs the real model. Label honestly, keep paths distinct.
- **Fossil banners for dead reports** instead of deleting history:
  dated, explicit about what was superseded and why.
- **Owner-deferred prose**: investor-facing "production-ready"
  wording flagged, not silently rewritten — claims edits with legal
  surface belong to the owner.

## Hands-on exercise (10 min)

1. `grep -rn "detector_lineage" backend/` — confirm zero hits outside
   the adversarial test's negative assertions.
2. Open `reports/mission_3/metric-registry.json`; pick the raw-policy
   row; recompute F1 from its TP/FP/FN by hand.
3. Predict: what HTTP status does `POST /v1/scan/snippet` with
   `{"code": true}` now return, and which layer rejects it? (Check
   `server.ts` AJV config + the new test.)
