# 13 — Public Goods & Competition (Mission 4.2)

**Date:** 2026-12-13
**Track:** TRK-02 Public Goods — **FROZEN** (unchanged by this mission).
**Event:** DeFy'27, 9–10 Jan 2027, VIT Chennai. Official facts below were
verified from primary sources in the December audits and only restated
here; nothing new is claimed without a source.

## Officially verified (Devpost/DAO pages, fetched 2026-12-12)

- Team size **4–6 REQUIRED**; registration via Unstop.
- **5 judging criteria, no published weights.**
- Prizes ₹100,000+ (ElevenLabs/Adaption prize sponsors; no mandatory
  build-with requirement found).
- No official track list or exact Round-1 deadline was published on the
  pages fetched — the working brief's "15 Dec 2026" date and track name
  remain **NOT VERIFIED** officially. The team should confirm both on
  Unstop/Devpost before relying on them (owner action, §19).

## What Q-Trust is, for judges (one paragraph, no inflation)

Q-Trust scans a cryptographic estate, scores quantum exposure, plans
migration, and binds the resulting assessment to an immutable commit +
deterministic manifest, anchored publicly (EAS-ready encoding verified
against the live Base Sepolia predeploy) so **anyone can verify without
a wallet, account, or trusting Q-Trust's servers** — and supersession/
revocation are first-class lifecycle states, not edits.

## Competitive position (from the 4.1 primary-source refresh)

No surveyed tool combines all three of: (a) commit-hash-bound results,
(b) multi-engine assessment, (c) public account-free independent
verification. Closest neighbors and honest gaps:

| Neighbor | What it does | Q-Trust differentiator / gap |
|---|---|---|
| OpenSSF Scorecard | 20 documented checks incl. SBOM; public API | No documented immutable-commit SHA binding (unverified whether API pins) |
| BadgeApp | Self-attested questionnaire | No commit binding (by design) |
| GitHub attest-build-provenance | SLSA artifact+digest provenance | Proves build origin, not code assessment |
| SBOM export (SPDX) | Current-state inventory | No explicit commit binding |
| EAS / Sigstore | Attestation / signature infrastructure | Substrates, not assessments — Q-Trust builds the assessment layer on them |

Novelty register N-001…N-007 lives in the DeFy audit package
(`reports/defy27_winning_strategy_audit/`, preserved untouched).

## Judge demo (6 minutes, runbook-driven)

`docs/DEMO_RUNBOOK.md` + zero-config stack (§12). Story:
scan (real MD5/deprecated findings) → commit-pinned manifest →
verifier VALID → tamper → INVALID → lifecycle states. Seeded/demo data
is labeled as such in UI and runbook; nothing is presented as production.

## Honest limitations judges may probe (pre-answered)

1. **Live EAS anchoring hasn't happened yet** — encoding verified against
   the live predeploy bytecode; first real tx awaits the owner key.
2. **Backend snippet engine is regex**, truthfully labeled
   (`qtrust-pattern-ast-v1`, `model: null`); the HF CodeBERTa ONNX runs
   in-browser (Space) — never conflated.
3. **No CIs / near-duplicate leakage unmeasured** on the canonical eval
   (disclosed in Mission 3 evidence).
4. **CI badge vs reality:** suites pass locally; hosted CI status is
   whatever the last push produced — check the badge, don't trust prose.
5. **Public-goods durability:** MIT code + public repos; model/dataset
   licenses Apache-2.0/MIT; no paywall on verification paths.

## Verdict

Positioning is defensible and differentiated **without** overclaiming.
The remaining competition risks are execution risks (team registration,
deadline confirmation, live-demo rehearsal), all owner-side (§19) —
not product-integrity risks.
