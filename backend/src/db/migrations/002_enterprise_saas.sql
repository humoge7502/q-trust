-- Migration 002: Stages 4, 5 & 6 — Multi-Tenant Enterprise SaaS Schema + RLS.
-- Idempotent PostgreSQL migration with Row-Level Security (RLS) tenant isolation.

BEGIN;

CREATE TABLE IF NOT EXISTS organizations (
    id                 TEXT PRIMARY KEY,
    slug               TEXT UNIQUE NOT NULL,
    name               TEXT NOT NULL,
    plan_tier          TEXT NOT NULL DEFAULT 'free',
    status             TEXT NOT NULL DEFAULT 'active',
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS users (
    id                 TEXT PRIMARY KEY,
    email              TEXT UNIQUE NOT NULL,
    display_name       TEXT NOT NULL,
    password_hash      TEXT NOT NULL,
    mfa_enabled        BOOLEAN NOT NULL DEFAULT FALSE,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS memberships (
    id                 TEXT PRIMARY KEY,
    org_id             TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    user_id            TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role               TEXT NOT NULL CHECK (role IN ('owner', 'admin', 'security_engineer', 'auditor')),
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (org_id, user_id)
);

CREATE TABLE IF NOT EXISTS tenant_api_keys (
    id                 TEXT PRIMARY KEY,
    org_id             TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name               TEXT NOT NULL,
    key_prefix         TEXT NOT NULL,
    key_hash           TEXT NOT NULL UNIQUE,
    scopes             TEXT[] NOT NULL DEFAULT ARRAY['scan:read', 'scan:write'],
    created_by         TEXT NOT NULL,
    expires_at         TIMESTAMPTZ,
    revoked_at         TIMESTAMPTZ,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS projects (
    id                    TEXT PRIMARY KEY,
    org_id                TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    name                  TEXT NOT NULL,
    repo_url              TEXT NOT NULL DEFAULT '',
    ecosystem             TEXT NOT NULL DEFAULT 'multi',
    criticality           TEXT NOT NULL DEFAULT 'High',
    data_shelf_life_years INTEGER NOT NULL DEFAULT 7,
    readiness_score       INTEGER NOT NULL DEFAULT 0,
    grade                 TEXT NOT NULL DEFAULT 'F',
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS crypto_assets (
    id                    TEXT PRIMARY KEY,
    org_id                TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    project_id            TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    name                  TEXT NOT NULL,
    algorithm             TEXT NOT NULL,
    key_size              INTEGER,
    location              TEXT NOT NULL DEFAULT '',
    quantum_status        TEXT NOT NULL DEFAULT 'quantum-vulnerable',
    migration_status      TEXT NOT NULL DEFAULT 'discovered',
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS enterprise_audit_logs (
    id                 TEXT PRIMARY KEY,
    org_id             TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    actor_id           TEXT NOT NULL,
    actor_role         TEXT NOT NULL,
    action             TEXT NOT NULL,
    resource_type      TEXT NOT NULL,
    resource_id        TEXT NOT NULL,
    metadata           JSONB NOT NULL DEFAULT '{}'::jsonb,
    previous_hash      TEXT NOT NULL,
    entry_hash         TEXT NOT NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS subscriptions (
    org_id                 TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
    plan_id                TEXT NOT NULL DEFAULT 'free',
    status                 TEXT NOT NULL DEFAULT 'active',
    stripe_customer_id     TEXT,
    stripe_subscription_id TEXT,
    current_period_end     TIMESTAMPTZ,
    updated_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS usage_records (
    id                 TEXT PRIMARY KEY,
    org_id             TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    metric             TEXT NOT NULL,
    quantity           INTEGER NOT NULL DEFAULT 1,
    period_ym          TEXT NOT NULL,
    created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_memberships_org ON memberships (org_id);
CREATE INDEX IF NOT EXISTS idx_projects_org ON projects (org_id);
CREATE INDEX IF NOT EXISTS idx_crypto_assets_org_proj ON crypto_assets (org_id, project_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_org_time ON enterprise_audit_logs (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_org_period ON usage_records (org_id, period_ym, metric);

-- Row-Level Security (RLS) for strict tenant isolation (Stage 5)
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE crypto_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE enterprise_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_records ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'tenant_isolation_projects') THEN
    CREATE POLICY tenant_isolation_projects ON projects
      USING (org_id = current_setting('app.tenant_id', true));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'tenant_isolation_crypto_assets') THEN
    CREATE POLICY tenant_isolation_crypto_assets ON crypto_assets
      USING (org_id = current_setting('app.tenant_id', true));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'tenant_isolation_api_keys') THEN
    CREATE POLICY tenant_isolation_api_keys ON tenant_api_keys
      USING (org_id = current_setting('app.tenant_id', true));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'tenant_isolation_audit_logs') THEN
    CREATE POLICY tenant_isolation_audit_logs ON enterprise_audit_logs
      USING (org_id = current_setting('app.tenant_id', true));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE policyname = 'tenant_isolation_usage') THEN
    CREATE POLICY tenant_isolation_usage ON usage_records
      USING (org_id = current_setting('app.tenant_id', true));
  END IF;
END $$;

COMMIT;
