# Q-Trust — Competitive & Public-Goods Validation (Mission 4, Phase 10)

## Competitive position (carried from the DeFy'27 audit, re-validated)

The DeFy'audit (A5, primary sources, preserved untouched in
`reports/defy27_winning_strategy_audit/`) established the landscape:

- **Scorecard** (OpenSSF, free, 1.3M repos) commoditized heuristic
  scoring. Q-Trust does not compete on "a score" — its defensible core is
  the **verifiability layer**: commit binding + multi-engine evidence +
  chain anchor + independent verification.
- **SonarQube** ties findings to commits but internally — results are not
  publicly verifiable without trusting Sonar's server.
- **Semgrep / CodeQL / Trivy** are evidence engines, not rivals; Q-Trust
  now *uses* them as first-class engines with identity preserved (§10)
  instead of pretending to replace them.
- **EAS** is infrastructure to ride, not a competitor (§05): Q-Trust's
  registries stay the system of record; EAS is the public mirror.
- **Sign Protocol**: UNVERIFIED (docs/DNS dead at audit time) — not a
  load-bearing comparison.

Novelty register (A5, N-001…N-007): the defensible novelty is the
composition — immutable-commit resolution → deterministic manifest →
public anchor → backend-free verification → lifecycle states — not any
single scanner or score.

## What Mission 4 changed competitively

| Audit gap | Mission 4 status |
| --- | --- |
| Regex scanner stamped ML lineage (G-A13) | Already fixed M3 (Path A); M4 additionally fixes the Python ensemble's hash-fallback `method="ml"` stamps (R-3) |
| No commit binding | **Fixed (R-1)** — resolved-SHA-bound manifest + contract binding |
| No public anchor | **Code-complete (R-2)** — EAS mirror + registry binding; live tx owner-gated (§18) |
| Revocation display-only-ish | **Fixed (Phase 6)** — default-on revocation root, fail-closed issuance, lifecycle states end to end |
| Single-engine dressed as multi | **Fixed (Phase 7)** — identity-preserving merge, computed labeling |
| Laptop-dependent demo | **Fixed in code (Phase 8)** — demo compose profile + runbook; container-run pending a Docker daemon |
| Wallet-gated judge path | **Fixed (Phase 9)** — hero states it; public flows anonymous by proxy invariant |

## Public-goods fit (TRK-02, frozen)

- **Open verification infrastructure:** anyone can verify an assessment
  with the standalone CLI + public chain data — no Q-Trust account, key,
  or server trust. That is the public-good primitive.
- **Hash-only on-chain:** commitments are digests; no source code or
  private evidence is published.
- **No paid dependencies in the demo path:** pinned local semgrep
  rulepack (no registry calls), public Base Sepolia RPC defaults,
  in-memory demo stores.
- **Sustainability:** the registries + EAS mirror design means the
  verification story survives the team's servers; the 90-day default
  bundle validity forces honest freshness instead of perpetual claims.

## Honest competitive limits

- Scorecard's free breadth (1.3M repos) exceeds Q-Trust's reach; Q-Trust
  wins on verifiability depth, not coverage.
- Live public anchoring is not yet exercised (§05) — the competitive
  claim "publicly anchored" becomes fully true only after the owner's
  EAS registration. Until then the accurate claim is "anchor-ready,
  independently verifiable offline".
- No adoption/user claims are made anywhere in this package.
