-- Migration 011: Durable billing webhook inbox.
-- QT-100: the event key is inserted in the same transaction that persists the
-- subscription transition, so a processed event is acknowledged only after
-- both records commit and provider retries can be answered idempotently.
-- Applied by the QT-85 migration runner (#377); not mounted into initdb.

BEGIN;

CREATE TABLE IF NOT EXISTS billing_webhook_events (
    event_key     TEXT PRIMARY KEY,
    provider      TEXT NOT NULL CHECK (provider IN ('stripe', 'internal')),
    event_type    TEXT NOT NULL,
    org_id        TEXT,
    processed_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_billing_webhook_events_processed_at
    ON billing_webhook_events (processed_at);

COMMIT;
