-- Migration 005: Shared KMS key custody state (QT-64 review).
-- Idempotent. Applied by the operator before deploying the matching backend;
-- runtime code performs no DDL because the application role is not a
-- superuser/table owner.
--
-- Access model: the backend's database role needs SELECT/INSERT/UPDATE on
-- both tables (and no DELETE in normal operation). Rows here are service
-- custody state, keyed by ring id ('global' or an organisation id), not
-- tenant-facing CRUD tables, so RLS is intentionally not enabled.

BEGIN;

CREATE TABLE IF NOT EXISTS kms_key_rings (
  ring_id        TEXT PRIMARY KEY,
  active_key_id  TEXT,
  next_version   INTEGER NOT NULL DEFAULT 1 CHECK (next_version >= 1),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS kms_key_versions (
  key_id            TEXT PRIMARY KEY,
  ring_id           TEXT NOT NULL REFERENCES kms_key_rings(ring_id) ON DELETE CASCADE,
  version           INTEGER NOT NULL CHECK (version > 0),
  status            TEXT NOT NULL CHECK (status IN ('active', 'decrypt-only')),
  created_at        TIMESTAMPTZ NOT NULL,
  wrapped_material  JSONB NOT NULL,
  CONSTRAINT kms_key_versions_ring_version_key UNIQUE (ring_id, version)
);

CREATE INDEX IF NOT EXISTS idx_kms_key_versions_ring
  ON kms_key_versions (ring_id, version);

-- Exactly one active key per ring is an invariant enforced by the store;
-- the partial unique index makes a stray concurrent writer fail closed too.
CREATE UNIQUE INDEX IF NOT EXISTS uq_kms_key_versions_one_active
  ON kms_key_versions (ring_id) WHERE status = 'active';

COMMIT;
