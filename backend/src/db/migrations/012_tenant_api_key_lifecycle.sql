-- QT-72: preserve tenant API-key expiry and last-used timestamps in the
-- normalized store across restarts. expires_at exists in 002 on fresh
-- databases; both ADD COLUMN IF NOT EXISTS statements also repair an older
-- installation that predates that column.
BEGIN;

ALTER TABLE tenant_api_keys
    ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_used_at TIMESTAMPTZ;

-- The enforce-able default is the route default used by the API. Read
-- surfaces that correspond to scan/assets are public or operator-only, so
-- those two legacy scope names are no longer grantable.
ALTER TABLE tenant_api_keys
    ALTER COLUMN scopes SET DEFAULT ARRAY['scan:write', 'projects:read'];

COMMIT;
