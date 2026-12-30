-- Migration 016: evidence ownership schema for PostgreSQL.
-- Idempotent append-only migration. Existing rows are preserved; org_id is
-- backfilled from data->>'orgDid' for legacy rows. The runtime role is
-- DML-only and must never create or alter evidence schema objects.

BEGIN;

CREATE TABLE IF NOT EXISTS evidence_chain (
    chain_index    BIGINT PRIMARY KEY,
    version        TEXT NOT NULL,
    data           JSONB NOT NULL,
    previous_hash  TEXT NOT NULL,
    integrity_hash TEXT NOT NULL,
    org_id         TEXT,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE evidence_chain ADD COLUMN IF NOT EXISTS org_id TEXT;
ALTER TABLE evidence_chain ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Old runtimes installed these append-only triggers on the legacy table.
-- Temporarily remove them inside this transaction so the one-time backfill can
-- run, then restore the same append-only guarantees below.
DROP TRIGGER IF EXISTS evidence_chain_no_update ON evidence_chain;
DROP TRIGGER IF EXISTS evidence_chain_no_delete ON evidence_chain;
DROP TRIGGER IF EXISTS evidence_chain_no_truncate ON evidence_chain;

UPDATE evidence_chain
SET org_id = data->>'orgDid'
WHERE org_id IS NULL
  AND jsonb_typeof(data) = 'object'
  AND NULLIF(data->>'orgDid', '') IS NOT NULL;

CREATE INDEX IF NOT EXISTS evidence_chain_org_idx
    ON evidence_chain (org_id, chain_index);

CREATE OR REPLACE FUNCTION evidence_chain_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only (QT-20)', TG_TABLE_NAME;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER evidence_chain_no_update BEFORE UPDATE ON evidence_chain
    FOR EACH ROW EXECUTE FUNCTION evidence_chain_append_only();
CREATE TRIGGER evidence_chain_no_delete BEFORE DELETE ON evidence_chain
    FOR EACH ROW EXECUTE FUNCTION evidence_chain_append_only();
CREATE TRIGGER evidence_chain_no_truncate BEFORE TRUNCATE ON evidence_chain
    FOR EACH STATEMENT EXECUTE FUNCTION evidence_chain_append_only();

COMMIT;
