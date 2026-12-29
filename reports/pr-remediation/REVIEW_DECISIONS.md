# Review Decisions and Disputed Requests

Checkpoint: 2026-12-29.

No reviewer request was dismissed or marked invalid in this pass. The following are architectural/implementation decisions taken while satisfying review requests; they preserve fail-closed behavior and existing ownership constraints.

| Decision | Context | Choice / rationale | Follow-up |
|---|---|---|---|
| D-01 | #343 separate security-event sink could use a new pool or existing lifecycle | Reuse one bounded sink with single worker and drop telemetry; Fastify onClose drains/closes the sink's pool. Reviewer asked for bounded backpressure and shutdown; done. | If event volume grows, expose rates via metrics/log aggregation; queue sizes are module constants today |
| D-02 | #346 pepper migration for tenant keys vs scan labels | Tenant digests can be verified with retired peppers and lazily rehashed because the plaintext key is presented at lookup. Scan labels are stored only as one-way HMACs, so they cannot be rehashed without history plaintext; docs require initializing the dedicated scan pepper to the previous effective value and make future rotation an explicit label-segmentation decision. | Owner must choose initial dedicated values during deploy; never commit them |
| D-03 | #346/#368 production policy outside local development | Strict mode (including staging) requires dedicated purpose peppers; explicit `QTRUST_LOCAL_DEV=1` outside production is the only exemption. Dev placeholders are rejected in strict mode. | Staging and production secret managers must supply both peppers |
| D-04 | #360 absent Redis marker after failed write | An absent marker is not evidence of no revocation. Durable Postgres row is authoritative; verification consults DB when marker is absent and repairs marker. Production store errors fail closed. | Production must have Postgres configured for cross-replica durability; without PG/Redis documented fallback remains single-instance |
| D-05 | #360 membership error classification after family revocation | A removed member's token is family-revoked; mixed gate must still report `membership_revoked`. Added signature/expiry/claims-only check that ignores only family revocation and is used solely to classify missing membership; it never authorizes access. | Keep this helper out of authorization success paths |
| D-06 | #354 write/outbox retry and duplicate delivery | Outbox is at-least-once; stable delivery id remains the receiver dedupe key. Stale claim completion is fenced; timeout is bounded below lease. We end the cycle after scheduling a backoff retry to avoid hot-looping a row against a fake or clock-skewed store. | Monitors should alert dead letters; receivers must dedupe id |
| D-07 | #371 lock expiry vs whole-scan atomicity | Keep per-address lock for planning but make the commit a single fenced Lua script. A stale writer fails before changing anything; a newer writer's plan is preserved. | Quota policy remains per-address; the lock TTL is 5s and the fence is the safety boundary |
| D-08 | #369 readiness granularity | Use read-model-specific stream sets rather than requiring every stream for every query; this preserves availability of assets while correctly rejecting partial group data. Require identical unified cursor blocks and `scan_complete`, chain-specific. | New event streams must be added to `INDEXER_STREAM_KEYS` and readiness tests |
| D-09 | #368 main integration with QT-63/QT-90/#334 | Keep both the bounded operator-session fingerprint cache from #334 and hashed cache keys from QT-90; avoid reverting either security control. Combine local-dev opt-in with purpose peppers. | Future merges must re-run operator-session and qt63 tests |
| D-10 | #358 direct client removal | Removed `config.publicClient`; all reads/writes use `rpc-pool.getPublicClient` so serverless and direct consumers share verified endpoint state. New main `chain-read.ts` was included. | Check future code for `createPublicClient` bypasses |

## Unresolved / disputed items

- No unresolved reviewer dispute has been recorded in this checkpoint. Any inaccessible or unreviewed comments on the remaining open PRs are **pending**, not disputed.
- Owner-only decisions (merges, closures, release/deployment, destructive operations, secret rotation) are in `owner-decisions-required.md`.
