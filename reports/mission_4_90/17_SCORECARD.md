# Q-Trust — Conservative Scorecard (Mission 4)

Weights per the mission brief. Scoring rule: points only for evidence
produced and verified **this session**; owner-gated items score as not
done. The `90+` verdict additionally requires independent-reviewer
confirmation (§16) — if the reviewer dissents, the lower number stands.

| Dimension | Weight | Score | Justification (evidence) |
| --- | ---: | ---: | --- |
| Innovation & Originality | 15 | 11 | Commit-bound manifest + backend-free verification composition is genuinely novel vs Scorecard/Sonar (§13); docked: live public anchoring not yet exercised |
| Technical Architecture | 15 | 12 | Clean service boundaries; canonical-manifest design; append-only UUPS extension; identity-preserving merger. Docked: demo-profile container run unverified; trivy path infra-blocked here |
| Independent Verification & Crypto Integrity | 20 | 16 | 8-verdict standalone verifier + CLI exit codes + digest recompute, all tested (13 cases) and CLI-exercised; Phase 6 fail-closed revocation. Docked: no live attestation yet (§05) |
| Security | 15 | 12 | T-1/T-2 fixed with tests; T-7 verified (weights_only + manifest); fail-closed auth re-verified; new surfaces inventoried (§14). Docked: deployment-discipline residuals (T-5) remain operator responsibility |
| Public Goods Impact | 10 | 7 | Open, wallet-free verification is a real public-good primitive; hash-only on-chain. Docked: adoption unproven (no user claims made), live anchor pending |
| Reproducibility & Deployment | 10 | 7 | Demo compose + runbook + pinned rulepack + deterministic IDs + checksum/metric gates PASS. Docked: compose not container-run here; Vercel paused (owner) |
| Judge UX & Demo | 10 | 7 | Wallet-free flows; lifecycle in words; 6-min script; honest unavailable states. Docked: no fresh screenshots; per-phase scan progress not added |
| Docs / Transparency / Sustainability | 5 | 4 | This 00–19 package + runbook + STATUS supersession; frozen-fixture boundary documented. Docked: AGENTS.md/CLAUDE.md/GEMINI.md still absent from repo (pre-existing, owner-level) |
| **Total** | **100** | **76** | |

Cross-check vs the DeFy'audit baseline (54/100 current at audit time):
Mission 4 closed R-1…R-4, R-7(labeling), R-9(partial: verifier done,
live anchor pending), R-10, R-11(docs truth), Phase 6 lifecycle — that is
the +22. The remaining distance to 90 is almost entirely **owner-gated
live evidence** (EAS registration + attestation, contract upgrade,
container-run demo, hosted deploy) plus judge-usability polish
(screenshots, progress states) — not more code correctness.

**Honest score: 76/100.** The mission's own rule applies: report the
75–85 result plainly; never inflate to satisfy the target. The 90+
verdict label therefore does **not** apply regardless of reviewer outcome
unless live evidence lands and the scorecard is re-run.
