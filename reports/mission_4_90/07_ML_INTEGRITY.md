# Q-Trust — ML Integrity (Mission 4, R-3 / Phase 4)

## The defect (found in the DeFy'27 audit as F-ML-1, fixed here at the root)

`CryptoCodeDetector._score_texts` fell back to a deterministic hash score
(SHA-256 of the text × 0.6 + keyword bonuses — no model at all) when no
checkpoint was loaded, and the ensemble could then:

1. **Decisive-flag** code as crypto on the hash score alone (past
   `ml_decisive_threshold`), and
2. stamp findings with `method="ml"` — claiming model inference that
   never happened.

## The fix (`qtrust_ai/discovery/code_detector.py`)

- `ml_origin()` reports `"transformer"` only when both checkpoint and
  tokenizer are loaded, else `"hash-fallback"`.
- `DetectionResult.ml_origin` carries the provenance to every consumer.
- The decisive branch is gated: `method="ml"` and decisive flagging
  require `ml_origin() == "transformer"`.
- Hash-fallback findings are stamped `method="ml-fallback-hash"` —
  visible, countable, never confusable with model output.
- `predict()` explanations now include `ml_origin=…`.

## Tests (`qtrust_ai/tests/test_ml_fallback_provenance.py`, 7 tests; suite 67p/1s)

- No-checkpoint origin is `hash-fallback`; result carries it.
- Fallback output is **never** stamped `method="ml"` (positive control:
  with a stubbed transformer origin, `method="ml"` still reachable).
- Hash score alone can never decisive-flag a finding.
- Pattern detection still works with no checkpoint (crypto code found,
  clean code passed) — the fix removes the lie, not the detection.
- Determinism preserved (same input → same output across calls).

Note on `test_ensemble_gate.py`: its fixture stubbed `_ml_layer` but not
the origin, so it was encoding the defect (tests passed *because* the
fallback was allowed to act like a model). The fixture now stubs
`ml_origin()` explicitly (`real_ml=True` for gate-logic tests) and a new
test asserts the hash fallback cannot decisive-flag. No assertion was
deleted; the suite went from 63p/3f/1s (post-fix, pre-fixture-repair) to
**67 passed, 1 skipped**.

## What did NOT change

- Canonical evaluation `E-CANON-V4-DET-2026-10-26` is preserved exactly:
  F1 0.9205 / P 0.9264 / R 0.9146 / threshold 0.50 / keep-longest dedup /
  n=1779. No retraining, no re-evaluation, no metric drift.
- The backend snippet scanner remains the regex engine
  `qtrust-pattern-ast-v1` with `model: null` (Mission 3, Path A) — this
  mission does not reintroduce lineage claims there.
- `scripts/verify_metric_consistency.py` gate: **PASS** this session.
- `models.sha256`: **7/7 OK** from repo root.
