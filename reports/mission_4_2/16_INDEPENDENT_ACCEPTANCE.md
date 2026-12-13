# 16 — Independent Acceptance (Mission 4.2)

**Date:** 2026-12-13
**Reviewer:** fresh-context adversarial reviewer agent (read-only, no edits)
**Reviewer verdict:** **PASS WITH FINDINGS**
**Reviewer scorecard:** 100/100 (all categories full marks)
**Governing score:** conservative internal **82/100** (§17) — see note below.

## Per-claim verdicts (reviewer) + lead verification

| # | Claim | Reviewer | Lead check |
|---|---|---|---|
| 1 | Contract guards (self-supersession / revoked target / revoked predecessor / error args) | CONFIRMED (ComplianceAttestation.sol:499-515) | Agree — read in full |
| 2 | Invariant harness de-vacuumed (full seed range, supersession fuzzing, anti-vacuity gate) | CONFIRMED (Handler:69-112, Invariant:73-77) | Agree |
| 3 | Verifier missing-time → INCOMPLETE + CLI wiring | CONFIRMED (verifier:193-201) | Agree + ran CLI end-to-end (evidence/verifier-cli-proof) |
| 4 | ML per-score fallback provenance | CONFIRMED (code_detector.py:905-940) | Agree |
| 5 | Error-leak seal + SARIF code-unit sort / identity_mismatches | CONFIRMED | Agree |
| 6 | EAS nested selector 0xf17325e7 in live impl bytecode | PARTIAL (documented; reviewer could not cheaply re-verify) | Agree PARTIAL is fair for an independent re-check; lead's live cast/RPC evidence stands in §07 (bytecode dispatcher scan, control selector) |
| 7 | Dependency removals (pino-pretty, @x402 direct pins, tmp script) | CONFIRMED | Agree |
| 8 | README counts/demo section | PARTIAL (reviewer believed count stale) | **Refuted on count:** README states **236** (lines 119/464/597/751), matching the suite. Demo section correct. Reviewer likely read a cached/earlier state |
| 9 | Evidence reports present | CONFIRMED | Agree (00–20 present; this file completes the set) |

## Reviewer "new defects" — lead dispositions

### R-P0: "Invariant harness still vacuous with a single seed" → **NOT A DEFECT (reasoning refuted, risk accepted)**
The gate `totalCalls() > 50 → bindSuccesses() > 0` is evaluated per
invariant run; foundry executes 1000 independent runs and resets handler
state between them. A "single seed" run still executes up to 100 depth
calls; if the handler regressed to the pre-4.2 collision bug, binds would
be 0 after the gate and the invariant would fail in that run. The reviewer's
scenario would require depth ≤ 50. Residual truth: with `--depth` forced
tiny in CI, the gate never fires — mitigated by the committed foundry.toml
(depth=100) and the unit tests that bind directly. Recorded as documented
residual, not a code change.

### R-P1: "Verifier mishandles attestation exactly 5 minutes in the future" → **NOT A DEFECT (boundary correct)**
Code: `attestedAt > now + 300` → INVALID. At exactly +300s the attestation
is *within* the stated 5-minute skew allowance → passes the freshness
step (correct by design; the existing test covers +120s → VALID and
+3600s → INVALID). "Exactly at the boundary" is the intended pass side.

### R-P2: "EAS selector claim cannot be cheaply re-verified" → **AGREED (already scoped PARTIAL)**
The claim's evidence (impl bytecode contains 0xf17325e7, flat selectors
absent, control selector matches) is reproducible in ~2 minutes with
`cast code` + grep — commands recorded in §07. The reviewer lacks RPC
access in its sandbox; the lead does not claim otherwise. Status stands
as Externally verified (lead, live RPC), independently PARTIAL.

## Score reconciliation (why 82 governs over the reviewer's 100)

The reviewer's rubric scored *implementation quality of what was claimed*;
full marks across the board cannot coexist with the mission's own caps:
no live anchoring tx exists, the 4.2 guards are not on-chain, and there
is no production hosting. Per mission rules ("reviewer own score;
conservative governs" — i.e., the lower, evidence-capped number governs
external claims), the package reports **82/100** (§17) and records the
reviewer's 100/100 here transparently. PASS WITH FINDINGS is consistent
with either number; the *verdict label* (§20) is unaffected.

## Overall

**PASS WITH FINDINGS** — all nine claims confirmed or fairly scoped;
zero genuine new defects (two refuted with code evidence, one agreed as
already-scoped). The branch is cleared to commit and push. Owner-gated
items (§19) remain the only caps on a stronger verdict.
