-- Migration 015: durable enterprise authentication lifecycle state (QT-86).
-- Idempotent. The runtime performs password reset and invitation consumption
-- against these rows so concurrent replicas share one authoritative state.
BEGIN;

ALTER TABLE users ADD COLUMN IF NOT EXISTS credential_version TEXT;
UPDATE users
   SET credential_version = gen_random_uuid()::text
 WHERE credential_version IS NULL;
ALTER TABLE users ALTER COLUMN credential_version SET DEFAULT gen_random_uuid()::text;
ALTER TABLE users ALTER COLUMN credential_version SET NOT NULL;

CREATE TABLE IF NOT EXISTS enterprise_invitation_consumptions (
  jti         TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  email       TEXT NOT NULL,
  consumed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_invitation_consumptions_org
  ON enterprise_invitation_consumptions (org_id);

ALTER TABLE enterprise_refresh_tokens ADD COLUMN IF NOT EXISTS credential_version TEXT;
UPDATE enterprise_refresh_tokens AS token
   SET credential_version = users.credential_version
  FROM users
 WHERE token.user_id = users.id
   AND token.credential_version IS NULL;
ALTER TABLE enterprise_refresh_tokens ALTER COLUMN credential_version SET NOT NULL;

COMMIT;
