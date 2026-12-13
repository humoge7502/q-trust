# Mission 4.1 — Public Goods & Competitive Research (Phase 10)

Primary-source refresh, accessed 2026-12-13 (research agent; charitable
reading applied — unverified items flagged, none invented).

## Landscape (verified facts)

| Tool | Commit-bound? | Public verification w/o vendor account? | Basis |
| --- | --- | --- | --- |
| OpenSSF Scorecard (20 checks, Apache-2.0, 1.3M repos) | No documented SHA pinning (UNVERIFIED from docs) | Yes (public API/viewer) | checks.md, README |
| OpenSSF BadgeApp | No — self-certified criteria | Badge public, claims unaudited | best-practices.dev |
| SonarQube/Cloud | Internal only | No attestation story in official docs | docs.sonarsource.com |
| GitHub artifact attestations | Artifact+digest (SLSA provenance), not code assessment | Via attestation API; assessment scope none | attest-build-provenance repo |
| GitHub SBOM/dependency graph | "Current state" scope, no explicit commit binding | Yes (export) | docs.github.com |
| GitHub secret scanning | History-wide scanning, alerts only | No public attestation output | docs.github.com |
| EAS | Infrastructure (binds whatever schema you define) | Yes — on-chain, any RPC | eas repo (v1.4.1-beta.1; SDKs updated Oct 2026) |
| Sigstore policy-controller | Validates existing signatures; produces no assessments | Admission-time only | sigstore/policy-controller |
| Socket.dev / Snyk Evo | **UNVERIFIED** (403/404 to fetcher) | — | flagged, not guessed |
| Endor Labs | "Agentic AppSec"; no public commit-bound attestation claim found | Commercial | endorlabs.com |

## Positioning (defensible claim, evidence-bounded)

No surveyed tool combines **(a)** immutable commit-HASH binding,
**(b)** multi-engine assessment with preserved per-engine provenance,
**(c)** public, account-free, independently recomputable verification.
Scorecard is public but not SHA-pinned in its docs; GitHub attestations
cover build artifacts, not code trust; BadgeApp is self-attested; Sonar
is account-gated; EAS is the rail, not the assessment. Q-Trust's moat is
the composition + lifecycle (revocation/supersession states), and it is
replicable — the honest claim is "first surveyed combination", never
"impossible to copy".

## Public-goods fit (TRK-02)

Open verifier (any RPC + two JSON files), hash-only on-chain commitments,
pinned local rulepacks (no registry dependency), zero-secret demo,
documented failure semantics. Blockchain anchoring's material advantage
over a signed file/database here: public, timestamped, censorship-resistant
commitment that third parties can check without trusting the issuer's
server ever again — the standalone verifier (§06) is the proof.
