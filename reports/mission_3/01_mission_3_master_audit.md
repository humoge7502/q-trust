# Mission 3 — 01 Master Audit (Phases 0–9 synthesis)

## The five mission questions, answered

1. **Does the backend actually use the AI model it claims?**
   **No — and now it says so.** The snippet path is a deterministic
   regex engine (`qtrust-pattern-ast-v1`). Phase 1 removed the HF
   CodeBERTa identity/F1 stamps, replaced them with a frozen,
   versioned pattern identity (`model: null`, `inference.ran: false`),
   closed the response schema, and fixed the UI label. The real model
   runs only in the HF Space browser path (ONNX/WASM).
2. **Are reported performance numbers valid/reproducible/unambiguous?**
   **One canonical number now is** (E-CANON-V4-DET-2026-10-26,
   F1 0.9205, gate 0.5, keep-longest dedup). All P/R/F1 recompute
   exactly from confusion counts (8/8). Legacy v1 0.9395 is labeled
   leak-inflated everywhere it matters; the three historical v4
   figures carry reasons. Near-duplicate leakage remains unmeasured
   (explicitly NOT VERIFIED).
3. **Can an independent developer reproduce the results?**
   **Split: yes exactly. Full eval: after documented unblocking.**
   Corpus-v3 download hash-verified; pinned split reconstructs to the
   record (2238/1779/459/1217). Blockers: checkpoint HF-only, three
   eval scripts hardcode a Windows path, ML deps needed. Procedure:
   `docs/ML_REPRODUCIBILITY.md`.
4. **Do deployed app/API/docs/demos match implementation?**
   **Docs/code: yes after Phase 6 corrections** (fossil banner,
   canonical pointers, qualifiers). **Deployed app: cannot check** —
   Vercel deployment is PAUSED by owner (503 + `DEPLOYMENT_PAUSED`
   header, control fetch healthy). Recorded BLOCKED, not passed.
5. **Can every remaining claim be made with verifiable evidence?**
   Claims table (`06_`) verdicts each: 1 FALSE→fixed, 1 STALE→bannered,
   2 qualifier-tightened, 1 owner-deferred (whitepaper
   "production-ready"), rest SUPPORTED with citations.

## Phase verdicts

| Phase | Deliverable | Verdict |
|---|---|---|
| 0 | `00_initial_state.md` | VERIFIED (exact commits/PR/baselines) |
| 1 | Truthful identity + tests (fa80e66) | VERIFIED (430p suite, new absence/forgery tests) |
| 2 | Canonical eval + registry (58d7b37) | VERIFIED (arithmetic 8/8; limits stated) |
| 3 | Provenance + repro guide (13150f6) | VERIFIED w/ FAILED fresh-clone-unaided (documented) |
| 4 | Space acceptance (7abffcf) | PARTIAL: deployment/source/wiring VERIFIED; live inference NOT VERIFIED |
| 5 | License/supply-chain (3429232) | VERIFIED findings; base-license gap + dup cleanup = owner actions |
| 6 | Claims audit (1e2c752) | VERIFIED corrections applied; 1 owner-deferred |
| 7 | API adversarial (22525fe) | VERIFIED (+AJV coercion fix, full suite green) |
| 8 | Deployment (f68c01d) | BLOCKED (Docker down; Vercel paused) — precise, owner-side |
| 9 | Performance (90d2cfc) | VERIFIED (medians, machine-bound, limits stated) |
| 10 | Multi-agent | Adapted: single fresh independent reviewer (prior-session hallucination lesson); no parallel writers (overlapping files) |
| 11 | PLI docs + regression | Learning notes committed; regression green (see 08) |
| 12 | Acceptance | This package + PR (owner merges) |

## Security posture delta (Mission 3)

- AJV `coerceTypes:false` closes silent scalar coercion at the API
  boundary (found by adversarial test, fixed, suite-proven).
- Closed snippet-detector schema removes a response-smuggling class.
- No other security surface changed; Missions 1–2 fixes untouched.

## Residual risks (honest list)

1. Live surfaces unverifiable until owner unpauses Vercel + runs the
   2-minute Space inference check.
2. Base-model license silence (owner/legal decision).
3. Stale datasets SHA256SUMS (regenerate or delete — owner).
4. Duplicate safetensors in legacy v1 repo (owner cleanup).
5. Near-duplicate leakage unmeasured; no CIs on canonical result.
6. Eval scripts' hardcoded Windows paths (trivial fix, owner-approved
   code change candidate for follow-up PR).
