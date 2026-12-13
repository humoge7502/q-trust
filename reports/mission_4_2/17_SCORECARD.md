# 17 — Scorecard (Mission 4.2)

**Date:** 2026-12-13
**Weights:** Innovation 15 · Technical depth 15 · Independent
verification/integrity 20 · Security/trustworthiness 15 · Public Goods 10 ·
Deployment/reproducibility 10 · UX/demo 10 · Docs/maintainability 5 = 100.

**Method:** conservative internal score; the independent reviewer's own
score (recorded in §16) governs if lower. Nothing is rounded up.

## Internal assessment

| Category | Max | Score | Justification (evidence) |
|---|---|---|---|
| Innovation | 15 | 12 | Commit-bound multi-engine attestation + account-free verification still differentiated (§13); not lifted by 4.2 polish alone |
| Technical depth | 15 | 13 | Contract guards, non-vacuous invariants (100k calls), per-score ML provenance, locale-proof digests (§05–07) |
| Independent verification / integrity | 20 | 16 | Verifier gaps closed (S-2), EAS encoding externally verified, evidence checksummed; **capped** because no live anchoring tx exists yet |
| Security / trustworthiness | 15 | 13 | Error-leak sealed, self-supersession/revoked-bind closed, fail-closed confirmed; residuals documented (§15) |
| Public Goods impact | 10 | 8 | Wallet-free verification real in UI; hosted path still laptop-demo (Vercel paused) |
| Deployment / reproducibility | 10 | 8 | Zero-env demo proven cold + restart; prod compose owner-operated; image sizes large |
| UX / demo | 10 | 8 | 8 genuine captures, honest copy, mobile OK; no web manifest-verifier flow (CLI is the path) |
| Docs / maintainability | 5 | 4 | README truth fixed, canonical AGENTS.md, 21-file evidence package; dated top-level docs still stale-flagged |
| **Total** | **100** | **82** | (internal pre-reviewer) |

## Trajectory honesty

4.1 conservative: **82/100**. 4.2 internal: **82/100** — deliberately flat.
The fixes are real (a vacuous suite and two unreachable guards are serious),
but they mostly *remove hidden debt* rather than add judge-visible surface,
and the two capped categories (live anchoring, on-chain guards) cannot
rise until owner actions land. Claiming 90+ now would require pretending
the encoding-verified-but-never-sent anchoring is proven end-to-end.
It is not. This scorecard refuses to.

## What would move it

| Action | Category effect |
|---|---|
| First live EAS attestation + CLI verify VALID | Verification 16→18/19 |
| Timelock upgrade deploying 4.2 guards | Technical/Security +1–2 |
| Vercel unpause + real WC ID | Public Goods/Deployment +1–2 |
| Web manifest-verifier flow | UX +1 |

Even then, ~87–89 is the honest ceiling without production usage evidence.
