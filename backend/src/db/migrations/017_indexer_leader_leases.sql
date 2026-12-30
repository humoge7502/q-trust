-- Migration 017: indexer leader lease and processed-block state (QT-58 review).
-- Append-only. Applied by the versioned PostgreSQL migration runner (QT-85);
-- initSchema/schema.sql intentionally neither executes nor mounts it.
--
-- A lease row works through transaction-pooling proxies where session advisory
-- locks do not, expires when the leader disconnects, and fences write
-- transactions with an incrementing epoch. processed_blocks records the block
-- hashes used to detect and rewind chain reorganizations under that fence.
--
-- Existing deployments already have processed_blocks from the frozen baseline;
-- the idempotent statements below preserve their rows. The #369 readiness
-- cursor columns and #392 reorg-reconstruction columns stay in their own
-- numbered migrations and must be reconciled after those branches land.

BEGIN;

CREATE TABLE IF NOT EXISTS processed_blocks (
    block_number BIGINT PRIMARY KEY,
    block_hash   TEXT NOT NULL,
    first_seen   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- QT-19: the old idx_processed_blocks_number duplicated the PK index.
DROP INDEX IF EXISTS idx_processed_blocks_number;

CREATE TABLE IF NOT EXISTS indexer_leader_lease (
    lease_name  TEXT PRIMARY KEY,
    holder_id   TEXT NOT NULL,
    lease_epoch BIGINT NOT NULL,
    expires_at  TIMESTAMPTZ NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;
