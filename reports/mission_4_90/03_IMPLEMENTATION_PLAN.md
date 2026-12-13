# Mission 4 — 03 Implementation Plan (from audit roadmap, re-validated)

Source of truth: `reports/defy27_winning_strategy_audit/12_PRIORITY_IMPLEMENTATION_ROADMAP.md`
(read verbatim this session) + `16_` blockers. Order adopted with one
modification: R-2 EAS *live* attestation needs deployer key (unset) →
EAS code + schema registration script + standalone verifier built and
tested against local anvil mirror + read-only Sepolia SDK paths;
owner executes the one live registration tx (documented). Everything
else is dependency-safe locally.

| ID | Original outcome | Status now | Depends on | Judge/security impact | Est | Acceptance test | Owner auth? |
|---|---|---|---|---|---|---|---|
| R-3 | Label/kill hash-fallback ML findings | defect present (`code_detector.py:685,909`) | none | integrity kill-shot removal | 1h | unit: no-checkpoint → no `method="ml"`; fallback origin explicit | no |
| R-4 | Extraction charges written bytes | defect present (`scan_core.py:97,141,164`) | none | disk-DoS closure | 1h | lying-header fixture capped | no |
| R-1 | Bound manifest + resolved SHA + supersedes | fields scattered | R-4 (scan integrity) | THE differentiator | 4–8h | determinism + tamper + bind tests; contract compiles/tests | contract deploy: YES (testnet key) — code only here |
| R-2 | EAS mirror attestation | script exists unused | R-1 manifest digest | public verification | 2–4h | schema encode/decode + verifier vs anvil EAS mock; live Sepolia = owner tx | live tx: YES |
| R-5 | Revocation/supersession UI + states | display-only | R-1 API | lifecycle completeness | 4–6h | state computation unit tests + UI render | no |
| R-6 | Seed 3 OSS passports | absent | R-1+R-2+R-8 | credibility | 2h | — | needs hosting/key |
| R-7 | Wallet-free demo path + progress | partial | none | friction deaths | 3h | e2e-style component tests | no |
| R-8 | Off-laptop demo path | laptop tunnels | none (docs/config) | venue survival | 4–8h | clean-env docker compose smoke (daemon permitting) | hosting deploy: YES |
| R-9 | Standalone verify CLI | absent | R-1+R-2 | thesis literal | 3–5h | adversarial verifier tests (wrong issuer/chain/digest/expired/revoked) | no |
| R-10 | Multi-engine SARIF (semgrep/trivy present) | absent | R-1 | novelty N-003 | 4–6h | bundle with 2 engines labeled | no |
| R-11 | Docs truth pass | stale STATUS.md, Space license | none | grep-survival | 1h | claims grep | no |

**Sequence:** R-3 → R-4 → R-1 (SHA resolution + manifest + contract
fields + backend service) → R-9 verifier (offline-first) → R-2 EAS
code path (anvil-tested) → R-5 lifecycle (policy default-on +
states + UI history) → R-10 SARIF bundle → R-7/R-11 polish → R-8
docs/compose (daemon permitting) → regression + red-team recheck →
independent review → evidence freeze.

**Out of scope honoring frozen rules:** no token, no ZK, no new ML
training, no GitHub App, no dispute workflow, no mainnet/paid infra,
no PR #187 branch resurrection games (its content already salvaged
to main by owner via #189), no commits/pushes without authorization.
