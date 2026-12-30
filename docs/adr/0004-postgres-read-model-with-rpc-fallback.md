# 4. Postgres read model with direct-RPC fallback

## Status

Accepted — 2026-08-24

## Context

The API needs paginated lists, per-org summaries, and latest-audit lookups.
Answering these from JSON-RPC `eth_getLogs` calls is slow, rate-limited, and
cannot express pagination cleanly — but making Postgres mandatory adds a hard
operational dependency for anyone running the stack locally.

## Decision

The blockchain remains the source of truth. A lightweight indexer
(`backend/src/services/indexer.ts`) materializes the four registries' events
into Postgres tables with upsert-on-conflict semantics and per-stream cursors
(`indexer_state`), plus a `processed_blocks` table used for reorg detection:
recent block hashes are re-checked against canonical chain state. The earliest
mismatch in that window becomes the fork point. Rows whose latest event is at
or after the fork are purged, but each row retains its `created_block_number`;
every stream rewinds to the minimum of the fork and the earliest affected
creation block so canonical registration and updates are replayed in order,
including correct ownership. Rows created after upgrade retain the exact
creation block. Existing rows are left with `created_block_number = NULL` by
the migration because their original creation block is not recoverable from
the old schema. If a reorg purge touches any such unknown row, the purge
transaction rolls back, stream cursors stay unchanged, and the indexer
disables itself (readers use direct RPC) until an operator performs a canonical
read-model rebuild. Guessing from the last observed block would under-rewind
the replay and reintroduce the data-loss bug. Dead-letter and retry state at
or after the fork is purged in the same transaction.

Live events wait N confirmations before being applied.
The confirmation depth and historical fan-out cutoff are configurable
(`QTRUST_INDEXER_CONFIRMATION_DEPTH` and `QTRUST_INDEXER_FANOUT_WINDOW`).
Each canonical event claim is durable in `indexer_events`, keyed by the stable
`(txHash, logIndex)` identity, so boundary rescans do not re-notify. Poison
events are retried and then retained in `indexer_dead_letters` with their full
normalized payload instead of freezing the cursor; they emit an error log and
increment `indexer_dead_letters_total`. A successful retry deletes its retry
row, and a reorg purge removes retry/dead-letter state at or after the fork.
While any unresolved retry/dead-letter row exists, indexed query helpers return
no authoritative model and verification falls back to direct RPC reads, so
skipping a poison event cannot make an incomplete read model look current.
All shared indexer mutations (claims, dead letters, read-model rows, cursors
and purges) run under the leader lease fence (QT-58): a stale leader or
follower cannot write.

**Safe-head completeness.** With confirmation depth `D`, the indexer never
applies blocks above `safeHead = head - D`. Its cursor is the next safe block
to scan, so a fully caught-up confirmed index finishes at `cursor = safeHead + 1`,
not `head + 1`. `getIndexerStatus()` therefore reports the observed head, the
safe head, the contiguous complete-through block, and an explicit `complete`
flag/reason. A read model is fresh only when `cursor > safeHead` and no
unresolved failure lies at or before `safeHead`; readiness checks (QT-102)
must compare against the safe head rather than the raw chain head.

Every read service checks Postgres first and falls back to direct RPC reads
when the DB is absent/unavailable — the API degrades in capability (no deep
pagination), not availability.

Consequences:

* Fast dashboards and pagination without indexing infrastructure beyond one
  Postgres container.
* Event-sourced rebuild: dropping all rows and replaying from genesis
  reproduces identical state (see backup-restore drill).
* Reorg safety depends on confirmation depth vs Base's shallow reorgs;
  defaults (12 blocks) chosen accordingly.
* Dual read paths mean two code paths to test; fallback behavior is covered by
  service-level tests.
* Indexer queries run under a configurable PostgreSQL `statement_timeout`, and
  dead letters remain available for operator investigation or replay.
* `indexer_events` and `indexer_dead_letters` are owned by append-only
  migration `018_indexer_dead_letters.sql`; runtime schema bootstrap does not
  create them, and startup fails closed until the migration is applied.
