-- Migration 002: Stages 4, 5 & 6 — Multi-Tenant Enterprise SaaS Schema + RLS.
-- Idempotent PostgreSQL migration with Row-Level Security (RLS) tenant isolation.
--
-- RLS contract: the application opens a transaction, calls
--   SELECT set_config('app.current_org_id', $1, true)
-- (see withTenantTransaction in backend/src/services/tenant-store.ts), then runs
-- tenant-scoped queries. Every policy below uses the same GUC name and is
-- FORCE-enabled so the table owner does not bypass it. The application role
-- must be a non-superuser without BYPASSRLS.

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
    description           TEXT NOT NULL DEFAULT '',
    repo_url              TEXT NOT NULL DEFAULT '',
    environment           TEXT NOT NULL DEFAULT 'production'
                          CHECK (environment IN ('production', 'staging', 'development')),
    crqc_horizon_years    INTEGER NOT NULL DEFAULT 8,
    ecosystem             TEXT NOT NULL DEFAULT 'multi',
    criticality           TEXT NOT NULL DEFAULT 'High',
    data_shelf_life_years INTEGER NOT NULL DEFAULT 7,
    readiness_score       INTEGER NOT NULL DEFAULT 0,
    grade                 TEXT NOT NULL DEFAULT 'F',
    created_by            TEXT NOT NULL DEFAULT '',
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
    criticality           TEXT NOT NULL DEFAULT 'Medium'
                          CHECK (criticality IN ('Critical', 'High', 'Medium', 'Low')),
    location              TEXT NOT NULL DEFAULT '',
    internet_facing       BOOLEAN NOT NULL DEFAULT FALSE,
    data_shelf_life_years INTEGER NOT NULL DEFAULT 7,
    quantum_status        TEXT NOT NULL DEFAULT 'quantum-vulnerable',
    migration_status      TEXT NOT NULL DEFAULT 'discovered',
    notes                 TEXT NOT NULL DEFAULT '',
    created_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS enterprise_audit_logs (
    id                 TEXT PRIMARY KEY,
    org_id             TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    actor_id           TEXT,
    actor_email        TEXT NOT NULL DEFAULT '',
    actor_role         TEXT NOT NULL DEFAULT '',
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
    billing_cycle          TEXT NOT NULL DEFAULT 'monthly',
    provider_customer_id   TEXT,
    provider_subscription_id TEXT,
    stripe_customer_id     TEXT,
    stripe_subscription_id TEXT,
    current_period_start   TIMESTAMPTZ,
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

-- Idempotent column drift for installations that already ran an earlier 002.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT '';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS environment TEXT NOT NULL DEFAULT 'production';
ALTER TABLE projects ADD COLUMN IF NOT EXISTS crqc_horizon_years INTEGER NOT NULL DEFAULT 8;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS created_by TEXT NOT NULL DEFAULT '';
ALTER TABLE crypto_assets ADD COLUMN IF NOT EXISTS criticality TEXT NOT NULL DEFAULT 'Medium';
ALTER TABLE crypto_assets ADD COLUMN IF NOT EXISTS internet_facing BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE crypto_assets ADD COLUMN IF NOT EXISTS data_shelf_life_years INTEGER NOT NULL DEFAULT 7;
ALTER TABLE crypto_assets ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '';
ALTER TABLE enterprise_audit_logs ADD COLUMN IF NOT EXISTS actor_email TEXT NOT NULL DEFAULT '';
ALTER TABLE enterprise_audit_logs ADD COLUMN IF NOT EXISTS actor_role TEXT NOT NULL DEFAULT '';
ALTER TABLE enterprise_audit_logs ALTER COLUMN actor_id DROP NOT NULL;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS billing_cycle TEXT NOT NULL DEFAULT 'monthly';
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS provider_customer_id TEXT;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS provider_subscription_id TEXT;
ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS current_period_start TIMESTAMPTZ;
ALTER TABLE usage_records ADD COLUMN IF NOT EXISTS operation_id TEXT;

CREATE INDEX IF NOT EXISTS idx_memberships_org ON memberships (org_id);
CREATE INDEX IF NOT EXISTS idx_projects_org ON projects (org_id);
CREATE INDEX IF NOT EXISTS idx_crypto_assets_org_proj ON crypto_assets (org_id, project_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_org_time ON enterprise_audit_logs (org_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_usage_org_period ON usage_records (org_id, period_ym, metric);
CREATE UNIQUE INDEX IF NOT EXISTS idx_usage_operation
  ON usage_records (org_id, metric, operation_id)
  WHERE operation_id IS NOT NULL;

-- Row-Level Security (RLS) for strict tenant isolation (Stage 5).
-- FORCE makes the policy apply even to the table owner; the runtime role must
-- still be non-superuser without BYPASSRLS.
ALTER TABLE projects ENABLE ROW LEVEL SECURITY;
ALTER TABLE crypto_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenant_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE enterprise_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE usage_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE projects FORCE ROW LEVEL SECURITY;
ALTER TABLE crypto_assets FORCE ROW LEVEL SECURITY;
ALTER TABLE tenant_api_keys FORCE ROW LEVEL SECURITY;
ALTER TABLE enterprise_audit_logs FORCE ROW LEVEL SECURITY;
ALTER TABLE usage_records FORCE ROW LEVEL SECURITY;
ALTER TABLE subscriptions FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_projects ON projects;
CREATE POLICY tenant_isolation_projects ON projects
  USING (org_id = current_setting('app.current_org_id', true))
  WITH CHECK (org_id = current_setting('app.current_org_id', true));

DROP POLICY IF EXISTS tenant_isolation_crypto_assets ON crypto_assets;
CREATE POLICY tenant_isolation_crypto_assets ON crypto_assets
  USING (org_id = current_setting('app.current_org_id', true))
  WITH CHECK (org_id = current_setting('app.current_org_id', true));

DROP POLICY IF EXISTS tenant_isolation_api_keys ON tenant_api_keys;
CREATE POLICY tenant_isolation_api_keys ON tenant_api_keys
  USING (org_id = current_setting('app.current_org_id', true))
  WITH CHECK (org_id = current_setting('app.current_org_id', true));

DROP POLICY IF EXISTS tenant_isolation_audit_logs ON enterprise_audit_logs;
CREATE POLICY tenant_isolation_audit_logs ON enterprise_audit_logs
  USING (org_id = current_setting('app.current_org_id', true))
  WITH CHECK (org_id = current_setting('app.current_org_id', true));

DROP POLICY IF EXISTS tenant_isolation_usage ON usage_records;
CREATE POLICY tenant_isolation_usage ON usage_records
  USING (org_id = current_setting('app.current_org_id', true))
  WITH CHECK (org_id = current_setting('app.current_org_id', true));

DROP POLICY IF EXISTS tenant_isolation_subscriptions ON subscriptions;
CREATE POLICY tenant_isolation_subscriptions ON subscriptions
  USING (org_id = current_setting('app.current_org_id', true))
  WITH CHECK (org_id = current_setting('app.current_org_id', true));

COMMIT;
