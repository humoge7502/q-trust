-- Migration 008: durable security-event sink (QT-91).
--
-- Applied by the versioned migration runner (QT-85) using the database owner
-- connection. The runtime application role never executes DDL; it only needs
-- DML privileges on this table, granted by the role provisioning's
-- ALTER DEFAULT PRIVILEGES.

BEGIN;

CREATE TABLE IF NOT EXISTS security_events (
    id              TEXT PRIMARY KEY,
    category        TEXT NOT NULL,
    severity        TEXT NOT NULL,
    method          TEXT NOT NULL,
    route           TEXT NOT NULL,
    status          INTEGER NOT NULL,
    auth            TEXT NOT NULL,
    key_fingerprint TEXT,
    org             TEXT,
    ip              TEXT NOT NULL,
    request_id      TEXT NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS security_events_created_idx
    ON security_events (created_at DESC, id DESC);

COMMIT;
