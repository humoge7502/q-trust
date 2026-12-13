# DeFy'27 Audit — 04 Competitive Landscape

Source: Agent 5 research (primary pages fetched 2026-12-12) + lead
note. Comparison target: proposed Q-Trust = commit-bound, publicly
verifiable, multi-engine security assessment/passport anchored
on-chain, free to verify.

| Product | Purpose | Verified capability | Strength | Weakness | Overlap | Defensible Q-Trust gap |
|---|---|---|---|---|---|---|
| OpenSSF Scorecard | Repo posture heuristics | 19 checks 0–10, public API/viewer, 1.3M repos, CDLA-Permissive | Free de-facto baseline | Heuristics w/ FP/FN disclaimer; results need trust in Scorecard; no commit binding/anchor | HIGH (idea) | Verifiability, not score |
| OpenSSF BadgeApp | Self-certification | Voluntary, pre-filled by automation, searchable | Trusted brand, free | Self-reported; badge itself unattested | MED | Commit-bound + engine-origin labels |
| CodeQL | Query SAST | QL dataflow, powers GH scanning | Deepest analysis | Not a passport; no public verify | LOW (competitor) / HIGH (engine) | Use as evidence engine |
| Semgrep | Pattern SAST/secrets | 18 GA langs, 630+ secret types, supply-chain | Fast, polyglot | No attestation feature; Pro gated | LOW/HIGH (engine) | Evidence engine |
| SonarQube | Quality gates | "Time-stamped, tied to commit" per vendor | Closest commit-evidence framing | Internal dashboards only, not verifiable | MED | Public verification of the same binding |
| Snyk | AI security platform | Evo scoring, MCP, attack sim | Enterprise momentum | No attestation on site | LOW | — |
| GitHub code scanning | Repo vuln detection | CodeQL + SARIF in-repo alerts | Default position, SARIF standard | Private repos paid; results trapped in GH | MED | Portable, anchored claims; SARIF as input |
| Trivy | OSS scanner | Images/fs/repos/k8s, SBOM/CVE/secrets/IaC | One tool, Apache-2.0 | Scanner only | LOW (engine) | Evidence engine |
| EAS | Attestation protocol | Schema registry + attest/revoke, Base predeploy | Exactly the anchor primitive; huge adoption | Generic; no assessment schema/product | INFRA | Ride it (schema+UX is the product) |
| Sign Protocol | Attestation protocol | **UNVERIFIED** — docs/DNS unreachable 2026-12-12; org renamed (Sigil) | — | Discovery risk | UNKNOWN | Do not bet the demo on it |
| Sourcify | Contract source verification | Source↔bytecode binding, IPFS, network monitors | Proven binding model | Contracts only; says nothing on security | MED (adjacent) | Same binding idea, repo/commit layer |
| Immunefi Vaults | Bounty funding visibility | On-chain committed funds, Safe multisig | Proves demand for verifiable security signals | Payout capacity ≠ code quality | LOW | Demand signal only |

## Landscape conclusions (lead-synthesized)

1. **Scoring is commoditized.** Scorecard gives repo trust heuristics
   free at massive scale. Any Q-Trust pitch centered on "our score"
   loses; centered on "our score you can check without trusting us"
   it is, on fetched evidence, unoccupied.
2. **Commit-tied evidence exists but is trapped** (SonarQube internal,
   GitHub in-repo). Portability + public verification is the gap.
3. **Engines are complements, not rivals.** CodeQL/Semgrep/Trivy
   outputs (SARIF) are ideal multi-engine evidence inputs; Q-Trust's
   job is binding + anchoring + verification, not out-scanning them
   in 24 hours.
4. **Demand signal is real but indirect**: Immunefi Vaults + Sourcify
   show markets pay for verifiable security-adjacent claims. No
   fetched evidence (yet) of a grant committee demanding passports —
   treat DAO-verification demand as HYPOTHESIS (see `09_`).
5. UNVERIFIED exclusions (honest): Gitcoin/Allo flows, audit registries
   were unfetchable this session; absence claims are scoped to
   fetched sources only.
