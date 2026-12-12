# Mission 3 — 12 Reviewer Findings Register (Phase B)

Reviewer: independent `reviewer` subagent (fresh context, read-only),
briefed with claims 1–8 + new-defect hunt. Reviewed commit: branch
`fix/mission3-scientific-integrity` HEAD at review time (`2e52789`
lineage; reviewer additionally ran tsc/suites). Lead validation: every
load-bearing claim re-checked first-hand below (not taken on trust).

| ID | Sev | Finding | Evidence | Validity | Root cause | Fix | Verification | Status |
|---|---|---|---|---|---|---|---|---|
| R-1 | — | Backend snippet scan stamps no ML lineage; identity `model:null`, `engine_id=qtrust-pattern-ast-v1` | Reviewer: snippet-scan.ts:23-24 + grep. Lead: whole-repo grep `detector_lineage\|clean_eval_f1\|model_id` in backend/src+frontend+services = **zero hits** | Confirmed (claim holds) | — (was the P0; fixed Phase 1) | n/a | Lead grep this session | Resolved (pre-review) |
| R-2 | — | Response schema closed (`additionalProperties:false`) | Reviewer: schemas/index.ts:209-225. Lead: read lines 209-235 directly | Confirmed | — | n/a | Lead read | Resolved (pre-review) |
| R-3 | — | Frontend "CodeBERTa v4 lineage" label gone; new label at scan-panel.tsx:442 | Reviewer grep + line cite | Confirmed | — | n/a | Reviewer + Phase 1 tests | Resolved (pre-review) |
| R-4 | — | AJV coercion disabled in prod; `code:42` → 400 strict / 200 default | Reviewer: server.ts:67-69 + adversarial test. **Lead reproduced**: temp vitest LAX=200 STRICT=400 (probe deleted after) | Confirmed | Fastify default AJV `coerceTypes:'array'` | Phase 7 fix | Lead reproduction + 6 adversarial tests | Resolved (pre-review) |
| R-5 | — | Canonical registry arithmetic matches artifacts | Reviewer recompute P0.926441/R0.914622/F1 0.920494. Lead recompute: **0.9264/0.9146/0.9205 exact** | Confirmed | — | n/a | Both recomputes | Resolved (pre-review) |
| R-6 | — | Metric gate PASS; suites 430 backend | Reviewer ran gate + vitest (33 files/430). Lead re-ran full regression Phase E (see 10_) | Confirmed | — | n/a | Lead Phase E runs | Resolved |
| R-7 | LOW→none | "TypeScript compilation passes" reported as a finding (informational) | tsc exit 0 both sides (reviewer + lead Phase 1) | Confirmed, non-defect | — | None needed | tsc runs | Closed |

**New defects found by reviewer: none.** No P0/P1 raised. Reviewer
verdict: **PASS** (all 8 claims VERIFIED, no new findings above LOW).

## Lead-initiated checks beyond reviewer brief (Phase C/D)

| ID | Sev | Finding | Validity | Disposition |
|---|---|---|---|---|
| L-1 | P3 | Python `CryptoCodeDetector` docstring says "stub"/"hash-based pseudo-model" (code_detector.py:11,416) — honest labeling confirmed; backend never invokes it (grep: no hits in backend/src) | Confirmed honest | No action; recorded C1 |
| L-2 | P2 | Reviewer brief predated final commits (073c7b8 learning notes, 2e52789 docs) — its tsc/suite runs may not cover docs-only tail; diff inspection (Phase G) covers the gap: tail commits touch only docs/learning + reports | Confirmed by `git log`/`git diff --stat` | Closed by Phase G audit |
| L-3 | — | Test-count drift 430→432 during mission traced to leftover probe files; deleted; recount 430 clean (Phase 7) | Confirmed + cleaned | Resolved |

## Open (owner-gated, not code findings)

O-1 Vercel paused · O-2 Space live check · O-3 SHA256SUMS regen ·
O-4 v1 duplicate canonical · O-5 base-license sentence ·
O-6 whitepaper wording · O-7 merges. See `11_owner_actions.md`.
None is a P0/P1 code defect; all are authority-gated by mission rules.
