-- Migration 001: Stage 1 Dependency Discovery persistence table.
-- Safe to run repeatedly on existing PostgreSQL databases (idempotent).

BEGIN;

CREATE TABLE IF NOT EXISTS dependency_scans (
    scan_id               TEXT PRIMARY KEY,
    target_hash           TEXT NOT NULL,
    cbom_digest           TEXT NOT NULL,
    files_processed       INTEGER NOT NULL DEFAULT 0,
    total_dependencies    INTEGER NOT NULL DEFAULT 0,
    crypto_dependencies   INTEGER NOT NULL DEFAULT 0,
    quantum_vulnerable    INTEGER NOT NULL DEFAULT 0,
    quantum_safe          INTEGER NOT NULL DEFAULT 0,
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_dependency_scans_target
    ON dependency_scans (target_hash, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_dependency_scans_digest
    ON dependency_scans (cbom_digest);

COMMIT;
