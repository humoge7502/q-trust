# Q-Trust — Mission 2027 Baseline

**Date:** 2027-01-02 (IST, UTC+05:30)
**Repository:** `https://github.com/humoge7502/q-trust`
**Canonical default branch:** `main` (protected; ruleset `30411220` `main-protection` + classic branch protection)
**Baseline main HEAD observed this session:** `ac5d884e` (`fix(backend): schedule evidence anchoring and verify historical anchors (QT-59) (#378)`, merged 2027-01-02 10:39 UTC)
**Working tree used for audit:** isolated worktree `C:\Users\shubh\Qtrust-m2027` (detached at `ac5d884e`)

> Every statement below is backed by a command executed in this session or
> live GitHub API data retrieved in this session. Nothing is assumed.

---

## 1. Git state observed at session start

| Item | Value |
|---|---|
| Checkout branch in `C:\Users\shubh\Qtrust` | `claude/qtrust-enterprise-operating-system` (NOT `main`) |
| HEAD of that checkout | `7040c09c` (`chore(governance): make humoge7502 the sole code owner`) |
| Commit distance vs `origin/main` | 461 commits unique on that branch, 20 unique on `origin/main` |
| Uncommitted tracked modifications present | `PROJECT_SCORECARD.md`, `backend/tests/qt227-regressions.test.ts`, `inspector/qtrust_inspector/cyclonedx.py`, `inspector/qtrust_inspector/passport.py`, `inspector/tests/test_cyclonedx_conformance.py`, `inspector/tests/test_v1.py`, and a locally deleted `.github/dependabot.yml` |
| Untracked files present | `DISCOVERY_REPORT.md`, `QTRUST_COMPLETE_REMEDIATION_REPORT.md`, `TASK_LEDGER.md`, `.local/` |
| Shallow repository? | **Yes** (`git rev-parse --is-shallow-repository` = `true`) — history is grafted |
| Registration rules | `enforce_admins=true`, 1 required code-owner approval, 33 strict required status-check contexts, conversation resolution, no force pushes, no deletions |

**Preservation action taken:** all uncommitted files in `C:\Users\shubh\Qtrust`
were left untouched. All new work was performed in a separate worktree
`C:\Users\shubh\Qtrust-m2027` created from `origin/main` (`ac5d884e`).

---

## 2. Live GitHub state at session start (2027-01-02)

Retrieved via `gh` against `humoge7502/q-trust`:

### Open issues (12)

| # | Title | Labels |
|---|---|---|
| 227 | Backend security, correctness and production-readiness audit (v2) | — |
| 230 | [QT-48] [High] Replace whole-state persistence with bounded per-tenant operations | bug, perf |
| 245 | [QT-61] [High] Move CPU-intensive compute off the request event loop | bug, security, perf |
| 246 | [QT-64] [High] Make tenant key rotation durable and isolate key material | bug, security |
| 247 | [QT-65] [High] Correct Stripe subscription state mapping and provider lifecycle | bug, security |
| 256 | [QT-72] [Medium] Enforce tenant API-key scopes, expiry and key quotas | bug, security |
| 262 | [QT-83] [Medium] Verify webhook destinations and strengthen secret storage | bug, security, perf |
| 265 | [QT-80] [Medium] Authorize and meter requests before hosted scanner forwarding | bug, security |
| 268 | [QT-86] [Medium] Implement secure enterprise account and invitation lifecycle | bug, security |
| 273 | [QT-90] [Medium] Separate secrets by purpose and avoid plaintext credential caches | bug, security |
| 274 | [QT-93] [Low] Enable type-aware linting and validate generated OpenAPI documentation | documentation, enhancement |
| 278 | [QT-99] [High] Make checkout idempotent and reconcile subscriptions by provider ID | bug, security |

All 12 issues were open at the time of inspection. (34 of the 63 QT-47…QT-109
findings from #227, plus later follow-ups, are already closed with merged fix PRs.)

### Open pull requests (10)

| PR | Title | Branch | Base | Merge state | Review decision | Failing checks |
|---|---|---|---|---|---|---|
| [399](https://github.com/humoge7502/q-trust/pull/399) | fix(billing): reconcile Stripe lifecycle and secure internal webhooks (QT-65) | `fix/qt65-stripe-lifecycle-clean` | `fix/qt99-checkout-idempotency` | CLEAN | — (behind #376 per reviewer) | none |
| [397](https://github.com/humoge7502/q-trust/pull/397) | fix(backend): complete enterprise invitation and account recovery lifecycle (QT-86) | `fix/qt86-enterprise-lifecycle` | `main` | BEHIND | CHANGES_REQUESTED | Backend Build & Test, CodeQL |
| [395](https://github.com/humoge7502/q-trust/pull/395) | chore(backend): enable type-aware lint and OpenAPI drift validation (QT-93) | `fix/qt93-tooling` | `main` | BEHIND | CHANGES_REQUESTED | Backend Build & Test |
| [393](https://github.com/humoge7502/q-trust/pull/393) | fix(security): harden webhook secrets, destinations, and per-org storage (QT-83) | `fix/qt83-webhook-hardening` | `main` | BEHIND | CHANGES_REQUESTED | Backend Build & Test, Backend Image Build & Smoke (QT-06) |
| [387](https://github.com/humoge7502/q-trust/pull/387) | fix(backend): move CPU-intensive PQC and auth work off the event loop (QT-61) | `fix/qt61-compute-offload` | `main` | BEHIND | REVIEW_REQUIRED | none |
| [381](https://github.com/humoge7502/q-trust/pull/381) | fix(backend): isolate tenant KMS keys and persist wrapped rotation state (QT-64) | `fix/qt64-kms-key-isolation` | `main` | BEHIND | APPROVED | none |
| [376](https://github.com/humoge7502/q-trust/pull/376) | fix(backend): make checkout idempotent and reconcile provider subscriptions (QT-99) | `fix/qt99-checkout-idempotency` | `main` | BEHIND | CHANGES_REQUESTED | Backend Build & Test |
| [363](https://github.com/humoge7502/q-trust/pull/363) | fix(backend): enforce tenant API-key scopes, expiry and quotas (QT-72) | `fix/qt72-tenant-key-scopes` | `main` | BEHIND | CHANGES_REQUESTED | Backend Build & Test |
| [355](https://github.com/humoge7502/q-trust/pull/355) | fix(backend): guard and meter hosted scanner proxy before forwarding (QT-80) | `fix/qt80-hosted-scanner-proxy` | `main` | BEHIND | CHANGES_REQUESTED | none |
| [346](https://github.com/humoge7502/q-trust/pull/346) | fix(backend): separate purpose peppers and stop caching plaintext credentials (QT-90) | `fix/qt90-separate-secrets` | `main` | BEHIND | APPROVED | none |

Mergeability dry-run (`git merge-tree --write-tree origin/main origin/<branch>`):
9 of 10 branches merge cleanly with `origin/main`; only
`fix/qt65-stripe-lifecycle-clean` conflicts, because it is stacked on
`fix/qt99-checkout-idempotency` (#376) which is not merged yet.

---

## 3. Executed baseline test results on `origin/main` (`ac5d884e`)

All runs below were executed in `C:\Users\shubh\Qtrust-m2027` on this host
(Windows, Node v26.15.1, npm 11.21.3, Python 3.12.10, Forge 1.11.0).

| Suite | Command | Result |
|---|---|---|
| Backend (vitest) | `npx vitest run --testTimeout=120000 --hookTimeout=180000` in `backend/` with isolated `QTRUST_EVIDENCE_DB_PATH` / `QTRUST_DATA_DIR` | **137 files passed / 7 skipped (144); 1222 tests passed / 44 skipped (1266); 0 failed** |
| Backend typecheck | `npm run typecheck` (`tsc -p tsconfig.json --noEmit`) | exit 0 (clean) |
| Contracts (Foundry) | `forge test --root contracts` | **249 tests passed, 0 failed, 0 skipped** (22 suites) |
| Inspector (pytest) | `python -m pytest inspector/tests -q` | passed (see TEST_EVIDENCE.md for counts) |
| SDK (pytest, offline subset) | `python -m pytest sdk/tests/test_bundle.py test_bundle_properties.py test_did.py test_ipfs.py test_trust.py test_vc.py` | passed |
| Planner + qtrust_ai (pytest) | `python -m pytest planner/tests qtrust_ai/tests -q` | passed with skips (see TEST_EVIDENCE.md) |
| ML inference service | `python -m pytest services/ml-inference/tests -q` | passed (13 tests) |
| Root governance tests | `python -m pytest tests -q` | 1 Windows-only failure in `tests/test_model_manifest.py` (bash/git CRLF behavior on Windows — see RESIDUAL_RISKS.md) |
| Offline hackathon demo | `python hackathon/demo/build_estate.py` then `python hackathon/demo/run_demo.py` | **FAILED at baseline** with `ModuleNotFoundError: No module named 'web3'` (fixed later — see below) |

### Concrete baseline defects verified by execution

1. **Offline verifier & demo broken without `web3`.** Importing `qtrust.bundle`
   or running `python hackathon/demo/run_demo.py` raised
   `ModuleNotFoundError: No module named 'web3'`, because
   `sdk/qtrust/__init__.py` eagerly imported `QTrustClient` (which imports
   `web3`/`eth_account` at module top level). This contradicts the documented
   offline verification workflow (`python -m qtrust.bundle bundle.json` needs
   only `base58` + `pynacl`).
2. **QT-48 (`#230`) remaining scope confirmed in code.** `syncNormalizedState`
   in `backend/src/services/tenant-normalized-store.ts` iterates
   `allOrgIds = existingOrgIds ∪ snapshotOrgIds` and runs
   `deleteStale` + per-row upserts for every organization on every flush, even
   when only one tenant's data changed.
3. **Open PR #395 (`QT-93`) CI failure reproduced locally** after merging current
   `main` into the branch: `tsc -p tsconfig.test.json --noEmit` fails on
   `tests/qt56-webhook-outbox-review.test.ts:257` and
   `tests/qt59-evidence-anchor-scheduler.test.ts:416,439`; type-aware ESLint
   reports 2 errors (`relayer-guard.ts:492` unbound-method,
   `relayer-queue.ts:368` await-thenable) in code merged from `main` (#378/#354).
4. **Open PR #393 (`QT-83`) CI failure reproduced from GitHub logs**:
   `src/server.ts(39,29)` imports `stopOutboxWorker` which does not exist in
   `services/webhook.js` on current `main`, and `src/server.ts(593,25)` passes
   1 argument where 0 are expected — divergence from the landed QT-56 outbox
   (`#354`).
5. **Open PR #363 (`QT-72`) / #376 (`QT-99`) CI failures reproduced from GitHub
   logs**: `Error: At least one API key scope is required` in
   `qt63-local-dev-mode` / `qt48-bounded-persistence` fixtures, and normalized
   persistence superuser-role rejection in `qt53-audit-normalized-postgres`.
6. **Open PR #397 (`QT-86`) CI failures reproduced from GitHub logs**:
   `qt108-session-family.test.ts` expects 201 but gets 202 (POST member creation
   became invitation 202 flow in QT-86), plus indexer teardown / normalized-role
   errors from merged #378/#373.
7. **Root `tests/test_model_manifest.py` one Windows failure**: on Windows, the
   `bash scripts/verify_models.sh` invocation executes Windows bash / git CRLF
   handling and returns exit 2. Reproduced standalone during this session.

---

## 4. Repository inventory snapshot (at `ac5d884e`)

| Area | Observed |
|---|---|
| Tracked files | 2,218 |
| Contracts | 11 Solidity sources (`AssetRegistry`, `AuditRegistry`, `ComplianceAttestation`, `EvidenceRegistry`, `MigrationRegistry`, `PolicyCommitment`, `QTrustGovernance`, `RevocationAnchor`, `SchemaRegistry`, `TrustAnchorRegistry`, `VendorRegistry`) + interfaces/lib; 24 `.t.sol` test files; Forge reports **249 passing tests** |
| Backend | Fastify 5 TypeScript; 14 route modules (`ai-migration`, `assurance`, `auth`, `billing`, `certify`, `dependencies`, `engine`, `enterprise`, `health`, `read`, `relay`, `scanner`, `webhooks`, `write`); 144 backend test files; migrations `000`–`020` (gaps at 006, 010, 012, 013 are in open PRs #381, #355, #363, #376) |
| Frontend | Next.js 16; app router pages present; node_modules present in main checkout |
| Inspector | `qtrust_inspector` Python package; CycloneDX 1.7 CBOM + SARIF |
| SDK | `qtrust.bundle` offline verifier + client + DID/VC/trust/IPFS |
| Planner | `planner/` PyG GNN + RL; `planner/results/` with `real_cbom_loo_42.json`, `benchmark_v3.json`, etc. |
| ML artifacts | `qtrust_ai/artifacts/eval_dedup_v4.json` (`f1: 0.9205`, `n: 1779`, `tp: 932, fp: 74, fn: 87, tn: 686`), `eval_leakage_audit.json` (v1 overlap 87.63% / v3 92.24%) — matches `reports/mission_3/metric-registry.json` |
| CI workflows | 21 workflows under `.github/workflows/` |

---

## 5. Intermediate work already merged into `main` during this session's window

Before this session began executing its own fixes, `origin/main` advanced
from `36cd6c58` (initial local `main`) to `ac5d884e`. The merged commits
observed include the remediation PRs `#402` (QT-48 partial), `#370` (QT-73),
`#368` (QT-63), `#379` (QT-75), `#378` (QT-59), `#386` (QT-69), `#343` (QT-91),
`#358` (QT-74), `#360` (QT-108), `#382` (QT-100), `#321` (QT-53), `#354` (QT-56),
`#427` (model manifest coverage), `#389` (QT-60), `#418` (QT-57/58/84/102), etc.

---

## 6. Reproduce this baseline

```powershell
git fetch origin
git worktree add --detach C:\Users\shubh\Qtrust-m2027 origin/main
cd C:\Users\shubh\Qtrust-m2027\backend
npm ci
npm run typecheck
npx vitest run --testTimeout=120000 --hookTimeout=180000 --reporter=dot

cd C:\Users\shubh\Qtrust-m2027
& "$HOME\.foundry\bin\forge.exe" test --root contracts

python -m pytest inspector/tests -q
python -m pytest planner/tests qtrust_ai/tests -q
python -m pytest services/ml-inference/tests -q
python hackathon/demo/build_estate.py
python hackathon/demo/run_demo.py
```
