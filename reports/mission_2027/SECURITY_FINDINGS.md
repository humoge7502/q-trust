# Q-Trust — Security Findings (Mission 2027)

**Baseline:** `origin/main` @ `ac5d884e` (2027-01-02)
**Scope audited this session:** SDK (`sdk/`), backend services touched by the
two executed fixes and the open PR failure triage, offline demo/verifier,
root governance checks. The full 63-finding `#227` audit status is tracked in
`ISSUE_PR_INVENTORY.md` and `reports/remediation/MASTER_REMEDIATION_TRACKER.md`.

---

## 1. Findings newly verified / remediated this session

### SEC-M27-01 — Offline verifier & demo hard-dependent on `web3` (High availability/integrity of P2 public verification)

- **Where:** `sdk/qtrust/__init__.py` (eager `from .client import QTrustClient`)
  and `sdk/qtrust/client.py:25-27` (top-level `from web3 import Web3`, etc.).
- **Reproduction (executed):**
  ```powershell
  set-location C:\Users\shubh\Qtrust-m2027
  python hackathon/demo/build_estate.py     # succeeds
  python hackathon/demo/run_demo.py         # FAILS: ModuleNotFoundError: No module named 'web3'
  cd sdk; python -m qtrust.bundle ..\hackathon\demo\out\bundle.json   # FAILS: No module named 'web3'
  ```
- **Impact:** The documented "independent public verification" and offline
  DeFy'27 demo could not execute on any host with only the documented
  verifier dependencies (`base58`, `pynacl`, `pydantic`, `rich`). Any HTTPS
  verifier service or judge laptop without the full chain toolchain would fail.
- **Remediation (branch `fix/sdk-offline-verifier`, commit `0447ce95`):**
  PEP 562 module `__getattr__` lazily imports `QTrustClient` only when accessed;
  `qtrust.QTrustClient` still returns the class (and raises the original
  `ImportError` if `web3` is absent). `__all__` unchanged.
- **Regression test:** `sdk/tests/test_bundle.py::test_offline_verifier_does_not_require_web3`
  — spawns a subprocess that blocks `web3`/`web3.*` imports and calls
  `verify_bundle_file` on the committed fixture at the fixture's reference
  timestamp (`2026-10-24T12:00:00Z`), asserting `result.valid`.
- **Verification:** `pytest sdk/tests/test_bundle.py` 13/13 passed;
  `ruff check sdk/` all checks passed; `python hackathon/demo/run_demo.py`
  exit 0 (tamper test detects 1-field change); `python -m qtrust.bundle
  ..\hackathon\demo\out\bundle.json` exit 0 with all 5 checks true.

### SEC-M27-02 — Unscoped normalized tenant rewrite on every dirty flush (QT-48 / #230 remaining; Denial-of-Service / isolation correctness)

- **Where:** `backend/src/services/tenant-normalized-store.ts::syncNormalizedState`
  iterated `allOrgIds = existingOrgIds ∪ snapshotOrgIds` and executed
  `DELETE ... WHERE org_id = ... AND NOT (id = ANY(...))` + per-row upserts for
  **every** organization on any state change (`flush()` in `tenant-store.ts`).
- **Impact:** DB writes and lock hold time scaled with total customer count on
  every dirty write — tenant A's activity mutated/rewrote tenant B's normalized
  rows in the same transaction, violating bounded per-tenant operations.
- **Remediation (branch `fix/qt48-scoped-normalized-sync`, commit `24b0bf5c`):**
  - Added `computeNormalizedSyncScope(prev, next)`: diffs the prior committed
    snapshot against the new state by org-scoped tables
    (`apiKeys`, `projects`, `assets`, `usageRecords`, `refreshTokens`,
    `auditLogsByOrg`, `subscriptionsByOrg`). Returns a scoped org-id set when
    only org-scoped tables changed; returns `null` (full sync) when global
    tables (`orgs`, `users`, `memberships`) changed or no prior snapshot exists.
  - `syncNormalizedState(client, state, scope?)` honors a scoped scope by
    skipping global upserts/deletes and limiting `setOrgGuc` + writes to the
    changed org IDs.
  - `TenantStore.flush()` computes the scope from `committedSnapshot` and
    passes it into `syncNormalizedState`.
- **Regression tests (4 new in `backend/tests/tenant-normalized-store.test.ts`):**
  single-org asset change → only org A in scope; global user change → full sync;
  null prev → full sync; scoped sync sets GUC only for org A, skips
  organizations/users/memberships inserts, never writes org B ids.
- **Verification:** `npm run typecheck` exit 0; eslint on touched files exit 0;
  `vitest run tenant-normalized-store.test.ts qt48-bounded-persistence.test.ts`
  26/26 passed; 5 related tenant suites 44 passed / 2 skipped.
- **Residual:** `tenant-state-snapshots` row still contains the full JSONB
  snapshot (the snapshot contract itself) — the normalized RLS mirror is now
  scoped, but a full per-entity repository rewrite remains future work noted in
  #230.

---

## 2. Security-relevant defects found in open PRs (diagnosed this session, not yet merged)

| ID | PR / Issue | Finding | Evidence |
|---|---|---|---|
| SEC-M27-03 | #393 (QT-83) | **Conflict-resolution regression:** commit `cb6e0d0f` ("resolve merge conflicts with main") kept the branch's pre-QT-56 `webhook.ts`, dropping main's `stopOutboxWorker`, `refreshDeliveryBody`, `listDeadLetters`, `signWebhookBody`, and `startOutboxWorker({resetStopping})`. `server.ts` on the branch still calls `stopOutboxWorker` → TS2724 + TS2554. Merging without repair would regress webhook outbox leasing/restart semantics. | `git show HEAD:backend/src/services/webhook.ts` vs `origin/main`; function diff and `tsc` errors reproduced in `C:\Users\shubh\Qtrust-m2027-wt393` |
| SEC-M27-04 | #363 (QT-72) | Scope validation `At least one API key scope is required` conflicts with existing fixtures in `qt48-bounded-persistence` / `qt63-local-dev-mode` that create keys with empty scopes. | CI log job 165010935242 |
| SEC-M27-05 | #376 (QT-99) | Gated `qt53-audit-normalized-postgres` uses superuser DB role, rejected by QT-98's restricted-role guard (`Normalized tenant persistence requires a non-superuser database role without BYPASSRLS`). | CI log job 165011632619 |
| SEC-M27-06 | #397 (QT-86) | Gated `qt108-session-family.test.ts` expects 201 from POST members but QT-86 made member creation an invitation 202 flow; CodeQL failure. | CI log job 165010174278 + live check status |
| SEC-M27-05b | #395 (QT-93) | Type-aware lint on merged main exposed 2 real code errors (`unbound-method`, `await-thenable`) in `relayer-guard.ts` / `relayer-queue.ts` and 11 new warnings from #378 files. Fixed 2 errors + 9 warnings locally in `Qtrust-m2027-wt395`. | `npx eslint -f json`, `npm run typecheck` |

---

## 3. Security posture on `ac5d884e` — verified invariants

1. **Verifier fail-closed (AGENTS.md invariant 4):** `sdk/qtrust/bundle.py`
   `verify_bundle()` returns `valid=True` only when structure ∧ digest ∧ merkle ∧
   signature ∧ validity all hold; expired bundles set `expired=True`, tampered
   evidence yields `evidence record tampered: ...`. Verified by 13 passing tests.
2. **Blockchain/contract tests:** `forge test --root contracts` 249/249 passed,
   including invariant suites (e.g. `ManifestBindingInvariantTest` 1000 runs ×
   100k calls, 0 reverts).
3. **Secrets:** no `.env` or private keys were read, printed, or committed this
   session. Reminder from AGENTS.md: `QTRUST_DEPLOYER_PRIVATE_KEY` env only.
4. **No direct pushes to `main`, no force-push, no history rewrite, no branch
   deletion, no CI weakening, no PR merged without owner approval.**

---

## 4. Threat-model crosswalk for the two new fixes

| STRIDE / OWASP ASVS | SEC-M27-01 (SDK offline verifier) | SEC-M27-02 (QT-48 scoped sync) |
|---|---|---|
| Tampering / Integrity | Lazy import changes no crypto path; canonical JSON, Merkle root, Ed25519 verify unchanged; regression test blocks `web3` to prove no coupling | Org-scoped writes still inside the single `pg_advisory_xact_lock` transaction with snapshot version check; unchanged auth checks |
| Denial of Service | Removes heavyweight `web3` import from offline verifier startup | Bounds per-flush normalized writes to changed orgs only (no O(total customers) rewrite) |
| Information disclosure | No credentials touched; verifier works fully offline | Tenant B rows are never touched during tenant A flush (explicit org predicate preserved) |
| Elevation of privilege | — | `setOrgGuc` applied only per scoped org; `assertRestrictedDatabaseRole` / `normalizedSchemaPresent` guards unchanged |
| Spoofing | Pinned `trust_anchor_did` behavior unchanged | — |

---

## 5. Supply chain / dependency snapshot (observed, not re-run in full)

- Backend `npm ci` during this session installed 495 packages, reported
  `3 moderate severity vulnerabilities` (informational; CI `npm audit
  --audit-level=high` is the enforced gate).
- CI required contexts include Slither, Semgrep, CodeQL (js/ts + python),
  npm/pip audit, gitleaks, dev-key-guard, PQC scan, model manifest check.
- No dependency versions were changed in this session.
