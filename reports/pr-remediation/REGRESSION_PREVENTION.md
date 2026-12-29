# Regression Prevention

Checkpoint: 2026-12-29.

## Mistakes discovered

| Area | Defect found by review / verification | Root cause | Why previous checks missed it | Safeguard / test introduced |
|---|---|---|---|---|
| Archive digest (#345) | Whole-archive `gunzipSync` and compressed-only cap allowed expansion/CPU exhaustion; duplicate/malformed entries not rejected; digest contract omitted modes/symlinks/root semantics | Convenience synchronous parsing in API process; contract documented only loosely | Happy-path small archives and metadata-insensitivity tests | Streaming incremental gzip/tar parser with byte/file/entry budgets; checksum/magic/numeric/PAX/duplicate/traversal checks; tests for oversized declared/actual expansion, modes, symlinks, root rename, malformed/truncated entries |
| Security event durability (#343) | Unbounded awaited DB writes per refusal; separate pool had no shutdown; retention not deterministic | No bounded queue/lifecycle design; retention SQL used non-unique timestamp watermark | Memory-only tests and small event volumes | Bounded single-worker sink with drop telemetry; Fastify onClose drain/close; deterministic `(created_at,id)` retention; real-PG lifecycle tests |
| Error telemetry (#341) | Custom `name`/`code` copied verbatim could leak configured secrets and oversized fields | Sanitizer focused on message/stack | Existing tests only planted secrets in message | Redact+bound name/code/message/stack; tests with configured key in custom fields and huge payloads |
| Outbox leases (#354) | Batch lease could expire while sequential delivery ran; pool closed before active worker finished | Fixed TTL assumed whole batch; stop function was fire-and-forget | Concurrency test covered only two workers before expiry | Per-row unique claim token, 20s delivery timeout under 30s lease, fenced finalization, awaited active worker promise; expired-lease multi-worker test |
| Webhook Redis mutations (#371) | Lock expired during unbounded SCAN/SMEMBERS; old writer could commit stale plan | Lock only guarded planning, not commit; MULTI had no ownership check | Tests only concurrent same-time upserts, no lease expiry pause | Fenced Lua script verifies token and applies SREM/SADD atomically; paused beyond-lease/competing-writer test; fenced commit returns 503 on lost lock |
| RPC chain validation (#358) | Writes fell back to endpoints[0]; direct `publicClient` bypassed pool; serverless had no verification; transport-failed endpoints became eligible after cooldown without revalidation | Pool state was not authoritative and only standalone startup checked chain | Tests only matching vs mismatched initial check | Central verified state + lazy ensure before every read/write + write rejection + serverless + cooldown revalidation tests; all consumers use pooled client |
| Family revocation (#360) | Absent Redis marker treated as not revoked after failed write; stale replica accepted revoked family | Redis set was best-effort; verification only checked marker | Tests had Redis always successful/ready | Durable Postgres family revocation with expiry; verification consults DB on absent marker and repairs Redis; real-PG + failed-write/recovery second-instance tests |
| Pepper rollout (#346/#368) | Setting new dedicated peppers would silently invalidate existing tenant keys / change scan labels; strict-mode and local-dev policies could diverge | Pepper fallback/jwt derivation and local-dev logic lived in separate services | Tests used fresh stores and single env mode | Legacy tenant pepper fallback + lazy rehash + rotation tests; documented scan-label initialization; strict vs explicit local-dev tests; merged main and preserved #334 cache bounds |
| Indexer readiness (#369) | Any `indexer_state` row made exhausted/partial read model authoritative, returning empty chain data | Readiness used existence rather than stream completeness | Tests only cursor present vs absent with mocks | Per-stream required sets, chain_id, scan_complete, uniform cursor; fallback RPC tests for missing stream/wrong chain/incomplete scan/disagreeing cursors |
| Scan-history idempotency (#340) | Caller-supplied operation id was the sole namespace; different principals could coalesce scans | Namespace derived from header only | Single-principal tests | Principal/method/path-scoped digest; auth before derivation; proxy UUID replacement; cross-principal and retry tests |
| Test-fixture drift (#346/#368) | New required peppers caused old production fixtures (qt76, security-hardening) to fail at boot/config check | Fixtures encoded old minimum secret set | Tests were static env fixtures | Update fixtures to provide new required secrets while preserving strict assertions; honest report that #368 full suite was not rerun after final test-only change |
| Reviewer overlap (#334/#346) | Concurrent #334 cache bounds were nearly lost in merge conflict; had to preserve both protections | Same file changed by overlapping PRs | Branches independently green | Merge conflict resolution preserves both; re-ran operator-session + QT-63/QT-90 tests on combined trees |

## Tests introduced / strengthened

- QT-92: malformed/truncated/duplicate/modes/symlinks/root/PAX/budget/redirect tests (17 focused cases).
- QT-91: bounded sink drop/drain tests; gated real-Postgres lifecycle + retention tests; redaction SSRF/Sentry tests remain.
- QT-90: migration/rehash and rotation tests; scan-label continuity test; legacy store upgrade.
- QT-56: issue218 fake DB updated to claim-token fencing; multi-worker expired-lease regression.
- QT-74: lazy serverless verification, all-disabled write rejection, transport-failure→wrong-chain revalidation, merged chain-read tests.
- QT-108: durable revocation store + failed Redis write/recovery/stale second instance; membership_revoked classification on mixed gate.
- QT-103: expired lease / fenced commit / paused mutation competitor test.
- QT-102: missing stream, wrong chain, incomplete scan, disagreeing cursor readiness tests.
- QT-63: strict staging without Redis and explicit local demo startup tests; scan pepper strict/local tests.

## Workflow improvements

1. Always `git fetch origin` before merge/push and verify the remote head/ancestry; other agents can push/merge concurrently.
2. For overlapping PRs, merge current `main` into the branch, resolve conflicts semantically, then rerun focused **and** full backend suites; update stale security fixtures rather than weakening checks.
3. Run disposable Postgres tests explicitly for new SQL/DDL; report skipped gated tests separately.
4. Inspect full review bodies, inline comments and later replies; never mark a thread resolved just to appear green.
5. Keep task-local evidence/log paths outside tracked code (`.audit-tmp/`) and record commit/test evidence in these reports.
6. Before push verify no secret material, no unrelated changes, correct source branch, and no accidental force-push.

## Remaining risks

- 20 open PRs are still pending audit/remediation (including KMS isolation, billing inbox atomicity, relayer budget/nonce, evidence bounds, docs tracker, dependency advisory). Do not infer they are complete.
- Several fixed PRs are behind or conflicting with newer main; they need merge + CI rerun before integration.
- Production configuration/migration verification is an owner action; local tests do not prove production deployment.
- Reviewers may still request changes; a pushed fix is not owner approval.

## Additional findings after the first checkpoint (2026-12-29)

- **QT-98 fail-open startup path**: `buildServer()` caught `tenantStore.hydrateFromPostgres()` errors and continued with an empty in-memory store. The store itself failed closed on an unsafe RLS role, but the server entry point swallowed the error; tests had exercised the store helpers directly and did not cover startup. Fixed in `03f219d` by propagating the error, with a regression test that spies on `tenantStore.hydrateFromPostgres()` and asserts `buildServer()` rejects. Lesson: fail-closed logic must be verified at every caller/entry point, not only inside the service method.
- **QT-99 verification drift**: verification at `f7aeddd` proved the authoritative checkout claim and real-PostgreSQL concurrency/fencing tests; another agent subsequently advanced the branch to `31c2e75` integrating QT-100. Evidence must always name the exact head SHA and must not be generalized to later commits without rerunning.
- **Shared test artifact contamination**: a full backend run failed `hackathon-features` because the shared `C:\var\lib\qtrust\evidence_chain.jsonl` file was corrupt from earlier/concurrent runs; the file passed with an isolated `QTRUST_EVIDENCE_DB_PATH`. This is an environment test-isolation hazard, not a code regression, and was not "fixed" by editing production code.
- **gitleaks history**: once a fixture literal is committed, fixing only the tip does not clear branch-range scanning; #401 used a value-scoped allowlist for the exact historical placeholder. Prefer runtime-composed fixtures before committing so no allowlist is needed.
