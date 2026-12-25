-- Synthetic fixture for the backup/restore drill. NOT production data.
--
-- This exists so scripts/backup_postgres.sh and scripts/verify_backup_restore.sh
-- can be exercised against a database with known contents. The drill compares
-- exact per-table count(*) between the source and the restored copy; an empty
-- database makes that comparison pass vacuously, which is indistinguishable
-- from a restore that silently dropped every row.
--
-- Rows are spread across all 18 public tables and no table is left empty, so a
-- partial restore of any single table is detectable. Insert order follows the
-- foreign-key graph: organizations -> users -> projects -> memberships ->
-- crypto_assets -> everything else.
--
-- Values satisfy every CHECK constraint in the schema:
--   memberships_role_check          owner|admin|security_engineer|analyst|auditor|viewer
--   projects_environment_check      production|staging|development
--   crypto_assets_criticality_check Critical|High|Medium|Low
--
-- Synthetic identifiers only. No real organisation, user, DID or key material.

BEGIN;

INSERT INTO organizations (id, slug, name) VALUES
  ('org-1', 'acme',   'Acme Corp'),
  ('org-2', 'globex', 'Globex Inc');

INSERT INTO users (id, email, display_name, password_hash) VALUES
  ('user-1', 'a@acme.test',   'Ada',     '$argon2id$drill-fixture-1'),
  ('user-2', 'b@acme.test',   'Babbage', '$argon2id$drill-fixture-2'),
  ('user-3', 'c@globex.test', 'Curie',   '$argon2id$drill-fixture-3');

INSERT INTO projects (id, org_id, name, environment) VALUES
  ('proj-1', 'org-1', 'Payments',       'production'),
  ('proj-2', 'org-2', 'Internal Tools', 'staging');

INSERT INTO memberships (id, org_id, user_id, role) VALUES
  ('mem-1', 'org-1', 'user-1', 'owner'),
  ('mem-2', 'org-1', 'user-2', 'security_engineer'),
  ('mem-3', 'org-2', 'user-3', 'auditor');

INSERT INTO crypto_assets (id, org_id, project_id, name, algorithm, criticality) VALUES
  ('ca-1', 'org-1', 'proj-1', 'payments-tls',   'RSA-2048',   'Critical'),
  ('ca-2', 'org-1', 'proj-1', 'session-signer', 'ECDSA-P256', 'High'),
  ('ca-3', 'org-2', 'proj-2', 'vpn-ike',        'RSA-2048',   'Medium');

INSERT INTO assets (asset_id, org_did, cbom_hash, timestamp, last_updated) VALUES
  ('asset-1', 'did:qtrust:org-1', 'sha256:cbom1', 1767225600, 1767312000),
  ('asset-2', 'did:qtrust:org-1', 'sha256:cbom2', 1767225700, 1767312100),
  ('asset-3', 'did:qtrust:org-1', 'sha256:cbom3', 1767225800, 1767312200),
  ('asset-4', 'did:qtrust:org-2', 'sha256:cbom4', 1767225900, 1767312300);

INSERT INTO attestations (attestation_id, vendor_did, product_id, version, algorithm, supported, timestamp) VALUES
  ('att-1', 'did:qtrust:vendor-a', 'prod-a', '1.0.0', 'RSA-2048',   false, 1767225600),
  ('att-2', 'did:qtrust:vendor-a', 'prod-a', '2.0.0', 'ML-KEM-768', true,  1767225700),
  ('att-3', 'did:qtrust:vendor-b', 'prod-b', '3.1.0', 'ECDSA-P256', true,  1767225800),
  ('att-4', 'did:qtrust:vendor-b', 'prod-b', '3.2.0', 'ML-DSA-65',  true,  1767225900),
  ('att-5', 'did:qtrust:vendor-c', 'prod-c', '0.9.0', 'SHA-1',      false, 1767226000);

INSERT INTO audits (audit_id, org_did, auditor_did, result, assets_reviewed, assets_migrated, report_hash, timestamp) VALUES
  ('audit-1', 'did:qtrust:org-1', 'did:qtrust:auditor-x', 1, 4, 1, 'sha256:rep1', 1767225600),
  ('audit-2', 'did:qtrust:org-2', 'did:qtrust:auditor-y', 0, 2, 0, 'sha256:rep2', 1767225700);

INSERT INTO migrations (migration_id, asset_id, org_did, from_algorithm, to_algorithm, evidence_hash, timestamp) VALUES
  ('mig-1', 'asset-1', 'did:qtrust:org-1', 'RSA-2048',   'ML-KEM-768', 'sha256:ev1', 1767225600),
  ('mig-2', 'asset-2', 'did:qtrust:org-1', 'ECDSA-P256', 'ML-DSA-65',  'sha256:ev2', 1767225700),
  ('mig-3', 'asset-3', 'did:qtrust:org-1', 'RSA-2048',   'ML-DSA-65',  'sha256:ev3', 1767225800);

INSERT INTO indexer_state (key, block) VALUES
  ('base_mainnet', 12345678),
  ('base_sepolia',  9876543);

INSERT INTO processed_blocks (block_number, block_hash) VALUES
  (12345676, '0xaaa1'),
  (12345677, '0xaaa2'),
  (12345678, '0xaaa3');

INSERT INTO subscriptions (org_id) VALUES ('org-1');

INSERT INTO tenant_api_keys (id, org_id, name, key_prefix, key_hash, created_by) VALUES
  ('key-1', 'org-1', 'ci-key',  'qtrust_ab', 'sha256:kh1', 'user-1'),
  ('key-2', 'org-2', 'ops-key', 'qtrust_cd', 'sha256:kh2', 'user-3');

INSERT INTO usage_records (id, org_id, metric, period_ym) VALUES
  ('ur-1', 'org-1', 'scans', '2026-10'),
  ('ur-2', 'org-1', 'scans', '2026-11'),
  ('ur-3', 'org-2', 'scans', '2026-11');

INSERT INTO enterprise_audit_logs (id, org_id, action, resource_type, resource_id, previous_hash, entry_hash) VALUES
  ('eal-1', 'org-1', 'create', 'project', 'proj-1', 'sha256:genesis', 'sha256:e1'),
  ('eal-2', 'org-1', 'update', 'project', 'proj-1', 'sha256:e1',      'sha256:e2');

INSERT INTO enterprise_refresh_tokens (id, org_id, user_id, token_hash, family_id, expires_at) VALUES
  ('rt-1', 'org-1', 'user-1', 'sha256:rt1', 'fam-1', '2027-01-24T00:00:00Z'),
  ('rt-2', 'org-2', 'user-3', 'sha256:rt2', 'fam-2', '2027-01-24T00:00:00Z');

INSERT INTO dependency_scans (scan_id, target_hash, cbom_digest) VALUES
  ('scan-1', 'sha256:tgt1', 'sha256:cbom1'),
  ('scan-2', 'sha256:tgt2', 'sha256:cbom2');

INSERT INTO webhook_outbox (id, url, body) VALUES
  ('wh-1', 'https://example.test/hook', '{"event":"scan.completed"}'),
  ('wh-2', 'https://example.test/hook', '{"event":"migration.completed"}');

COMMIT;
