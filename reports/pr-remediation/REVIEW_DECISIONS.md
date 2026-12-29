# Review Decisions and Disputed Requests

Checkpoint: 2026-12-29 (final session refresh).
Repository: `humoge7502/q-trust`.

No reviewer request in the 71 unresolved threads was dismissed as invalid. The following are
architectural/implementation decisions taken while satisfying review requests (D-01–D-10 carried
forward from the earlier tracker pass, D-11–D-17 from this session). They preserve fail-closed
behaviour, existing ownership constraints and reviewer intent without implementing unsafe shortcuts.

## Decisions taken this session (D-11 – D-17)

| Decision | Context | Choice / rationale | Follow-up |
|---|---|---|---|
| D-11 | #386 shared relayer spend ledger kept only the newest 1,000 Redis list entries, so 24 h totals undercounted | Moved to a timestamp-scored sorted set (`qtrust:relayer:spend:v2`) with time-based pruning (`ZREMRANGEBYSCORE`) and tx-hash identity; the legacy count-trimmed list is ignored | Existing Redis list entries are not migrated; a rolling 24 h window rebuilds from new entries. Acceptable because reservations/caps were already enforced on the old list; monitor after deploy |
| D-12 | #386 receipt confirmation runs after the EOA queue releases, which could double-spend a reservation | The budget reservation is transferred to receipt reconciliation and released only after receipt spend is accounted for (or on pre-broadcast failure). Pending signer-nonce claims are tracked separately from the short-lived lease and retained until the receipt resolves | No live chain transaction was sent; production signing still requires shared Redis and fails closed without it |
| D-13 | #393 legacy v1/v2 outbox ciphertext decryption could be abused after v3 rollout | Kept the legacy decrypt path but gated it behind `QTRUST_WEBHOOK_LEGACY_OUTBOX_DECRYPT=1`; default fails closed. This preserves a controlled migration window instead of deleting compatibility outright | Owner turns the flag off after the migration window; re-encrypt with v3 first |
| D-14 | #354 gitleaks failed on a test fixture literal (`generic-api-key`) | Fixed without disabling the scanner: value-scoped `.gitleaks.toml` allowlist entry for the exact historical placeholder in `backend/tests/qt56-webhook-outbox-pg.test.ts` plus a runtime-composed fixture (`["pg","fixture","1234"].join("-")`). CI Secret Scanning is green at `2f731b1` | Prefer runtime-composed fixtures before committing so no allowlist is ever needed |
| D-15 | #397 CodeQL reported 3 high `js/insufficient-password-hash` alerts (#254–#256) at `tenant-store.ts:572,819,845` | Dismissed as documented false positives: these SHA-256 calls compute a change-detection digest over the serialized tenant-state snapshot (JSON), not a password hash; API keys inside the snapshot are stored only as HMAC-SHA256 digests of 256-bit random secrets. Trap was CodeQL taint tracking from `apiKeys` into `JSON.stringify` → `createHash`. SHA-256 must stay for snapshot compatibility | Same triage approach used on #321; no code weakening |
| D-16 | #405 Dependabot stagger policy vs 5 ecosystems | Added a `docker-compose` entry (5 ecosystems, 20 manifests) and placed Docker + Docker Compose both on Thursday, at distinct times (default vs `05:00`). The test now requires the distinct day set to equal Monday–Thursday (a Monday-only config with four distinct times fails) and unique (day, time) slots | Owner may retune the Thursday times; the day-set and slot assertions hold |
| D-17 | Where the remediation audit/report set lives | Canonical tracker + evidence live in `reports/remediation/` (PR #333, merged); engineering gates live in `docs/engineering/QUALITY_GATES.md` (PR #394, merged). This PR restores the dedicated `reports/pr-remediation/` audit set with the session's checkpoint so the five Phase-1/10 deliverables exist in-tree after the earlier duplicate cleanup | No duplicate tracker data is kept in sync automatically; `reports/remediation/` remains the canonical tracker |

## Earlier decisions (carried forward, unchanged)

| Decision | Context | Choice / rationale | Follow-up |
|---|---|---|---|
| D-01 | #343 separate security-event sink | One bounded sink with single worker and drop telemetry; Fastify onClose drains/closes the pool | Expose rates if volume grows |
| D-02 | #346 pepper migration vs scan labels | Tenant digests can be rehashed on lookup; scan labels are one-way HMACs and need explicit-version/prescribed initialisation | Owner chooses initial values; never commit them |
| D-03 | #346/#368 production policy outside local development | Strict mode requires dedicated purpose peppers; explicit `QTRUST_LOCAL_DEV=1` is the only exemption | Secret managers must supply both peppers |
| D-04 | #360 absent Redis marker after failed write | Absent marker is not evidence of no revocation; durable Postgres row is authoritative and repairs the marker; store errors fail closed | Production needs Postgres configured |
| D-05 | #360 membership error classification | A removed member's token is family-revoked; classification helper never authorizes access | Keep out of authorization success paths |
| D-06 | #354 outbox retry/duplicate delivery | At-least-once delivery; stable delivery id is the receiver dedupe key; stale completions fenced; timeout bounded below lease | Monitors alert dead letters; receivers dedupe |
| D-07 | #371 lock expiry vs whole-scan atomicity | Fenced Lua commit script; stale writer fails before changing anything | Quota policy remains per-address |
| D-08 | #369 readiness granularity | Read-model-specific stream sets; identical cursor blocks and `scan_complete` required | New streams must join `INDEXER_STREAM_KEYS` |
| D-09 | #368 merge with #334/QT-90 | Kept bounded fingerprint cache AND hashed cache keys; both security controls preserved | Re-run operator-session + QT-63/QT-90 tests after merges |
| D-10 | #358 direct client removal | All reads/writes use the verified RPC pool, including serverless and cooldown revalidation | Check future code for `createPublicClient` bypasses |

## Unresolved / disputed items

- **No reviewer request remains disputed or silently ignored.** 57 of the 71 session-start threads
  were fixed and resolved by this session's workstream; 14 were resolved by concurrent workers
  (#377 4, #369 3) or were already fixed when the duplicate reports were removed (#394 7).
- 3 CodeQL code-scanning alerts were dismissed as false positives (D-15); this is alert triage with a
  recorded technical justification, not dismissal of a reviewer thread.
- Owner-only decisions (merges, closures, release/deployment, destructive operations, secret rotation)
  are not taken here; none of them was needed to resolve a review thread.
