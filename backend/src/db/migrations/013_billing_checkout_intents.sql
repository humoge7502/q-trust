BEGIN;

-- QT-99: retain provider event ordering across normalized hydration.
ALTER TABLE subscriptions
  ADD COLUMN IF NOT EXISTS last_provider_event_at TIMESTAMPTZ;

-- QT-99: one durable checkout intent per organisation. org_id is the atomic
-- per-org claim key; the row also stores the provider session/URL so a restart
-- can reuse the same checkout without creating a second provider subscription.
CREATE TABLE IF NOT EXISTS billing_checkout_intents (
    org_id              TEXT PRIMARY KEY REFERENCES organizations(id) ON DELETE CASCADE,
    checkout_session_id TEXT NOT NULL,
    target_plan         TEXT NOT NULL,
    billing_cycle       TEXT NOT NULL,
    amount_usd          INTEGER NOT NULL,
    provider            TEXT,
    provider_session_id TEXT,
    checkout_url        TEXT,
    created_at          TIMESTAMPTZ NOT NULL,
    updated_at          TIMESTAMPTZ NOT NULL
);

ALTER TABLE billing_checkout_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_checkout_intents FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS tenant_isolation_billing_checkout_intents ON billing_checkout_intents;
CREATE POLICY tenant_isolation_billing_checkout_intents ON billing_checkout_intents
  USING (org_id = current_setting('app.current_org_id', true))
  WITH CHECK (org_id = current_setting('app.current_org_id', true));

COMMIT;
