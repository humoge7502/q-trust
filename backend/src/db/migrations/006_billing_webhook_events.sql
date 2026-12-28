BEGIN;

-- QT-100: durable processed-event inbox for billing webhooks. The table is an
-- operational idempotency ledger (no payloads or secrets); it intentionally has
-- no tenant RLS so a provider event-id lookup works before tenant resolution.
CREATE TABLE IF NOT EXISTS billing_webhook_events (
    event_key    TEXT PRIMARY KEY,
    provider     TEXT NOT NULL,
    event_type   TEXT NOT NULL,
    org_id       TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    received_at  TIMESTAMPTZ NOT NULL,
    processed_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_billing_webhook_events_org
  ON billing_webhook_events (org_id, processed_at DESC);

COMMIT;
