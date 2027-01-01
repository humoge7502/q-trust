-- Migration 020: operation-id idempotency columns for scan_history.
-- Idempotent append-only migration. Legacy rows keep NULL operation ids and
-- are preserved; the runtime role is DML-only and must never create or alter
-- scan_history schema objects.

BEGIN;

CREATE TABLE IF NOT EXISTS scan_history (
    id                  BIGSERIAL PRIMARY KEY,
    target_hash         TEXT NOT NULL,
    scan_type           TEXT NOT NULL,
    findings_count      INTEGER NOT NULL,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    operation_id        TEXT,
    operation_namespace TEXT,
    request_hash        TEXT
);

ALTER TABLE scan_history ADD COLUMN IF NOT EXISTS operation_id TEXT;
ALTER TABLE scan_history ADD COLUMN IF NOT EXISTS operation_namespace TEXT;
ALTER TABLE scan_history ADD COLUMN IF NOT EXISTS request_hash TEXT;

-- Many NULLs coexist; the same operation id / namespace collides.
CREATE UNIQUE INDEX IF NOT EXISTS scan_history_operation_idx
    ON scan_history (operation_id) WHERE operation_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS scan_history_operation_namespace_idx
    ON scan_history (operation_namespace) WHERE operation_namespace IS NOT NULL;
CREATE INDEX IF NOT EXISTS scan_history_created_idx
    ON scan_history (created_at DESC, id DESC);

COMMIT;
