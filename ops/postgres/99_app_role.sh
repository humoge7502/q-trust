#!/bin/sh
# QT-98: the backend must connect as a role that is subject to PostgreSQL RLS.
# The bootstrap POSTGRES_USER is a superuser, so create a separate least-
# privilege application role after migrations have created the tables.
set -eu

APP_USER="${POSTGRES_APP_USER:-qtrust_app}"
APP_PASSWORD="${POSTGRES_PASSWORD:?POSTGRES_PASSWORD must be set}"
ADMIN_USER="${POSTGRES_USER:-qtrust}"
DB_NAME="${POSTGRES_DB:-qtrust}"

psql -v ON_ERROR_STOP=1 --username "$ADMIN_USER" --dbname "$DB_NAME" \
  -v app_user="$APP_USER" -v app_password="$APP_PASSWORD" <<'EOSQL'
SELECT format(
  'CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
  :'app_user', :'app_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = :'app_user')
\gexec

SELECT format(
  'ALTER ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS',
  :'app_user', :'app_password'
)
\gexec

CREATE TABLE IF NOT EXISTS public.tenant_state_snapshots (
  scope TEXT PRIMARY KEY,
  state JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  version BIGINT NOT NULL DEFAULT 0
);

REVOKE CREATE ON SCHEMA public FROM :"app_user";
GRANT USAGE ON SCHEMA public TO :"app_user";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO :"app_user";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO :"app_user";
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app_user";
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO :"app_user";
EOSQL
