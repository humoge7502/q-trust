# Phase 0 — Repository Baseline

- **Date:** 2026-12-24
- **Branch:** `claude/qtrust-enterprise-operating-system`
- **Commit at baseline:** `814b0da` (refactor(backend): extract static crypto-package catalog (QT-38))
- **Status of this document:** every value below was produced by a command run in this
  session. Nothing here is recalled, inferred, or copied from another report.

## 1. What Q-Trust is, at baseline

A post-quantum cryptography migration and attestation platform. The documented core
lifecycle (AGENTS.md, "Mission 4") is:

```
Repository → Immutable Commit Resolution → Multi-Engine Analysis →
Deterministic Evidence → Bound Assessment Manifest → Public On-Chain Anchor →
Independent Verification → Revocation/Supersession → Updated Trust Passport
```

The mission statement for this work adds a second, product-level lifecycle:

```
DISCOVER → INVENTORY → CLASSIFY → PRIORITIZE → PLAN → REMEDIATE → VERIFY → ATTEST → MONITOR
```

Both were exercised. Section 4 records what actually ran.

## 2. Repository census

| Metric | Value | How measured |
|---|---|---|
| Tracked files | 1,998 | `git ls-files \| wc -l` |
| TypeScript files | 206 | `git ls-files \| grep -c '\.ts$'` |
| TSX files | 124 | `git ls-files \| grep -c '\.tsx$'` |
| Python files | 354 | `git ls-files \| grep -c '\.py$'` |
| Solidity files | 42 | `git ls-files \| grep -c '\.sol$'` |
| Markdown files | 280 | `git ls-files \| grep -c '\.md$'` |
| Backend route declarations | 121 | `grep -rhoE '\.(get\|post\|put\|patch\|delete)\(' backend/src/routes/*.ts \| wc -l` |
| Solidity contracts (`contracts/src/`) | 11 | `ls contracts/src/*.sol` |

Contracts: `AssetRegistry`, `AuditRegistry`, `ComplianceAttestation`, `EvidenceRegistry`,
`MigrationRegistry`, `PolicyCommitment`, `QTrustGovernance`, `RevocationAnchor`,
`SchemaRegistry`, `TrustAnchorRegistry`, `VendorRegistry`.

Versions: backend `qtrust-backend@2.2.0` (19 deps, 12 devDeps), frontend (13 deps,
21 devDeps), both `engines.node >= 22.15.0`. Licence: **MIT** (`Copyright (c) 2024 Q-Trust Contributors`).

## 3. Uncommitted state inherited at baseline

`git status --porcelain` at the start of this work showed **14 paths that were already
present before any change of mine**. All 14 were preserved untouched.

Pre-existing modified (9):

- `AGENTS.md`
- `backend/src/middleware/rbac.ts`
- `backend/src/routes/enterprise.ts`
- `backend/src/services/enterprise-auth.ts`
- `backend/src/services/tenant-store.ts`
- `docker-compose.yml`
- `frontend/src/components/__tests__/site-header.test.tsx`
- `frontend/src/components/enterprise-dashboard.client.tsx`
- `frontend/src/components/site-header.client.tsx`

Pre-existing untracked (5):

- `backend/src/db/migrations/004_enterprise_roles_expansion.sql`
- `backend/src/services/migration-simulator.ts`
- `backend/tests/production-enterprise.test.ts`
- `docs/production/` (7 documents)
- `frontend/src/components/__tests__/enterprise-dashboard.test.tsx`

Diffstat of the pre-existing work: **1,552 insertions, 113 deletions across 9 files**,
the bulk in `enterprise-dashboard.client.tsx` (+1,246 lines) and
`backend/src/routes/enterprise.ts` (+252 lines).

## 4. Lifecycle verification — executed, not read

The demo driver in `hackathon/demo/` was run end to end against a freshly built
cryptographic estate, with `PYTHONPATH` set to the in-repo packages and the declared
`pqc` extra installed.

### Stage 1 — `build_estate.py` (exit 0)

`estate built: 24 files` — real X.509 certificates and private keys plus source files
containing genuine crypto API usage.

### Stage 2 — `run_demo.py` (exit 0)

| Step | Observed result |
|---|---|
| ① DISCOVER | 20 cryptographic assets across 3 classes: `tls_certificate` (8), `private_key` (8), `source_crypto_usage` (4) |
| ② SCORE | All 20 asymmetric assets `broken` under quantum; priority ranked 100 → 84; every asset mapped to a named replacement (ML-DSA-87) |
| ③ COMPLY | NIST SP 800-131A **61.5%** (16/26 rules); CNSA 2.0 **0.0%** (0/60 rules) |
| ④ PLAN | 5 phases; 28.0 engineer-days; $33,600 at $1,200/day |
| ⑤ ATTEST | 21 evidence leaves; Merkle root `0x9fe479da43cee5d43bd8f62b7fd2bd81…`; `did:key` issuer |
| ⑥ VERIFY | structure PASS, digest PASS, merkle commitment PASS, ed25519 signature PASS, validity window PASS |
| ⑦ TAMPER | one field changed on one asset → `bundle valid = False` (digest mismatch) |

Artifacts: `out/cbom.json` (27,958 B), `out/bundle.json` (13,566 B), `out/evidence.html` (18,383 B).

CBOM structure inspected directly: `bomFormat: "CycloneDX"`, `specVersion: "1.7"`,
20 components, **all 20 typed `cryptographic-asset`**, **all 20 carrying
`cryptoProperties` and `algorithmProperties`** (e.g. `{"name":"RSA-2048","scheme":"RSA-2048","strength":"2048"}`).
This closes the first pass's apparent gap, which was my own extraction bug — I had read
`algorithmName` where the emitter writes `name`.

### Stage 3 — `run_pqc.py`

**Without a PQC backend the stage exits 2 and produces nothing.** It calls
`pqc.backend_status()`, prints the exact remediation
(`pip install -e 'inspector'`), and refuses. That is fail-closed behaviour, and it is
the correct contract: an unmeasurable "PQC transition" must not be emitted as if measured.

With the declared extra installed (`pqcrypto 1.0.0`, the repo's own
`pqc = ["pqcrypto>=1.0.0"]`), the stage exited **0**:

| Algorithm | Standard | Artifact | Sign/encaps | Verify | Checks |
|---|---|---|---|---|---|
| RSA-2048 | PKCS#1 v1.5 / FIPS 186-5 | 256 B | 0.60 ms | 0.02 ms | roundtrip, tamper, wrong-key, FIPS sizes |
| ECDSA-P256 | FIPS 186-5 | 71 B | 0.03 ms | 0.07 ms | roundtrip, tamper, wrong-key |
| ML-KEM-768 | FIPS 203 | 1,088 B | 0.19 ms | 0.24 ms | roundtrip, tamper, wrong-key, FIPS sizes |
| ML-DSA-65 | FIPS 204 | 3,309 B | 8.84 ms | 0.19 ms | roundtrip, tamper, wrong-key, FIPS sizes |
| SLH-DSA-SHA2-128s | FIPS 205 | 7,856 B | 309.17 ms | 0.31 ms | roundtrip, tamper, wrong-key, FIPS sizes |

Signature cost: RSA-2048 256 B → ML-DSA-65 3,309 B (**12.93×**).

Passport: score **25.0/100 (Critical)** — `pqc_coverage` 0.0 (weight 45%),
`migration_progress` 0.0 (25%), `classical_hygiene` 100.0 (20%),
`evidence_integrity` 50.0 (10%). Integrity, signature, trust anchor, expiry and
revocation checks all PASS. Editing the score by one tenth broke the seal
(`integrity FAILED`, `passport valid = False`).

### What the lifecycle trace does **not** establish

- **On-chain anchoring was not exercised.** No RPC was contacted, no transaction was
  submitted, no contract was deployed. The tamper test proves the digest binding, not
  the chain binding. Contract correctness is covered by the Foundry suite (section 5),
  not by this trace.
- **No live PASTA/zap/network scan** was run; the estate is synthetic and local.
- **No external validation** of any kind occurred.

## 5. Suite and gate results at baseline

All values below are from runs completed in this session. Exit codes were captured
directly to a file, never through a pipeline — piping to `tail` returns `tail`'s status
and silently reports success on failure.

| Gate | Command | Result | Exit |
|---|---|---|---|
| Python (full configured estate) | `python -m pytest` (repo `pytest.ini`) | 564 tests, **542 passed**, 22 skipped, 0 failed | 0 |
| Python (4-package subset) | `pytest qtrust_ai scanner-service inspector sdk` | 509 passed, 18 skipped | 0 |
| Lint (verbatim CI) | `ruff check .` | All checks passed | 0 |
| Backend typecheck | `npm --prefix backend run typecheck` | clean | 0 |
| Backend lint | `npm --prefix backend run lint` | 0 errors, 11 pre-existing `no-explicit-any` warnings | 0 |
| Backend tests | `npm --prefix backend test` | 685 passed, 2 skipped (65 files) | 0 |
| Frontend tests | `npm --prefix frontend test` | 348 passed (47 files) | 0 |
| Contracts | `forge test --root contracts` | 249 passed (22 suites) | 0 |

**Skip-count movement is explained, not waved at.** The Python skip count moved
28 → 22 between runs. Passed moved 536 → 542. The delta is exactly +6/−6: installing
`pqcrypto` un-skipped six PQC tests. No test disappeared and none was suppressed.

**A real defect was found and fixed during baseline.** The configured pytest estate
originally aborted with **exit 2 and zero tests executed**: four modules
(`test_benchmark_protocol`, `test_outcome_sim`, `test_real_cbom_builder`,
`test_train_gpu`) died at collection time because `data_generator.py`, `_device.py`,
`benchmark.py` and `train_gpu.py` imported torch at module scope, and
`test_train_gpu.py` placed its `importorskip` guard *after* the unprotected import it
was meant to protect. A collection-time `ImportError` aborts the whole session, unlike
a skip. The fix was to make torch lazy in the library modules and move guards ahead of
the imports they protect.

Two self-inflicted errors during that work are recorded rather than hidden:

1. A class-level `pytestmark = pytest.importorskip("torch")` discarded an entire module —
   26 pure-Python tests silently vanished (collected fell 564 → 537 while skips rose by 1).
   Caught by arithmetic that did not add up. Fixed by moving the guard inside the two
   tests that actually need tensors.
2. A `sys.path.insert` line was deleted from `test_outcome_sim.py`, orphaning `sys`/`Path`.
   Surfaced as 2 `F401` and 6 `F821` findings. Baseline verified with
   `git show HEAD:<file> | ruff check --stdin-filename <file> -` → "All checks passed!"
   on all seven touched files, proving all 10 findings were newly introduced. Fixed.

## 6. Git safety posture at baseline

- `main` untouched — never checked out, never written.
- No commit, no push, no merge, no rebase, no branch deletion performed.
- No `.env`, credential, contract, historical report or user data overwritten.
- Untracked scratch artifacts created by my own verification runs (8 XML/TXT files in the
  repo root) were removed by explicit filename, not by glob.

## 7. Baseline verdict

The repository is **internally consistent**: every count documented in `AGENTS.md`
matched an executed run, the lifecycle runs end to end, and the four non-negotiable
behaviours observed in the trace (fail-closed verifier, ML-honest labels, deterministic
evidence, sealed artifacts) held under test.

Internal consistency is not product readiness. The gaps between these two are the
subject of every remaining document in this directory.
