# DeFy'27 Audit — 12 Priority Implementation Roadmap

Build items are PROPOSED (this audit implements nothing). Priority:
P0 = demo-blocking for the winning story; P1 = credibility; P2 =
polish. Times are single-dev estimates incl. tests.

| ID | Outcome | Exists? | Design (short) | Diff. | Time | Risk | Pri | Acceptance | Demo value |
|---|---|---|---|---|---|---|---|---|---|
| R-1 | Bound assessment manifest + resolved SHA + supersedes | partial (fields scattered) | append-only fields on ComplianceAttestation/EvidenceRegistry pattern: repo, commitSha (resolved via GitHub API/tarball redirect), engineId+version, configHash, modelId(null-able), evidenceRoot, supersedesId | Med | 4–8h | UUPS storage layout (use append-last, M-4 pattern) | **P0** | one tx binds all six; verify reconstructs scan target SHA | THE story beat |
| R-2 | EAS mirror attestation | script exists, unused | extend RegisterSchemas + eas-sdk attest per assessment; link from /v | Low | 2–4h | SDK API bumps; Sepolia gas | **P0** | easscan page shows attestation; independent fetch parses it | "don't trust us" page |
| R-3 | Label/kill hash-fallback ML findings | defect present | `method="ml-fallback-hash"` + result-level `origin` field; or refuse ML findings w/o checkpoint; UI chip | Low | ~1h | downstream consumers of predict() | **P0** (integrity) | unit: no-checkpoint → findings carry fallback origin or none | removes judge kill-shot |
| R-4 | Extraction budget charges written bytes | defect present | `_write_member` charges actual written; keep declared pre-check | Low | ~1h | perf nil | P1 | lying-header fixture capped at 64 MB | security slide |
| R-5 | Revocation/supersession UI + freshness states + minimal grant view | display-only | history list from chain events; VERIFIED/CONDITIONAL/STALE/REVOKED/UNKNOWN from validUntil+revoked; grant = policy-check view over existing data | Med | 4–6h | indexer gaps | P1 | passport flips states correctly in demo flow | lifecycle completeness |
| R-6 | Seed passports for 3 known OSS repos | absent | run pipeline on 3 public repos, publish /v links | Low | 2h | scanner service up | P1 | 3 live public records | instant credibility |
| R-7 | Wallet-free demo path + hero copy order + per-phase progress | partial | demo mode skips wallet gates; progress phases parse→classify→score; hero sub-line states verify-without-trust | Low | 3h | scope creep | P1 | cold judge completes flow unaided | removes friction deaths |
| R-8 | Off-laptop demo path | laptop tunnels | deploy scanner-service hosted (existing Dockerfile path) or serverless twin hardening; status page | Med | 4–8h | env/ops unknowns | **P0** | demo runs with laptop shut | venue survival |
| R-9 | Standalone verify CLI (no Q-Trust server) | absent | CLI: given manifest+EAS uid → fetch chain+evidence → verdict | Med | 3–5h | evidence hosting | P2 | fresh machine verifies offline-of-Q-Trust | thesis made literal |
| R-10 | Multi-engine SARIF bundle (Semgrep or Trivy) | absent | run engine in CI/job, hash SARIF into evidence bundle, label independence | Med | 4–6h | engine output variance | P2 | passport shows ≥2 engine records | novelty N-003 |
| R-11 | Docs truth pass | stale STATUS.md etc. | fix STATUS.md auth description; Space footer license; contract count already OK | Low | 1h | — | P1 | grep-consistent claims | judge grep-survival |

## Critical path

R-3 + R-4 (integrity quick wins) → R-1 (bind) → R-2 (mirror) →
R-8 (venue-proof) → R-6/R-7 (demo surface). Parallelizable: R-4/R-11
anytime; R-5 UI after R-1 API shape frozen; R-10 after R-1.

## Stage gates

- **Stage A (Round-1, by ~15 Dec*):** submission text per `13_` only.
  *Date NOT VERIFIED officially — confirm (OD-2).*
- **Stage B (pre-hack, ~3 weeks):** R-3, R-4, R-1, R-2, R-8, R-6.
- **Stage C (24h):** R-5, R-7, R-10-if-slack, rehearsal ×3.
- **Stage D (post):** R-9, hosted tier, adoption seeding, CI-check
  productization (GitHub Action wrapping scan+attest).

Do-not-build list: ZK proofs, token, new chain, new ML training,
GitHub App (Action suffices), dispute workflow (design note only).
