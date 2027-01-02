# Q-Trust — Architecture Audit (Mission 2027)

**Baseline:** `origin/main` @ `ac5d884e` (2027-01-02 10:39 UTC)
**Evidence discipline:** Every finding below cites the file or command that
produced it in this session. Claims that were not directly verified are labelled.

---

## 1. System topology (verified from source tree)

| Component | Stack | Key files / observed facts |
|---|---|---|
| **Contracts** (`contracts/`) | Solidity 0.8.24, Foundry, OpenZeppelin upgradeable | 11 contracts under `contracts/src/` (10 UUPS registries + `QTrustGovernance`), `interfaces/` (`IPausable`), 24 `.t.sol` files, `forge test` = **249/249 passing** (incl. invariant/fuzz/attack) |
| **Backend** (`backend/`) | Fastify 5, TypeScript, `pg`, `ioredis`, `viem`, `@noble/*`, `onnxruntime-web` | 14 route modules (`ai-migration`, `assurance`, `auth`, `billing`, `certify`, `dependencies`, `engine`, `enterprise`, `health`, `read`, `relay`, `scanner`, `webhooks`, `write`); migrations `000`–`020`; 144 test files; full suite 137 pass / 7 skip |
| **Frontend** (`frontend/`) | Next.js 16.5.1, React 19, default-deny same-origin proxy | policy module `frontend/src/lib/api-route-policy.ts`; routes for `/`, `/scanner`, `/certify`, `/v`, `/v/[id]`, `/dashboard`, `/vendors`, enterprise console |
| **Inspector** (`inspector/`) | Python, `qtrust_inspector` | CycloneDX 1.7 CBOM + SARIF + risk/compliance; pytest passing |
| **Planner** (`planner/`) | FastAPI + PyG GNN + RL | `planner/results/` holds `benchmark_v3.json`, `real_cbom_loo_42.json`, `outcome_loo_42.json`, etc. |
| **ML inference** (`services/ml-inference/`) | FastAPI CodeBERTa endpoint | 13 contract tests pass; Compose-owned |
| **SDK** (`sdk/`) | Python `qtrust-sdk` 2.3.1 | offline verifier `qtrust.bundle`; client `QTrustClient`; VCs/DID/IPFS; **fixed in this session**: lazy `QTrustClient` import so offline verification works without `web3` |
| **Scanner service** (`scanner-service/`) | Python vendored extraction | extraction budget tests present |

---

## 2. Data flow and invariants (verified)

1. **Scan → CBOM → Risk → Plan → Certify → Anchor → Verify → Revoke/Supersede.**
   - Offline path: `hackathon/demo/build_estate.py` → `run_demo.py` produced
     `cbom.json`, `bundle.json` (qtrust.certification.v1, Ed25519 + Merkle +
     digest), `evidence.html`, and failed verification on a 1-field tamper
     (executed in this session after the SDK lazy-import fix, exit 0).
   - Offline verification: `python -m qtrust.bundle <bundle.json>` returns exit
     0 for valid bundle; now works without `web3` installed.
2. **Tenant persistence (QT-47 / QT-48 / QT-98 / QT-100):**
   - `TenantStore.flush()` uses transaction-scoped `pg_advisory_xact_lock`,
     optimistic `version` check against `tenant_state_snapshots`, then mirrors
     normalized RLS tables via `syncNormalizedState`.
   - **Defect fixed this session (QT-48 remaining scope):** `syncNormalizedState`
     rewrote every organization's normalized rows on every dirty flush. Added
     `computeNormalizedSyncScope(prev, next)` diff and scoped sync path; global
     tables (`orgs`, `users`, `memberships`) unchanged ⇒ only changed org IDs are
     synced; global changes or missing prior snapshot keep full sync. Multi-org
     test added.
3. **Evidence anchoring (QT-59, merged #378):** `evidence-anchor.ts`,
   `qt59-evidence-anchor-scheduler.test.ts` present.
4. **Indexer resilience (QT-57/58/84/102, merged #418):** migrations 009/017/
   018/019 + leader leases + dead letters + reorg reconstruction present in
   `backend/src/db/migrations/`.
5. **Certification verifier (QT-66/106/107, merged):** trusted-issuer checks,
   coverage signing, lifecycle state; SDK mirror in `sdk/qtrust/bundle.py`.

---

## 3. Documentation vs implementation — discrepancies found

| Claim / doc | Observed actual | Severity |
|---|---|---|
| SDK offline verifier usable with only `base58` + `pynacl` (`sdk/qtrust/bundle.py` docstring; `README.md` offline verify command; `hackathon/demo/README.md`) | **Was false before this session's fix**: `import qtrust.bundle` and `hackathon/demo/run_demo.py` crashed with `ModuleNotFoundError: No module named 'web3'` because `sdk/qtrust/__init__.py` imported `QTrustClient` eagerly. Fixed in branch `fix/sdk-offline-verifier`. | High (blocked demo & P2 offline verification) |
| README says `contracts/` has **255** test functions | `forge test --root contracts` on `ac5d884e` reports **249** tests passed (22 suites). README claim is stale by 6. | Low (doc accuracy) |
| `README.md` says "10 built registries" (8 live on Base Sepolia); `docs/ARCHITECTURE.md` says 11 contracts | Source tree has **11** `.sol` files under `contracts/src/` including `QTrustGovernance` (10 registry + 1 governance) — consistent with "10 registries + governance = 11", README phrasing "10 UUPS registries + governance" is accurate; `PROJECT_SCORECARD.md` says 11. | None |
| `AGENTS.md` backend test count: "105 files passed, 3 skipped; 978 passed, 13 skipped" (at `387c63f7`) | On `ac5d884e` (after #378 merged): **137 files passed / 7 skipped (144); 1222 passed / 44 skipped (1266)**. Count drifted legitimately; doc note says update when counts change. | Low |
| Canonical ML metric `F1 0.9205` (v4, clean, de-duplicated, `n=1779`) | Verified against `qtrust_ai/artifacts/eval_dedup_v4.json` (`tp 932, fp 74, fn 87, tn 686` → P=932/1006=0.9264, R=932/1019=0.9146, F1=0.9205) and `reports/mission_3/metric-registry.json`. Legacy `0.9395` (v1) is explicitly marked leaky (87.63% overlap) in `eval_leakage_audit.json`. | None (metrics consistent) |
| Open PR #395 (`QT-93`) claims `npm run lint` passes | After merging current `main`, type-aware lint failed on 2 main-introduced errors (`relayer-guard.ts:492`, `relayer-queue.ts:368`) and 11 net new warnings; fixed in `C:\Users\shubh\Qtrust-m2027-wt395` (not yet pushed to remote branch). | Medium (CI blocker) |
| Open PR #393 (`QT-83`) claims typecheck clean | Merging `main` EXCLUDES the branch's old `server.ts` conflict — local merge succeeded cleanly, typecheck result recorded in TEST_EVIDENCE.md. | Medium (CI blocker resolved locally) |

---

## 4. Dead code / inconsistent wiring observed

- `backend/src/services/tenant-normalized-store.ts` `computeNormalizedSyncScope`
  newly added (used by `flush()`).
- Migration numbering gaps on `main`: `000,001,002,003,004,005,007,008,009,011,014,015,016,017,018,019,020`
  (`006` KMS in open PR #381, `010` proxy in #355, `012` tenant keys in #363,
  `013` checkout in #376) — gaps will fill when those PRs merge (expected, not
  a defect).
- `services/ml-inference/` exists in `origin/main` while `.local_issue227` and
  historical reports referenced `ml-inference` at root; both path spellings
  appear in docs — root layout test (`tests/test_repository_layout.py`) passes.

---

## 5. ADR consistency

`docs/adr/` contains ADRs 0000–0007. `AGENTS.md` and `docs/ARCHITECTURE.md`
describe Base L2 (0001), EIP-712 gasless relay (0002), UUPS + 7-day timelock
(0003), Postgres read model + RPC fallback (0004), in-house Python VC/DID (0005),
deterministic content-addressed IDs (0006), monorepo boundaries (0007).
No ADR contradicts the observed code. The newly added `computeNormalizedSyncScope`
preserves ADR-0004 (Postgres read model) and the SQL-per-flush dispatch inside the
same snapshot transaction.

---

## 6. Verification runs performed for this audit

| Check | Command | Outcome |
|---|---|---|
| Forge | `forge test --root contracts` | 249 passed, 0 failed |
| Backend | `npm run typecheck` + `npx vitest run` | typecheck 0; 137 pass / 7 skip files; 1222 pass / 44 skip tests |
| Inspector | `python -m pytest inspector/tests -q` | passed (skips are torch-optional) |
| Planner/qtrust_ai | `python -m pytest planner/tests qtrust_ai/tests -q` | passed with skips |
| ML inference | `python -m pytest services/ml-inference/tests -q` | 13 passed |
| Root | `python -m pytest tests -q` | 1 Windows-only bash failure (`test_model_manifest.py`) |
| Offline demo | `python hackathon/demo/run_demo.py` + `python -m qtrust.bundle` | exit 0 after lazy-import fix |
