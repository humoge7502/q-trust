-- QT-80: idempotent proxy accounting operation id on metered usage records.
-- Append-only migration: applied by the migration runner, not initdb mounts.

BEGIN;

ALTER TABLE usage_records ADD COLUMN IF NOT EXISTS operation_id TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_usage_operation
  ON usage_records (org_id, metric, operation_id)
  WHERE operation_id IS NOT NULL;

COMMIT;
