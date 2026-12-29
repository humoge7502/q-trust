-- Q-Trust indexer schema (Postgres).
-- The blockchain remains the source of truth; this is a read model for fast,
-- paginated, filtered API responses.

CREATE TABLE IF NOT EXISTS assets (
    asset_id      TEXT PRIMARY KEY,
    org_did       TEXT NOT NULL,
    cbom_hash     TEXT NOT NULL,
    metadata_uri  TEXT NOT NULL DEFAULT '',
    timestamp     BIGINT NOT NULL,
    last_updated  BIGINT NOT NULL,
    active        BOOLEAN NOT NULL DEFAULT TRUE,
    tx_hash       TEXT NOT NULL DEFAULT '',
    block_number  BIGINT NOT NULL DEFAULT 0,
    log_index     BIGINT NOT NULL DEFAULT 0,
    first_seen    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_assets_org ON assets (org_did);
-- QT-19: read queries filter with lower(org_did)=lower($1); functional
-- indexes make those predicates indexable instead of sequential scans.
CREATE INDEX IF NOT EXISTS idx_assets_org_lower ON assets (lower(org_did));
CREATE INDEX IF NOT EXISTS idx_assets_block ON assets (block_number DESC);

CREATE TABLE IF NOT EXISTS attestations (
    attestation_id TEXT PRIMARY KEY,
    vendor_did     TEXT NOT NULL,
    product_id     TEXT NOT NULL,
    version        TEXT NOT NULL,
    algorithm      TEXT NOT NULL,
    supported      BOOLEAN NOT NULL,
    evidence_uri   TEXT NOT NULL DEFAULT '',
    timestamp      BIGINT NOT NULL,
    revoked        BOOLEAN NOT NULL DEFAULT FALSE,
    tx_hash        TEXT NOT NULL DEFAULT '',
    block_number   BIGINT NOT NULL DEFAULT 0,
    log_index      BIGINT NOT NULL DEFAULT 0,
    first_seen     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_att_vendor ON attestations (vendor_did);
CREATE INDEX IF NOT EXISTS idx_att_product ON attestations (product_id, version, algorithm);
CREATE INDEX IF NOT EXISTS idx_att_vendor_lower ON attestations (lower(vendor_did));
CREATE INDEX IF NOT EXISTS idx_att_block ON attestations (block_number DESC);

CREATE TABLE IF NOT EXISTS migrations (
    migration_id   TEXT PRIMARY KEY,
    asset_id       TEXT NOT NULL,
    org_did        TEXT NOT NULL,
    from_algorithm TEXT NOT NULL,
    to_algorithm   TEXT NOT NULL,
    evidence_hash  TEXT NOT NULL,
    evidence_uri   TEXT NOT NULL DEFAULT '',
    timestamp      BIGINT NOT NULL,
    verified       BOOLEAN NOT NULL DEFAULT FALSE,
    tx_hash        TEXT NOT NULL DEFAULT '',
    block_number   BIGINT NOT NULL DEFAULT 0,
    log_index      BIGINT NOT NULL DEFAULT 0,
    first_seen     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mig_org ON migrations (org_did);
CREATE INDEX IF NOT EXISTS idx_mig_asset ON migrations (asset_id);
CREATE INDEX IF NOT EXISTS idx_mig_org_lower ON migrations (lower(org_did));
CREATE INDEX IF NOT EXISTS idx_mig_block ON migrations (block_number DESC);

CREATE TABLE IF NOT EXISTS audits (
    audit_id        TEXT PRIMARY KEY,
    org_did         TEXT NOT NULL,
    auditor_did     TEXT NOT NULL,
    result          INTEGER NOT NULL,
    assets_reviewed BIGINT NOT NULL,
    assets_migrated BIGINT NOT NULL,
    report_hash     TEXT NOT NULL,
    report_uri      TEXT NOT NULL DEFAULT '',
    timestamp       BIGINT NOT NULL,
    tx_hash         TEXT NOT NULL DEFAULT '',
    block_number    BIGINT NOT NULL DEFAULT 0,
    log_index       BIGINT NOT NULL DEFAULT 0,
    first_seen      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_org ON audits (org_did);
CREATE INDEX IF NOT EXISTS idx_audit_org_lower ON audits (lower(org_did));
CREATE INDEX IF NOT EXISTS idx_audit_auditor_lower ON audits (lower(auditor_did));
CREATE INDEX IF NOT EXISTS idx_audit_block ON audits (block_number DESC);

-- QT-07: existing deployments gain the ordering columns on next boot
-- (schema.sql is re-run idempotently by initSchema). Fresh tables above
-- already carry them; these ALTERs are no-ops there.
ALTER TABLE assets ADD COLUMN IF NOT EXISTS log_index BIGINT NOT NULL DEFAULT 0;
ALTER TABLE attestations ADD COLUMN IF NOT EXISTS log_index BIGINT NOT NULL DEFAULT 0;
ALTER TABLE migrations ADD COLUMN IF NOT EXISTS log_index BIGINT NOT NULL DEFAULT 0;
ALTER TABLE audits ADD COLUMN IF NOT EXISTS log_index BIGINT NOT NULL DEFAULT 0;

-- Chain cursor: last block processed per contract/event.
CREATE TABLE IF NOT EXISTS indexer_state (
    key        TEXT PRIMARY KEY,
    block      BIGINT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Reorg support: block_hash may be added to existing deployments.
ALTER TABLE indexer_state ADD COLUMN IF NOT EXISTS block_hash TEXT NOT NULL DEFAULT '';

-- Blocks whose events have been indexed (block hash recorded so a later
-- poll can detect chain reorganizations by comparing canonical hashes).
CREATE TABLE IF NOT EXISTS processed_blocks (
    block_number BIGINT PRIMARY KEY,
    block_hash   TEXT NOT NULL,
    first_seen   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- QT-19: the old idx_processed_blocks_number duplicated the PK index.
DROP INDEX IF EXISTS idx_processed_blocks_number;

-- QT-84: durable identity for each canonical event whose fan-out was claimed.
-- Keyed by the stable (txHash, logIndex) event identity so boundary rescans
-- and transaction-preserving reorgs cannot re-notify, while a genuinely new
-- replacement transaction is treated as a new event.
CREATE TABLE IF NOT EXISTS indexer_events (
    spec_key     TEXT NOT NULL,
    block_hash   TEXT NOT NULL,
    tx_hash      TEXT NOT NULL,
    log_index    BIGINT NOT NULL,
    block_number BIGINT NOT NULL,
    first_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (spec_key, tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS idx_indexer_events_block ON indexer_events (block_number);

-- QT-84: poison-event retry state and dead letters. The full normalized log is
-- retained so an operator can replay a malformed/dead-lettered event.
CREATE TABLE IF NOT EXISTS indexer_dead_letters (
    spec_key     TEXT NOT NULL,
    block_hash   TEXT NOT NULL,
    tx_hash      TEXT NOT NULL,
    log_index    BIGINT NOT NULL,
    block_number BIGINT NOT NULL,
    payload      JSONB NOT NULL,
    error        TEXT NOT NULL,
    attempts     INTEGER NOT NULL DEFAULT 1,
    status       TEXT NOT NULL DEFAULT 'retrying',
    first_seen   TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_seen    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (spec_key, tx_hash, log_index)
);
CREATE INDEX IF NOT EXISTS idx_indexer_dead_letters_status
    ON indexer_dead_letters (status, block_number);

-- Stage 1: Dependency discovery scan metadata & CycloneDX CBOM digest log.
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

-- QT-09: durable webhook delivery outbox (stable id = delivery id, so
-- replays after a crash between POST and row deletion dedupe receiver-side).
CREATE TABLE IF NOT EXISTS webhook_outbox (
    id              TEXT PRIMARY KEY,
    url             TEXT NOT NULL,
    secret_enc      TEXT NOT NULL DEFAULT '',
    body            TEXT NOT NULL,
    attempts        INTEGER NOT NULL DEFAULT 0,
    status          TEXT NOT NULL DEFAULT 'pending',
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_error      TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_webhook_outbox_due ON webhook_outbox (status, next_attempt_at);

CREATE INDEX IF NOT EXISTS idx_dependency_scans_target ON dependency_scans (target_hash, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_dependency_scans_digest ON dependency_scans (cbom_digest);
