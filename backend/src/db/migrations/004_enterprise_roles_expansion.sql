-- Migration 004: Expand enterprise RBAC roles to include analyst and read-only viewer.
-- Idempotent and preserves all existing organization memberships.

BEGIN;

ALTER TABLE memberships DROP CONSTRAINT IF EXISTS memberships_role_check;
ALTER TABLE memberships
  ADD CONSTRAINT memberships_role_check
  CHECK (role IN ('owner', 'admin', 'security_engineer', 'analyst', 'auditor', 'viewer'));

COMMIT;
