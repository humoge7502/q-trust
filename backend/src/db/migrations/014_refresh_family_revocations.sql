-- Migration 014: durable refresh-family revocations (QT-108 review).
-- Idempotent. Applied by the QT-85 migration runner as the database owner;
-- runtime roles need DML only and never create schema.
BEGIN;

CREATE TABLE IF NOT EXISTS enterprise_family_revocations (
  family_id  TEXT PRIMARY KEY,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_enterprise_family_revocations_expires_at
  ON enterprise_family_revocations (expires_at);

COMMIT;
