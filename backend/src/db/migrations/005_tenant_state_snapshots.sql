-- QT-98: provision the singleton persistence snapshot table as the admin role
-- so the restricted runtime role needs DML privileges only (no schema CREATE).
BEGIN;

CREATE TABLE IF NOT EXISTS tenant_state_snapshots (
    scope      TEXT PRIMARY KEY,
    state      JSONB NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    version    BIGINT NOT NULL DEFAULT 0
);

-- Existing volumes created the table before versioned snapshots existed;
-- add the optimistic-lock column as an admin-owned migration, never at runtime.
ALTER TABLE tenant_state_snapshots
    ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 0;

COMMIT;
