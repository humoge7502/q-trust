# Q-Trust — Performance Report (Mission 2027)

**Date:** 2027-01-02. This report does **not** invent numbers: no live
load benchmark was executed in this session. It records verified structural
performance changes and cites existing measured artifacts.

## 1. Change measured this session: QT-48 scoped normalized sync

**Before (at `ac5d884e`):** `syncNormalizedState` iterated every org in
`existingOrgIds ∪ snapshotOrgIds` and ran `DELETE ... WHERE org_id = $1 AND NOT (id = ANY($2))`
plus per-row `INSERT ... ON CONFLICT` for `projects`, `crypto_assets`,
`tenant_api_keys`, `enterprise_audit_logs`, `usage_records`, `subscriptions`,
`enterprise_refresh_tokens` on **every dirty flush**. Work per flush was
`O(total_orgs × rows_per_org)` — linear in total customer count.

**After (branch `fix/qt48-scoped-normalized-sync`):** `computeNormalizedSyncScope`
runs a pure in-memory diff over org-scoped arrays/maps (`apiKeys`, `projects`,
`assets`, `usageRecords`, `refreshTokens`, `auditLogsByOrg`,
`subscriptionsByOrg`) and returns only changed `orgId`s (or `null` if global
tables `orgs`/`users`/`memberships` changed or no prior snapshot exists).
`syncNormalizedState` then sets the RLS GUC and writes only those orgs.
Per-flush normalized work is now `O(rows_of_changed_org)` for tenant-scoped writes.

- Verification: `backend/tests/tenant-normalized-store.test.ts` proves org A
  mutation does not set GUC for org B and never writes org B's `p-b`/`a-b` ids.
- No timing benchmark was run because it would be host-bound and not
  reproducible here; the algorithmic complexity shift is proven by unit test.

## 2. Existing measured artifacts (not re-run)

| Metric | Value | Source |
|---|---|---|
| API throughput (anvil, 100 VUs) | 147.8 req/s, p95 11.3 ms | `docs/PERFORMANCE.md` (historical, not re-run) |
| Planner `/plan` latency | p50 28–123 ms, p95 43–337 ms @ 50–2000 assets | `docs/PERFORMANCE.md` (historical) |
| Frontend LCP/CLS budget | LCP ≤ 1500 ms (`QTRUST_CWV_LCP_BUDGET_MS`), CLS ≤ 0.1 | `PROJECT_SCORECARD.md` (Playwright gate; not run this session) |
| Offline demo wall time | completes in ~4s on the estate | `README.md`; observed exit 0 in this session |

## 3. Structural performance facts observed

- `TenantStore.flush()` still skips all serialization when `!this.dirty` and no
  pending billing webhook batch (`persistenceMetrics().cleanFlushesSkipped`).
- QT-48 earlier merged work (#402, commit `22090793`) already added: digest-indexed
  `lookupTenantApiKey` (O(1)), coalesced usage counters, refresh-token indexes and
  pruning, incremental audit-chain verification.
- QT-71 bounded KMS key version resolution; QT-61 compute offloading is in open PR #387.

## 4. Not measured this session

- No k6/autocannon load test, no memory profiling, no Docker startup/restart
  drill, no p50/p95/p99 capture on a production-like stack. Reported honestly
  as **not executed**.
