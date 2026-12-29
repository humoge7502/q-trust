-- Migration 017: cluster-wide indexer leader lease (QT-58 review).
-- Append-only. Applied by the versioned PostgreSQL migration runner (QT-85);
-- initSchema/schema.sql intentionally does not mount it.
--
-- A lease row works through transaction-pooling proxies where session advisory
-- locks do not, expires when the leader disconnects, and fences write
-- transactions with an incrementing epoch.

BEGIN;

CREATE TABLE IF NOT EXISTS indexer_leader_lease (
    lease_name  TEXT PRIMARY KEY,
    holder_id   TEXT NOT NULL,
    lease_epoch BIGINT NOT NULL,
    expires_at  TIMESTAMPTZ NOT NULL,
    updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

COMMIT;
