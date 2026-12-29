-- QT-53: preserve the audit digest algorithm version through normalized
-- persistence. Legacy rows were hashed with insertion-ordered metadata and
-- remain version 1; newly appended entries are version 2 (canonical metadata).
ALTER TABLE enterprise_audit_logs
  ADD COLUMN IF NOT EXISTS hash_version INTEGER NOT NULL DEFAULT 1;
