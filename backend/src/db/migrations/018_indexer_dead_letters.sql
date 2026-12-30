-- Migration 018: QT-84 indexer event claims and poison-event dead letters.
-- Append-only. Applied by the versioned PostgreSQL migration runner (QT-85)
-- or the deployment migration step; schema.sql/initSchema intentionally does
-- not create these tables. Existing volumes must apply this migration before
-- starting the indexer; the indexer fails closed when either table is missing.

BEGIN;

-- Durable identity for each canonical event whose fan-out was claimed.
-- Keyed by the stable (txHash, logIndex) event identity so boundary rescans
-- and transaction-preserving reorgs cannot re-notify, while a genuinely new
-- replacement transaction is treated as a new event.
CREATE TABLE IF NOT EXISTS indexer_events (
    spec_key     TEXT NOT NULL,
    block_hash   TEXT NOT NULL,
    tx_hash      TEXT NOT NULL,
    log_index    BIGINT NOT NULL,
    block_number BIGINT NOT NULL,
    first_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (spec_key, tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS idx_indexer_events_block ON indexer_events (block_number);

-- Poison-event retry state and dead letters. The full normalized log is
-- retained so an operator can investigate or replay a dead-lettered event.
-- A successful retry deletes its row; reorg purge removes rows at/after the
-- fork. Unresolved rows keep the read model marked incomplete.
CREATE TABLE IF NOT EXISTS indexer_dead_letters (
    spec_key     TEXT NOT NULL,
    block_hash   TEXT NOT NULL,
    tx_hash      TEXT NOT NULL,
    log_index    BIGINT NOT NULL,
    block_number BIGINT NOT NULL,
    payload      JSONB NOT NULL,
    error        TEXT NOT NULL,
    attempts     INTEGER NOT NULL DEFAULT 1,
    status       TEXT NOT NULL DEFAULT 'retrying',
    first_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (spec_key, tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS idx_indexer_dead_letters_status
    ON indexer_dead_letters (status, block_number);

COMMIT;
