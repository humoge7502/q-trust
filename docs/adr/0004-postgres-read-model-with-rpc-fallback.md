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
recent block hashes are re-checked against canonical chain state, and on a
mismatch rows at/after the fork point are purged and the cursor rewound so
backfill replays them. Live events wait N confirmations before being applied.
The confirmation depth and historical fan-out cutoff are configurable
(`QTRUST_INDEXER_CONFIRMATION_DEPTH` and `QTRUST_INDEXER_FANOUT_WINDOW`).
Each canonical event claim is durable in `indexer_events`, keyed by the stable
`(txHash, logIndex)` identity, so boundary rescans do not re-notify. Poison
events are retried and then retained in `indexer_dead_letters` with their full
normalized payload instead of freezing the cursor; they emit an error log and
increment `indexer_dead_letters_total`.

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
