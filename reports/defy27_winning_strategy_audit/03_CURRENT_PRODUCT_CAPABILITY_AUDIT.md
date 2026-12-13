# DeFy'27 Audit — 03 Current Product Capability Audit

Source: Agent 1 inventory (26 features, file:line cited) + lead
verification. Status taxonomy per brief §4. "VERIFIED" below means a
dated runtime record covers the exact behavior (strongest: `audit:live`
146/146 checks, 2026-10-21, `deploy/STATUS.md:146-171`); post-2026-10-21
changes (session auth, operator reclassification, Mission 3) rest on
unit tests + CI only → NOT LIVE-VERIFIED at current commit.

## Verified capability inventory (condensed; full detail in evidence register)

| # | Feature | Path (short) | Tests | Status |
|---|---|---|---|---|
| 1 | Local-dir scan | API-key route → Python inspector (34 modules) | BE + inspector suites | IMPLEMENTED AND VERIFIED (2026-10-21) |
| 2 | GitHub repo scan | codeload tarball → scanner (hosted/local) | `repo-scan.test.ts` | IMPLEMENTED BUT NOT LIVE-VERIFIED |
| 3 | Snippet scan | in-process regex (truthful identity since M3) | adversarial suite | IMPLEMENTED AND VERIFIED (2026-10-21 flow) |
| 4 | Risk score/summary | `computeRiskFinding`, public-compute | BE+FE tests | IMPLEMENTED AND VERIFIED |
| 5 | Compliance (NIST/CNSA) | stateless compute | BE+FE tests | IMPLEMENTED AND VERIFIED |
| 6 | Roadmap + ML planner | embedded ONNX / remote planner | planner CI (LOO gate) | PARTIALLY (embedded NOT LIVE-VERIFIED) |
| 7 | Evidence chain | SHA-256 linked, Postgres/JSONL | store tests + properties | IMPLEMENTED AND VERIFIED |
| 8 | Certification bundles | Ed25519 + Merkle, policy-gated | 8 BE test files + mutation gate | IMPLEMENTED AND VERIFIED |
| 9 | Public verify `/v/[id]` | on-chain read + IPFS meta | FE unit + badge API | IMPLEMENTED AND VERIFIED |
| 10 | Org dashboard | wallet DID → reads | role e2e in audit:live | IMPLEMENTED AND VERIFIED (2026-10-21) |
| 11 | Vendor portal + EIP-712 attest | relayer → VendorRegistry | relay/guard tests | IMPLEMENTED AND VERIFIED (demo txs) |
| 12 | Relays (CBOM/migration/audit) | nonce-locked gasless writes | relay tests | IMPLEMENTED AND VERIFIED (real tx) |
| 13 | Passport build/lookup | `read.ts` passport routes | indirect only | IMPLEMENTED BUT NOT LIVE-VERIFIED |
| 14 | PQC lab | allowlisted ops | — | IMPLEMENTED BUT NOT LIVE-VERIFIED |
| 15 | GPU panels | 5 auth-gated routes | `gpu.test.ts` | IMPLEMENTED BUT NOT LIVE-VERIFIED (current commit) |
| 16 | Webhooks | Redis local / in-memory Vercel | `webhook.test.ts` | PARTIALLY (per-instance loss) |
| 17 | Operator session auth | key→session, hash-only store | strong suites | IMPLEMENTED AND VERIFIED (tests) |
| 18 | Assurance report | key-gated composite | test | IMPLEMENTED BUT NOT LIVE-VERIFIED |
| 19 | Evaluate endpoint | public-compute | test | IMPLEMENTED AND VERIFIED |
| 20 | On-chain write API | key-gated | — | IMPLEMENTED BUT NOT LIVE-VERIFIED |
| 21 | VC issue/verify | certification svc | `vc.test.ts` | IMPLEMENTED BUT NOT LIVE-VERIFIED |
| 22 | Trust ledger page | `/v1/trust-ledger` | audit:live route pass | IMPLEMENTED AND VERIFIED |
| 23 | HF Space scanner | browser ONNX (real model) | external | IMPLEMENTED BUT NOT LIVE-VERIFIED (inference never exercised in audits) |
| 24 | Inspector CLI | `crypto-inspector` entry | 19 test files + Hypothesis CI | IMPLEMENTED AND VERIFIED |
| 25 | Python SDK | `QTrustClient` | 12 files + Anvil e2e (CI) | IMPLEMENTED BUT NOT LIVE-VERIFIED |
| 26 | Marketing pages | static/light server | axe e2e | DOCUMENTATION ONLY as features — `/demo` renders static fixtures; `/evidence` quantitative claims are repo-experiment numbers, not live data |

**Lead correction to Agent 1:** contracts = **11** `.sol` files
(9 registries + `QTrustGovernance` + `RevocationAnchor`); the
"11 protocol contracts" copy (`read.ts:430`) is consistent. Agent's
"9 sources" miscount is rejected.

## Architecture (verified)

- **Auth classes** (`api-route-policy.ts:100-179`): public-read /
  public-compute open; operator never receives the server key
  (default-deny proxy; drift test exists). `deploy/STATUS.md:41-44`
  (2026-10-21) still describes pre-fix `public-compute` scanning —
  **stale doc contradicting current posture** (fix in Stage B).
- **Storage:** Postgres (evidence chain, scan history, indexer read
  model) / JSONL fallback; Redis optional (rate limits, webhooks);
  Vercel ephemeral `/tmp` loses JSONL state.
- **Contracts:** 11 UUPS registries + governance timelock (7-day
  delay), deployed Base Sepolia; admin renounced post-deploy per
  STATUS.md. Backend env wires 8 addresses.
- **CI:** 16 workflows (contracts, SDK, inspector, planner w/ LOO +
  promotion gates, frontend, ABI regen, mutation testing, Slither/
  Semgrep/CodeQL, model-sha256 manifest check…).
- **Deployment:** Vercel (paused) + local Docker stack behind
  Cloudflare quick tunnels (laptop). **No UI screen calls a missing
  backend endpoint** (Agent 1 verified); stub-adjacent surfaces are
  static marketing + `/demo` fixtures.

## Product-experience findings (Agent 6, spot-verified by lead)

Landing 10-second test passes ("evidence, not promises"); blockchain
rationale is one level down. Screens: landing/onboarding/scan/
findings/transparency/passport/verification/attestation/certify/
ledger **exist and work**; revocation history + dispute UI **missing**
(display badge only); DAO grant verification **missing** (grep-zero,
lead-verified); remediation is plan-only (no complete→re-attest loop).
States (loading/empty/error/a11y/mobile) are unusually strong.
