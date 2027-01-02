# Q-Trust — Claim Verification (Mission 2027)

**Baseline:** `ac5d884e` (2027-01-02). Every row below was checked directly
against code/artifacts or by executing the cited command in this session.

| # | Claim (source) | Verdict | Evidence / command |
|---|---|---|---|
| 1 | Code discovery canonical F1 **0.9205** clean repo-disjoint, de-duplicated, n=1779 (`README.md`, `PROJECT_SCORECARD.md`, `reports/mission_3/metric-registry.json`) | **VERIFIED** | `qtrust_ai/artifacts/eval_dedup_v4.json` + `metric-registry.json`: tp=932, fp=74, fn=87, tn=686 → P=932/1006=0.9264, R=932/1019=0.9146, F1=2·932/(2·932+74+87)=1864/2025=0.9205. Arithmetic independently recomputed. |
| 2 | Legacy v1 F1 **0.9395** must NOT be quoted as held-out generalization | **VERIFIED (explicitly caveated)** | `metric-registry.json` records 87.63% exact-path overlap (`eval_leakage_audit.json`); README and scorecard mark it historical/leaky. The correction re-audit (not reproduced) and `scripts/verify_metric_consistency.py` forbid quoting 0.9525 or overclaim wording. |
| 3 | Contracts: 11 Solidity contracts (10 registries + governance) | **VERIFIED** | `contracts/src/` contains 11 `.sol` files: `AssetRegistry`, `AuditRegistry`, `ComplianceAttestation`, `EvidenceRegistry`, `MigrationRegistry`, `PolicyCommitment`, `QTrustGovernance`, `RevocationAnchor`, `SchemaRegistry`, `TrustAnchorRegistry`, `VendorRegistry`. |
| 4 | "**255** contract test functions" (`README.md` lines 119, 464, 597) | **STALE / INACCURATE** | `forge test --root contracts` executed: **249 tests passed, 0 failed, 0 skipped (22 suites)**. Recommend correcting README to 249 (or regenerate via `scripts/verify_metric_consistency.py`). |
| 5 | `forge test` passes with invariant/fuzz suites | **VERIFIED** | 249/249 passed; `ManifestBindingInvariantTest` runs 1000×100k calls 0 reverts; `PausabilityInvariant` present. |
| 6 | Backend test suite green (`AGENTS.md` says 105 files / 978 passed / 13 skipped at `387c63f7`) | **VERIFIED (updated counts)** | On `ac5d884e`: `npx vitest run` → 137 files passed, 7 skipped (144 total); 1222 passed, 44 skipped (1266 total); 0 failed. Counts drifted with new merged tests; `AGENTS.md` note says update when changed. |
| 7 | `openapi.yaml` drift / type-aware lint (PR #395, QT-93) | **PARTIAL** | PR #395 adds `recommendedTypeChecked` lint + OpenAPI route/request/response gates; at snapshot CI fails and route-table gate reports 64 missing operations by design until integration. Locally repaired on merged main (`Qtrust-m2027-wt395`). |
| 8 | "Offline verification runs with only `base58` + `pynacl`" (`sdk/qtrust/bundle.py` docstring, `README.md`, `hackathon/demo/README.md`) | **WAS FALSE — FIXED** | Before: `python -m qtrust.bundle` and `hackathon/demo/run_demo.py` raised `ModuleNotFoundError: No module named 'web3'`. After branch `fix/sdk-offline-verifier`: both exit 0 without web3 (verified in subprocess with web3 import blocked). |
| 9 | Hackathon demo: `build_estate.py` → `run_demo.py` → `cbom.json`, `bundle.json`, `evidence.html`, tamper test, offline verifier | **VERIFIED (after fix)** | Executed: 20 assets, 21 evidence leaves, `CERTIFIED AT_RISK`; tamper test flips `valid=False`; `python -m qtrust.bundle` valid=true exit 0. |
| 10 | Planner results: `real_cbom_loo_42.json`, `benchmark_v3.json`, `outcome_loo_42.json` | **ARTIFACTS PRESENT (not re-trained)** | Files exist in `planner/results/`; planner pytest passed. No model training/re-training performed this session. |
| 11 | 13 compliance frameworks, CycloneDX 1.7 CBOM, SARIF 2.1 | **VERIFIED in source** | `inspector/qtrust_inspector/` contains compliance, cyclonedx, sarif modules; inspector pytest passed. |
| 12 | Base Sepolia deployment: 8 of 10 registries live, 4 anchored (README reality check) | **NOT RE-VERIFIED ON-CHAIN** | No network/RPC checks run this session; README itself labels it dated 2026-12-11 testnet state. No live transactions executed. |
| 13 | Root governance test `tests/` fully green | **1 FAILURE ON WINDOWS** | `tests/test_model_manifest.py::ModelManifestTests::test_verification_rejects_changed_bytes_and_update_recovers` fails on Windows (exit 2 from bash git CRLF warning). Other root tests pass. Linux CI runs green (CI job `Verify .pt Checkpoint Manifest`). |
| 14 | No secrets committed / working tree preserved | **VERIFIED** | Main checkout `C:\Users\shubh\Qtrust` untouched; no `.env` read; no keys printed. |

## Claims that require owner action to verify (not testable offline)

- External contract security audit (R-01) — none performed.
- Live Stripe webhook lifecycle, live KMS/HSM, production Postgres/Redis topology.
- Base Sepolia live anchoring transaction and public verifier page `/v/[id]`
  against real chain state (requires funded relayer + authorized tx).
- Hugging Face model card parity (network-dependent; files in-repo recorded
  per `reports/mission_3/03_model_dataset_provenance.md`).
- Playwright e2e and full frontend test suite (not executed this session;
  `frontend/node_modules` present in main checkout only).
