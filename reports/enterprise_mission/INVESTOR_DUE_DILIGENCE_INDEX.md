# Investor Due Diligence Index

- **Branch:** `claude/qtrust-enterprise-operating-system`
- **Date:** 2026-12-24
- **Base:** `main` at `36cd6c5` — unmodified by this mission

## 0. How to use this document

This is a **map, not a pitch**. Every material claim has a row pointing at the
artifact that supports it and the command that re-derives it. A claim with no
artifact is labelled as such rather than dressed up.

Three rules govern what follows:

1. **No fabricated traction.** No logo wall, no invented ARR, no reference
   deployment. The pricing page's own line — "No organisation pays for Q-Trust
   yet" — is the accurate statement of commercial status.
2. **Simulation-grounded ≠ observed.** Results against synthetic estates are
   labelled `SIMULATION-GROUNDED`; results against real estate data are
   `OBSERVED`. The τ 0.975 figure is synthetic-only and must always be labelled.
3. **Every number is re-runnable.** Commands assume repository root as CWD.

## 1. Technology assets

| Asset | What it is | Artifact | Verify |
|---|---|---|---|
| Attestation protocol | Validity-gated certification: bounded manifest → deterministic evidence → on-chain anchor → independent verification → revocation | `contracts/src/`, `backend/src/services/assessment-verifier.ts` | `cd contracts && forge test` |
| Smart contracts | 11 Solidity contracts, solc 0.8.24, UUPS, `via_ir = true` | `contracts/src/`, `contracts/foundry.toml` | `cd contracts && forge build` |
| CBOM scanner | CycloneDX 1.7 CBOM across TLS, SSH, source, manifests, binaries | `inspector/qtrust_inspector/` | `crypto-inspector directory . --cyclonedx out.json` |
| Compliance scoring | 13 frameworks (nist, cnsa, fips, nis2, fisma, fedramp, cmmc, pci, bsi, ncsc, asd, dora, hipaa) | `inspector/qtrust_inspector/cli.py`, `compliance.py` | `crypto-inspector compliance-check out.json -f nist,cnsa,fips` |
| Migration planner | Outcome-optimised sequencing (the E-09/E-12 claim) | `planner/qtrust_planner/` | `cd planner && pytest` |
| SDK | `qtrust-sdk` 2.3.1 | `sdk/` | `cd sdk && pytest` |
| Backend | Fastify 5, 121 route declarations, 45 service modules | `backend/src/` | `cd backend && npm run typecheck && npm test` |
| Frontend | Next.js 16.5.1 / React 19 — scanner, dashboard, public `/v` verification | `frontend/src/` | `cd frontend && npm run build` |
| CI Action | `cbom-action` — scan → CBOM → SARIF → optional gate, dogfooded in CI | `action.yml`, `.github/workflows/pqc-scan.yml` | `cat action.yml` |

**Supported claim:** a working end-to-end implementation across four runtimes
(Solidity, TypeScript ×2, Python ×4 packages) — not a design document.

## 2. The two moats, and exactly how each is evidenced

### Moat 1 — Self-serve outcome-optimised migration sequencing

| Claim | Label | Artifact | Verify |
|---|---|---|---|
| QRD ratio **1.0000** (outcome model) vs **1.0473** (priority formula) | `OBSERVED` — 42 real estates | `EXPERIMENTS.md` §E-09; `reports/enterprise_mission/TESTING_AND_BENCHMARK_REPORT.md` | `python scripts/eval_real_cbom_loo.py` |
| Wilcoxon signed-rank **p = 1.7e-08** | `OBSERVED` | Same | `python scripts/eval_real_cbom_loo.py`; protocol pinned by `planner/tests/test_benchmark_protocol.py` |
| Tie-aware scheduler reduces expert labels **24–42%** | `OBSERVED` on pilot estates | `EXPERIMENTS.md` §E-12 | `cd planner && pytest` |
| Readiness-quality τ **0.975** | `SIMULATION-GROUNDED` — **synthetic only** | `EXPERIMENTS.md` | Never quote without the label |

**Competitive position:** IBM QSMO is the only commercial analogue and is
consulting-locked — no self-serve sequencing product exists. Sourced in
`research/COMPETITIVE_LANDSCAPE_2026-10.md`.

### Moat 2 — On-chain, tamper-evident, revocable attestation

| Claim | Artifact | Verify |
|---|---|---|
| Bundles signed Ed25519 + ML-DSA-65, anchored on Base L2 | `backend/src/services/vc.ts`, `contracts/src/` | `cd backend && npm run certify:verify` |
| Revocation is Merkle-proof based and validity-gated | `contracts/src/`, `backend/src/services/assessment-verifier.ts` | `cd contracts && forge test` |
| Verification is public and needs no wallet | `frontend/src/app/v/` | `cd frontend && npm run build` |
| Verifier fails closed across 8 verdicts | `assessment-verifier.ts`, `backend/tests/` | `cd backend && npm test -- assessment` |
| Zero commercial competitors | `research/COMPETITIVE_LANDSCAPE_2026-10.md` | Read the sourcing |

**Diligence note:** "zero commercial competitors" is a *point-in-time observation
with a dated source*, not a durable claim. Re-verify before relying on it.

## 3. Engineering quality — measured, not asserted

| Dimension | Measurement | Command |
|---|---|---|
| Backend tests | **65 files, 685 passed, 2 skipped, 87.73s** (run 2026-12-24) | `cd backend && npm test` |
| Python lint contract | `ruff`, `select = ["E4","E7","E9","F"]` | `ruff check .` |
| Mutation testing | Configured | `cd backend && npm run test:mutation` |
| Contract invariants | Foundry invariant fuzzing + Halmos formal checks | `.github/workflows/invariant-fuzz.yml`, `halmos.yml` |
| Secret scanning | gitleaks, repo-specific config | `.gitleaks.toml`, `.github/workflows/security.yml` |
| Supply chain | OpenSSF Scorecard | `.github/workflows/scorecard.yml` |
| Container publication | Multi-arch publish | `.github/workflows/publish-docker.yml` |
| Package publication | PyPI publish | `.github/workflows/publish-pypi.yml` |

**16 CI workflows** under `.github/workflows/`. Enumerate with `ls`.

**Honest limitation:** none of these measure business performance. They measure
whether the artifacts are what the documents say they are.

## 4. IP and licence posture

| Item | Status | Evidence |
|---|---|---|
| Q-Trust source licence | **MIT** — Copyright (c) 2024 Q-Trust Contributors | `LICENSE` |
| `backend` dependencies | 31 declared, MIT, zero copyleft-flagged | `backend/package.json` |
| `frontend` dependencies | 34 declared, MIT, zero copyleft-flagged | `frontend/package.json` |
| `qtrust-inspector` | v2.2.1, MIT | `inspector/pyproject.toml` |
| `qtrust-sdk` | v2.3.1, MIT | `sdk/pyproject.toml` |
| PQ primitives (JS) | `@noble/post-quantum` — ML-DSA-44/65/87 | `kms-provider.ts`, `pqc-lab.ts` |
| PQ primitives (Python) | Optional `liboqs`/`pqcrypto`, capability-detected | `inspector/qtrust_inspector/pqc.py` |
| Submodules | `forge-std`, `openzeppelin-contracts` | `.gitmodules` |

**Full review:** [`IP_AND_LICENSE_REVIEW.md`](IP_AND_LICENSE_REVIEW.md).

**Diligence flag — read this:** MIT licensing means **the code is not the
defensible asset**. The defensible assets are the non-portable on-chain
attestation history and the measured scheduling method. An investor should
underwrite the business model, not the licence. Stated plainly rather than buried.

Also: `@noble/post-quantum` is a correct, audited implementation but holds **no
CMVP certificate**. Describing ML-DSA support as "FIPS 204 validated" would be a
factual error.

## 5. Business model — status of each claim

Source: [`BUSINESS_MODEL.md`](../../BUSINESS_MODEL.md) (research-locked
2026-10-24, shipped on `/pricing`).

| Tier | Price | Status |
|---|---|---|
| Open | Free, MIT | `COMPLETE` — permanently complete, not a trial |
| Validity Report | $15k–40k / engagement | `REQUIRES EXTERNAL VALIDATION` — published hypothesis, zero sales |
| Certification (flagship) | $60k–250k / yr by estate | `REQUIRES EXTERNAL VALIDATION` — published hypothesis, zero renewals |
| OEM licence | from $250k / yr + royalty | `REQUIRES EXTERNAL VALIDATION` — no conversations held |

| Market claim | Value | Provenance |
|---|---|---|
| PQC market 2025→2030 | $0.42B → $2.84B, 46.2% CAGR | **Third-party forecast** (MarketsandMarkets) — never present as our model |
| Alt. forecast | ~$0.88B → $4.60B (~39%) | Mordor — third-party |
| Alt. forecast | ~$1B (2026) → $13B (2035) | Juniper — third-party |

**Regulatory forcing function** — the actual demand driver: OMB M-26-15 (June
2026) requires cryptographic inventories and phased plans *with evidence*; NIST
IR 8547 (draft) deprecates quantum-vulnerable crypto by 2030, disallows by 2035;
CNSA 2.0 binds NSS acquisitions from 2027-01-01.

**Why the forecasts disagree by >4× and why it does not matter:** the definition
of "PQC market" is unsettled; the *compliance obligation* is not — it is a dated
regulatory requirement. Q-Trust is sold against the obligation, not the forecast.

**Full analysis:** [`COMMERCIAL_READINESS_REPORT.md`](COMMERCIAL_READINESS_REPORT.md).

## 6. Traction — the honest ledger

| Question | Answer |
|---|---|
| Paying customers | **Zero** |
| Signed LOIs | **Zero** |
| Design partners | **Zero** |
| Production deployments | **Zero** |
| Pilot script runs end to end | **Yes** — `pilot/run_pilot.py`, verified runnable |
| Public anchors on Base mainnet | **None** — testnet/local only |
| Published packages | `qtrust-inspector` 2.2.1, `qtrust-sdk` 2.3.1 (PyPI, via CI) |
| Independent security audit | **None** — see [`REMAINING_HUMAN_ACTIONS.md`](REMAINING_HUMAN_ACTIONS.md) H-03 |
| SOC 2 / ISO 27001 | **None** — not started |

**This section is the differentiator.** A deck stating zero traction and then
demonstrating 685 passing tests, a working pilot and a re-runnable research claim
is more credible in diligence than one implying traction it cannot evidence. The
honest-metrics posture is brand, not hygiene — `PRODUCT.md` says so explicitly.

## 7. What is NOT verifiable from the repository

Each is a real diligence gap, listed so no investor discovers it unaided:

| Gap | Why it cannot be closed here | Owner action |
|---|---|---|
| Product-market fit | Requires paying customers | H-07 |
| Willingness to pay at published bands | Requires a signed engagement | H-07 |
| Independent security audit | Requires a paid third-party firm | H-03 |
| Patentability / freedom to operate | Requires counsel | H-01 |
| Corporate entity, cap table, IP assignment | Requires founder and counsel | H-02 |
| Mainnet deployment | Requires explicit approval + audit | H-05 |
| Team and hiring plan | Not derivable from code | H-08 |
| Customer references | Do not exist yet | H-07 |

## 8. Diligence question bank — with pointers

**"Show me it works."** `pilot/run_pilot.py` runs scan → CBOM → on-chain register
→ threat analysis → planner → attestation → verify. It refuses to start without
`QTRUST_DEPLOYER_PRIVATE_KEY` — a deliberate safety property, because it can be
pointed at a public RPC.

**"Is the research real or marketing?"** `scripts/eval_real_cbom_loo.py`
re-derives E-09 over real estates. `planner/tests/test_benchmark_protocol.py`
pins the protocol so the number cannot drift silently. Ask specifically which
figures are `SIMULATION-GROUNDED` — τ 0.975 is synthetic-only.

**"What happens when the verifier is attacked?"** `assessment-verifier.ts` fails
closed across 8 verdicts. Tests: `cd backend && npm test -- assessment`.

**"What's the security posture?"** [`SECURITY_ASSESSMENT.md`](SECURITY_ASSESSMENT.md),
[`THREAT_MODEL.md`](THREAT_MODEL.md). Both written against the code, not from a
template. Neither substitutes for an external audit.

**"What's the technical debt?"** [`TECHNICAL_DEBT.md`](TECHNICAL_DEBT.md) —
including the process-local JWT revocation fallback that emits
`QTRUST_PROCESS_LOCAL_FALLBACK` when `QTRUST_REDIS_URL` is unset. That is a real
single-instance limitation, not a footnote.

**"How does it run in production?"** [`DEPLOYMENT_GUIDE.md`](DEPLOYMENT_GUIDE.md),
[`OPERATIONS_RUNBOOK.md`](OPERATIONS_RUNBOOK.md). The runbook names the six
Prometheus alerts that actually exist in `ops/prometheus/alert_rules.yml`; it does
not describe an aspirational monitoring stack.

**"What is blocked on me?"** [`REMAINING_HUMAN_ACTIONS.md`](REMAINING_HUMAN_ACTIONS.md)
— every item with the exact approval required.

## 9. Document set

All nineteen deliverables live in `reports/enterprise_mission/`; §9 of
[`FINAL_ACCEPTANCE_REPORT.md`](FINAL_ACCEPTANCE_REPORT.md) carries the status of
each. Read [`EXECUTIVE_SUMMARY.md`](EXECUTIVE_SUMMARY.md) first for orientation.

## 10. One-paragraph summary for a partner meeting

Q-Trust is an MIT-licensed protocol and toolchain that discovers an organisation's
cryptographic estate as a CycloneDX CBOM, scores it against thirteen regulatory
frameworks, sequences the migration with a published and re-runnable outcome
optimiser (E-09: QRD 1.0000 vs 1.0473, Wilcoxon p=1.7e-08 over 42 real estates),
and anchors tamper-evident, revocable evidence of progress on Base L2. It is
implemented across eleven Solidity contracts, a Fastify backend with 685 passing
tests, a Next.js frontend, and four Python packages on PyPI. It has **no paying
customers, no independent audit, and no mainnet deployment** — every one of those
is a listed owner action, not a claim. The commercial thesis rests on a dated
regulatory obligation (OMB M-26-15, NIST IR 8547, CNSA 2.0), not on a market-size
forecast. The two defensible assets are the non-portable on-chain attestation
history and the measured labelling scheduler; the code itself is MIT and
deliberately is not the moat.
