-- Migration 015: durable webhook outbox lease columns and lookup indexes (QT-56).
--
-- Append-only migration applied by the database owner through the versioned
-- migration runner. It is safe to run repeatedly and against the pre-existing
-- webhook_outbox table from schema.sql / the 000 baseline; the runtime app
-- role is DML-only and never executes this DDL.

BEGIN;

ALTER TABLE webhook_outbox ADD COLUMN IF NOT EXISTS lease_owner TEXT;
ALTER TABLE webhook_outbox ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_webhook_outbox_due
    ON webhook_outbox (status, next_attempt_at);

CREATE INDEX IF NOT EXISTS idx_webhook_outbox_lease
    ON webhook_outbox (status, lease_expires_at);

COMMIT;
