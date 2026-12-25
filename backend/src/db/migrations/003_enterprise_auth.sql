-- Migration 003: CTO-J durable refresh tokens + email verification state.
-- Idempotent; follows the same RLS contract as migration 002
-- (app.current_org_id GUC, FORCE ROW LEVEL SECURITY, non-superuser app role).

BEGIN;

ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS enterprise_refresh_tokens (
  id          TEXT PRIMARY KEY,
  org_id      TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  TEXT UNIQUE NOT NULL,
  family_id   TEXT NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  revoked_at  TIMESTAMPTZ,
  replaced_by TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_refresh_tokens_org ON enterprise_refresh_tokens (org_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_family ON enterprise_refresh_tokens (family_id);
CREATE INDEX IF NOT EXISTS idx_refresh_tokens_user ON enterprise_refresh_tokens (user_id);

ALTER TABLE enterprise_refresh_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE enterprise_refresh_tokens FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_refresh_tokens ON enterprise_refresh_tokens;
CREATE POLICY tenant_isolation_refresh_tokens ON enterprise_refresh_tokens
  USING (org_id = current_setting('app.current_org_id', true))
  WITH CHECK (org_id = current_setting('app.current_org_id', true));

COMMIT;
