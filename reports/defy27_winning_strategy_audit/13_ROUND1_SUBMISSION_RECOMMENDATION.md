# DeFy'27 Audit — 13 Round-1 Submission Recommendation

Official Round-1 needs (Devpost-verified): idea description, problem
statement, proposed solution + approach. Deadline: December 2026
(exact date NOT VERIFIED on official pages fetched — OD-2; plan to
the brief's 15 Dec 23:59 IST until confirmed otherwise).

## Recommendation: SUBMIT — with this exact framing

**Problem (verified pain):** Security posture claims about code are
everywhere and checkable almost nowhere. Scorecard's own docs warn
its heuristics misfire; badges are self-attested; scanner output is
trapped in vendor dashboards. A maintainer, auditor, or grant
committee asked "is this repo's assessment real?" can only answer
"trust the screenshot."

**Solution:** Q-Trust Security Passport — a commit-bound,
multi-engine security assessment for a repository, anchored
on-chain and verifiable by anyone without trusting Q-Trust: exact
commit SHA + scanner/engine/config identity + evidence root bound in
one signed manifest; revocation and supersession first-class;
freshness computed, never asserted. Built on existing engines
(Q-Trust inspector, Semgrep/Trivy SARIF) and EAS anchoring over our
own audited registries; free public verification, no token.

**Approach (feasibility proof, honest):** core loop already runs
end-to-end (scan→evidence→attest→verify, real Base Sepolia txs,
evidence in repo). The 24-hour build adds: the bound manifest
record, EAS public mirror, revocation/supersession UI, and a
wallet-free demo path — enumerated, estimated, rehearsed.

**Public Goods fit:** verification infrastructure is non-rival and
free: open schemas, open verifier, public passports for OSS repos,
published leakage-audited ML evaluation artifacts. The asset being
built is trust in public claims about public code.

## Claims discipline for the submission (binding)

USE: commit-bound, publicly verifiable, multi-engine, free to
verify, leakage-audited evaluation (F1 0.9205 canonical with limits).
NEVER: "AI-powered security" as headline, any SAFE/100% language,
0.9235 as headline, "production-ready", user/adoption numbers,
"novel protocol". ML is one labeled evidence engine among several —
say so.

## Five-question mapping (brief §13 Stage A)

Problem 1–2 sentences as above → who hurts (maintainers/grant
committees/auditors) → why now (PQC migration pressure + attestation
infra maturity) → why us (working end-to-end system + honesty-first
engineering record) → what judges see in 24h (live bound attestation
verified on a third-party explorer).
