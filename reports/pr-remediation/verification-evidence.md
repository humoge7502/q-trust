# Verification Evidence

Checkpoint: 2026-12-29. Evidence is from local runs in the isolated worktrees; no production deployment or CI green claim is made here.

## Commands used

```text
npm --prefix backend test -- tests/<focused files>
npm --prefix backend test                 # full backend suite
npm --prefix backend run typecheck
npm --prefix backend run lint
npm --prefix backend run build
```

Postgres-gated tests were run against disposable `postgres:16-alpine` containers using a local port and `QTRUST_TEST_PG_URL`; each container was removed in `finally`. Gated tests skip when no URL is provided (counts reported separately).

## Verified remediation commits

| PR | Branch | Commit / push evidence | Focused verification | Full suite / checks |
|---:|---|---|---|---|
| #340 | fix/qt105-scan-history-idempotency | `218f11e1b09d4b8839b4ca7dcc2fd9db7da87cba` | operation-id binding + proxy retry tests; focused 8 passed, 1 skipped | full backend 810 passed / 3 skipped; typecheck/lint/build clean |
| #341 | fix/qt68-error-sanitization | `0b86140e01a35a18877c3fdefe1aac131dad2b2c` | qt68 9/9 + sentry 2/2 | typecheck clean, lint 0 errors (11 pre-existing warnings); canonical error-sanitizer retained |
| #345 | fix/qt92-repo-tree-digest | `a63eac95e48796d7deb587e81d09239b7d3c29ea` | qt92 17/17 after budget regression | full backend 66 files, 704 passed / 2 skipped; typecheck/lint/build clean |
| #343 | fix/qt91-durable-security-events | `c252cb5d23312d0d13ed79546c76d00c7163e0cc` | memory/sink tests; q91 PG tests skipped without env | full backend 696 passed / 5 skipped; **PG gated tests 3/3 passed** on disposable Postgres; lint/build clean; gitleaks regex allowlist verified no leaks in fixture temp scan |
| #346 | fix/qt90-separate-secrets | `1cf407f8fa918ad17ec478f10f2d0d3b986a1165` (merge `1be3ecb`) | qt90 + operator-session/security focused 51 passed; qt63/runtime config 9 passed after env update | full backend 88 files, 810 passed / 2 skipped; typecheck/lint/build clean |
| #354 | fix/qt56-webhook-outbox | `be368c4909edca5ef6cf1f01bc55e750efdce56a` (fix `479a4fd`) | issue218 + qt56 focused 25 passed | full backend 90 files, 827 passed / 2 skipped; typecheck/lint/build clean |
| #358 | fix/qt74-contract-rpc-validation | `57f482e8ac274c90c54f1b73ebe9f9ddf62aa376` (merge; fix `7e8ae66`) | qt74 + cert-chain + qt67 + qt106 focused 40 passed | full backend 88 files, 812 passed / 2 skipped; typecheck/lint/build clean |
| #360 | fix/qt108-session-family | `ea8d6624bcdf8c1f5e2515bbecb9f5d836efdd33` (merge `101c152`) | qt108 + qt52 focused 10 passed | full backend 92 passed + 1 skipped (93 files): 837 passed / 3 skipped; **PG revocation store test 1/1** on disposable Postgres; typecheck/lint/build clean |
| #368 | fix/qt63-explicit-local-dev-mode | `1baf68c2a920ba8d05cbf844b7a9b87641fcc58a` | qt63 11 passed; qt63+qt76 14 passed during earlier check | full backend 824 passed / 2 skipped / 1 failed (old security-hardening fixture); fixture updated, security-hardening 9/9 passed afterward. **Full suite not rerun after that test-only change.** |
| #369 | fix/qt102-indexer-readiness | `8fec1fc342377b658e2bfee7e7493275b79f9412` | qt102 + indexer + migration-progress 24 passed | full backend 77 files, 752 passed / 2 skipped; typecheck/lint/build clean |
| #371 | fix/qt103-webhook-redis-durability | `7543444feaae03993331752a2738091847db1143` (fix `a6b850e`) | qt103 5/5 | full backend 91 files, 830 passed / 2 skipped; typecheck/lint/build clean |
| #373 | fix/qt98-normalized-hydration | `03f219d06e1d9ab4d3234dcae6f52756f9cdbec0` (on concurrent `18b8d72`, includes `aec3aa5`/`db44f3d`) | qt98 6 passed / 2 skipped without PG; **8/8 on disposable Postgres** (two-org RLS isolation, pre-005 snapshot upgrade, restricted-role DML-only); buildServer rejects when hydration fails | full backend 95 files, 853 passed / 9 skipped; typecheck clean; lint 0 errors / 11 pre-existing warnings; PR CI mostly green with some jobs still pending when checked |
| #376 | fix/qt99-checkout-idempotency | `31c2e7571708b20ae6ef0a9002223c02203371b7` (latest; prior verified `f7aedddb2368e427323f52aca333c8178496a091`) | without PG: 13 passed / 7 skipped (qt99 snapshot-inbox and postgres-gated files skipped); with `QTRUST_TEST_PG_URL`/`QTRUST_TEST_POSTGRES_URL`: **20/20** across all four qt99 files (checkout idempotency, normalized claims, snapshot+inbox, real PG concurrent replica/fencing) | full backend **97 passed + 2 skipped files (99): 874 passed / 14 skipped** with `--testTimeout=120000 --hookTimeout=180000`; a first run under heavy concurrent load failed 5 files with 26 skipped (qt76 runtime-config passes alone 4/4), so the clean rerun is the reported result; typecheck clean; lint 0 errors / 11 pre-existing warnings |

| #381 | fix/qt64-kms-key-isolation | `2f08b01ca6ca46eb98eaa6d93403441610bf62d6` | KMS focused tests 25 passed / 5 skipped without PG; **PostgreSQL KMS integration 5/5** on disposable Postgres (atomic concurrent allocation/rotation, failed rotation rollback, restart with different master) | full backend 94 passed + 1 skipped files, 861 passed / 7 skipped; typecheck clean; lint 0 errors / 11 pre-existing warnings; CI no pending/failing checks at scan |

| #382 | fix/qt100-atomic-billing-events | `39eb8c5fa02bd6dc1f0b4c09000b8f52304dee0e` | QT-100 focused tests 16 passed / 5 skipped without PG; **PostgreSQL integration 14/14** on disposable Postgres (multi-event rollback/retry, concurrent replicas, DB failure recovery, missing schema fail-closed) | full backend 95 files, 861 passed / 7 skipped; typecheck clean; lint 0 errors / 11 pre-existing warnings; CI no pending/failing checks at scan |

| #377 | fix/qt85-migration-runner | `fb7c4051e01bc567bfe39327ebb3d67bf069821c` | QT-85 unit 2 passed / 5 skipped without PG; **PostgreSQL migration lifecycle 7/7** on disposable Postgres (fresh/pre-existing upgrade, interrupted legacy adoption rollback + restart, missing objects, concurrent runners, partial-schema refusal) | full backend 94 files, 847 passed / 7 skipped; typecheck clean; lint 0 errors / 11 pre-existing warnings; CI no pending/failing checks at scan |

| #379 | fix/qt75-rpc-read-freshness | `f98717d51a5d54c71981c5b5da74b5fd102340d9` | QT-75 read-fanout/freshness + QT-102 indexer readiness + rpc-pool diagnostics **29/29** (reads pinned to head observed before reads, whole-page fail-closed on one lookup error, stale indexer summary rejected and all-RPC pinned to one block, OpenAPI/generated schema/docs alignment) | full backend 95 files, **874 passed / 2 skipped**; typecheck clean; lint 0 errors / 11 pre-existing warnings; CI no failing checks at scan |

| #360 | fix/qt108-session-family | `ae68dafda70517b5f160b7dbc5de03c8ffb45141` | qt108 focused 11 passed / 3 skipped without PG; **14/14 with real Postgres** (restricted-role shared revocation records shared across instances, expiry ignored, stale second replica after failed Redis write and recovery, missing migration 014 fail-closed, migration-owned DDL) | full backend 95 files, 856 passed / 5 skipped; typecheck clean; lint 0 errors / 11 pre-existing warnings; CI no failing checks at scan |

| #363 | fix/qt72-tenant-key-scopes | `9ab2d42dd2b86fc1d6ab8e032fe4e562174d1b24` | qt72 scope/expiry/route/compute/quota focused 7/7; **PostgreSQL normalized-store tests 8/8** on disposable Postgres including migration 012 round-trip, fail-closed before 012, and existing-schema upgrade for a restricted role | full suite first run: 93 files passed + 1 qt87 hook timeout under concurrent load (qt87 alone 8/8; 846 passed / 12 skipped); typecheck clean; lint 0 errors / 11 pre-existing warnings; CI no failing/pending checks |

| #358 | fix/qt74-contract-rpc-validation | `406e4993400c47d5883bdf88cc82266ab7edb8bc` | qt74 contract/RPC + rpc-pool-diagnostics 10/10; qt67 chain-read-failures + certification-chain 30/30 (matching chain accepted, wrong-chain disabled permanently, all-disabled writes rejected, lazy serverless verification, recovered endpoint revalidation without starvation while another healthy) | full backend 94 files, 854 passed / 2 skipped; typecheck clean; lint 0 errors / 11 pre-existing warnings; CI no failing/pending checks |

| #369 | fix/qt102-indexer-readiness | `b3df78ba1d801b5aa3af5deb05c2556971f79498` | qt102 readiness focused **19/19** (all streams/chain/scan/cursor, stale cursor after head advance, catch-up freshness recovery, unavailable head, missing schema/cursor, partial RPC fails closed); migration 009 upgrade on real PG: 2 idempotent runs exit 0, old rows chain_id=0/scan_complete=false (unready) | full backend 94 files, 865 passed / 2 skipped; typecheck clean; lint 0 errors / 11 pre-existing warnings; CI no failing checks at scan |

| #368 | fix/qt63-explicit-local-dev-mode | `4f1568d4e0ef82f8e6e790d9ba6dc08e870ff4d4` | qt63 local-dev-mode + security-hardening focused **21/21** (explicit QTRUST_LOCAL_DEV opt-in, strict mode rejects dev secrets/short peppers, strict staging without Redis shared sessions fail closed, explicit local demo startup); full backend 95 files, **864 passed / 2 skipped** | typecheck clean; lint 0 errors / 11 pre-existing warnings; no failing/pending checks at scan; mergeable but BEHIND main, combined stack with #381 not verified |

## Additional prior evidence (handoff)

Earlier fixed commits in the mission trail include #303 `bc6e839`, #321 `3d3077b`, #338 `a4556ee`, #339 `a3c98b9`, #344 `f417ed0`, #349 `981a450`, #367 `3af6837`. These were not rerun in this report checkpoint; see the session progress note for their earlier local results.

## Not verified / limitations

- This pass did not inspect or re-run every pending open PR (see `MASTER_PR_AUDIT.md`).
- CI status on GitHub was not treated as green merely because local suites pass; reviewer re-review and branch-protection checks remain pending.
- Full suite for #368 was not rerun after updating the one stale test fixture; focused security-hardening passed.
- Local full-suite timings can be affected by concurrent agents; transient timeouts are not reported as passes unless the affected file was rerun successfully.
- No production deployment, production secret change, or external testnet transaction was performed.
- Reports updated later on 2026-12-29 after a concurrent agent pushed QT-98/QT-99 integration commits; statuses for those branches reflect the exact heads listed above. Other PR branches continued to advance concurrently.
