-- Migration 009: per-stream indexer readiness (QT-102 review).
-- Append-only. Applied by the versioned PostgreSQL migration runner (QT-85);
-- initSchema/schema.sql intentionally does not mount it.
--
-- Existing rows intentionally keep the fail-closed defaults: chain_id = 0 and
-- scan_complete = FALSE. They remain non-authoritative until the indexer has
-- re-scanned the selected chain through its current head, so readers fall back
-- to direct RPC instead of trusting a legacy cursor.

BEGIN;

ALTER TABLE indexer_state ADD COLUMN IF NOT EXISTS chain_id INTEGER NOT NULL DEFAULT 0;
ALTER TABLE indexer_state ADD COLUMN IF NOT EXISTS scan_complete BOOLEAN NOT NULL DEFAULT FALSE;

COMMIT;
