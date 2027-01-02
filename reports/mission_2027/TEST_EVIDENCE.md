# Q-Trust — Test Evidence (Mission 2027)

**Date:** 2027-01-02
**Environments used:**
- Worktree `C:\Users\shubh\Qtrust-m2027` (detached at `origin/main` = `ac5d884e`)
- Worktree `C:\Users\shubh\Qtrust-m2027-wt395` (merge of `ac5d884e` into `fix/qt93-tooling`)
- Worktree `C:\Users\shubh\Qtrust-m2027-wt393` (merge of `ac5d884e` into `fix/qt83-webhook-hardening`)
- Host: Windows, PowerShell; Node v26.15.1, npm 11.21.3, Python 3.12.10, Forge 1.11.0 (`~\.foundry\bin\forge.exe`)

> No test below is reported as passing unless the exact command was executed
> in this session. Where a suite was skipped or failed, the limitation is stated.

---

## 1. `origin/main` (`ac5d884e`) — full available suites

| Suite | Exact command | Result |
|---|---|---|
| Backend full vitest | `cd backend; npx vitest run --testTimeout=120000 --hookTimeout=180000 --reporter=dot` (isolated `QTRUST_EVIDENCE_DB_PATH`, `QTRUST_DATA_DIR`) | **137 files passed, 7 skipped (144 total); 1222 tests passed, 44 skipped (1266 total); 0 failed; exit 0** |
| Backend typecheck | `cd backend; npm run typecheck` | **exit 0** |
| Contracts (Foundry) | `& "$HOME\.foundry\bin\forge.exe" test --root contracts` | **249 passed, 0 failed, 0 skipped (22 suites); exit 0** (includes invariant suites; `ManifestBindingInvariantTest` 1000 runs × 100k calls, 0 reverts) |
| Inspector pytest | `python -m pytest inspector/tests -q --tb=short` | **passed** (some skips = optional torch/ML deps absent; see completion line in run log) |
| Planner + qtrust_ai | `python -m pytest planner/tests qtrust_ai/tests -q --tb=short` | **passed with skips** (torch absent) |
| ML inference service | `python -m pytest services/ml-inference/tests -q --tb=short` | **13 passed** |
| Root governance tests | `python -m pytest tests -q --tb=short` | **1 failed + 1 teardown error**: `tests/test_model_manifest.py::ModelManifestTests::test_verification_rejects_changed_bytes_and_update_recovers` — `bash scripts/verify_models.sh` exited 2 on Windows (git CRLF warning); remaining tests pass |
| SDK offline subset (on main) | `cd sdk; python -m pytest tests/test_bundle.py tests/test_bundle_properties.py tests/test_did.py tests/test_ipfs.py tests/test_trust.py tests/test_vc.py -q` | **passed** (85 tests) |
| SDK full (on main) | `cd sdk; python -m pytest tests -q` | **collection error**: `test_client.py`, `test_properties.py`, `test_readme_contract.py` import `QTrustClient` → need `web3` not installed in host env |
| Offline hackathon demo (on main) | `python hackathon/demo/build_estate.py; python hackathon/demo/run_demo.py` | **FAILED at baseline**: `ModuleNotFoundError: No module named 'web3'` |

---

## 2. Branch `fix/sdk-offline-verifier` (commit `0447ce95`)

Files changed: `sdk/qtrust/__init__.py`, `sdk/tests/test_bundle.py`.

| Check | Exact command | Result |
|---|---|---|
| Ruff | `ruff check sdk/` (from repo root) | **All checks passed! exit 0** |
| Bundle tests incl. new regression | `cd sdk; python -m pytest tests/test_bundle.py -q --tb=short` | **13 passed** (was 12; new `test_offline_verifier_does_not_require_web3` blocks `web3` import in subprocess and verifies fixture at fixed date) |
| Offline SDK subset | `cd sdk; python -m pytest tests/test_bundle_properties.py tests/test_did.py tests/test_ipfs.py tests/test_trust.py tests/test_vc.py -q` | **passed** |
| Offline demo | `python hackathon/demo/build_estate.py; python hackathon/demo/run_demo.py` | **exit 0**: 20 assets, 20 critical, 21 evidence leaves, verdict `AT_RISK`; all 5 checks PASS; tamper test → `valid=False` (`digest mismatch — bundle contents were modified`) |
| Offline CLI verifier | `cd sdk; python -m qtrust.bundle ..\hackathon\demo\out\bundle.json` | **exit 0**, `valid: true`, all checks true, `chain_anchor: skipped` |

*Note:* a harmless `RuntimeWarning: 'qtrust.bundle' found in sys.modules ...` is
emitted by Python because `qtrust/__init__.py` re-exports `bundle` symbols
(pre-existing behavior, unchanged).

---

## 3. Branch `fix/qt48-scoped-normalized-sync` (commit `24b0bf5c`)

Files changed: `backend/src/services/tenant-normalized-store.ts`,
`backend/src/services/tenant-store.ts`, `backend/tests/tenant-normalized-store.test.ts`.

| Check | Exact command | Result |
|---|---|---|
| Backend typecheck | `cd backend; npm run typecheck` | **exit 0** |
| ESLint touched files | `npx eslint src/services/tenant-normalized-store.ts src/services/tenant-store.ts tests/tenant-normalized-store.test.ts` | **exit 0** |
| Scoped + QT-48 tests | `npx vitest run tests/tenant-normalized-store.test.ts tests/qt48-bounded-persistence.test.ts --reporter=dot` | **2 files passed; 26 tests passed** (4 new scoped tests) |
| Related tenant suites | `npx vitest run tests/tenant-normalized-store.test.ts tests/qt48-bounded-persistence.test.ts tests/qt98-normalized-hydration.test.ts tests/qt47-durable-writes.test.ts tests/qt49-last-owner-invariant.test.ts --reporter=dot` | **5 files passed; 44 passed, 2 skipped (46)** |
| Postgres-gated test (local) | `npx vitest run tests/qt48-postgres-bounded-persistence.test.ts` | **1 file skipped, 3 tests skipped** (no `QTRUST_TEST_PG_URL` in host env) |

---

## 4. PR #395 merged tree (`C:\Users\shubh\Qtrust-m2027-wt395`) — repair verification

Commands on merge of `origin/main` into `origin/fix/qt93-tooling`:

| Check | Before repair | After repair |
|---|---|---|
| `npm run typecheck` (`tsconfig.json` + `tsconfig.test.json`) | **exit 2** — 3 errors: `qt56-webhook-outbox-review.test.ts(257,26)` TS2769; `qt59-evidence-anchor-scheduler.test.ts(416,52)` & `(439,52)` TS2322 | **exit 0** |
| `npm run lint` | **2 errors** (`relayer-guard.ts:492` unbound-method, `relayer-queue.ts:368` await-thenable); 290 warnings vs baseline 279 | **0 errors**; warnings 282 vs baseline 279 (4 net-new: no-base-to-string +1, no-unsafe-return +1, require-await +4; pending final cleanup) |
| Focused tests | n/a | `npx vitest run tests/qt56-webhook-outbox-review.test.ts tests/qt59-evidence-anchor-scheduler.test.ts tests/relayer-queue.test.ts` → **18 passed** (2 files reported, 18 tests) |

Fixes applied on wt395 (not yet committed/pushed):
1. `tests/qt56-webhook-outbox-review.test.ts:257` — call `registerWebhookRoutes(app, null)` directly instead of `app.register(registerWebhookRoutes, null)`.
2. `tests/qt59-evidence-anchor-scheduler.test.ts:416,439` — `new Promise<1 | 0>(...)` matching `redis.client.eval` mock return type.
3. `src/services/relayer-guard.ts:492` — replace unbound method truthiness checks with `typeof ... === "function"`.
4. `src/services/relayer-queue.ts` — hold renewal promise in `renewalState: { inFlight: Promise<void> | null }` to avoid TS null narrowing on `await-thenable`.
5. `src/services/evidence-anchor.ts` — typed error narrowing, explicit `evidenceRoot` type, `renew: () => Promise.resolve(true)`, `rawIds` array guard.
6. `src/services/attestation.ts:284,328` — `() => Promise.resolve()` default instead of `async () => undefined`.
7. `src/server.ts:558` — `await registerScannerRoutes(server)`; line 600 removed unnecessary non-null assertion.

---

## 5. PR #393 merged tree (`C:\Users\shubh\Qtrust-m2027-wt393`)

| Check | Result |
|---|---|
| `git merge origin/main` | exit 0 (clean tree merge) |
| `npm run typecheck` | **exit 2** — `src/server.ts(40,29)` TS2724 `stopOutboxWorker` not exported by `services/webhook.js`; `src/server.ts(604,25)` TS2554 expected 0 arguments, got 1 |
| Root cause | branch's `webhook.ts` predates main's QT-56 outbox (`#354`) and its earlier conflict resolution dropped main's `stopOutboxWorker`, `refreshDeliveryBody`, `listDeadLetters`, `signWebhookBody` and `startOutboxWorker(options)` |

---

## 6. Not executed / skipped this session

- **Playwright e2e** (requires running Next.js app + browsers; `frontend/node_modules` exists only in main checkout, not in audit worktree).
- **Full frontend vitest / build** (not installed in `Qtrust-m2027`).
- **PostgreSQL / Redis integration tests** (no running PG/Redis service in this host env — 44 tests skipped in backend suite: `QTRUST_TEST_PG_URL`/`QTRUST_TEST_POSTGRES_URL` gated).
- **Slither / Halmos / Semgrep / CodeQL / Trivy** (not run locally; CI workflows exist).
- **Hugging Face / network checks** (not run; offline focus).
- **Base Sepolia transactions** (not executed; requires funded relayer key + owner authorization).
- **`sdk/tests/test_client.py`, `test_properties.py`, `test_readme_contract.py`** (require `web3`).
