#!/bin/sh
# QT-98: the backend must connect as a role that is subject to PostgreSQL RLS.
# Run this idempotent provisioning step after migrations, outside the backend
# runtime (the Compose db-role one-shot service does this on fresh and existing
# volumes). The runtime password must be distinct from the bootstrap-admin one.
set -eu

APP_USER="${POSTGRES_APP_USER:-qtrust_app}"
APP_PASSWORD="${POSTGRES_APP_PASSWORD:?POSTGRES_APP_PASSWORD must be set}"
ADMIN_PASSWORD="${POSTGRES_PASSWORD:?POSTGRES_PASSWORD must be set}"
ADMIN_USER="${POSTGRES_USER:-qtrust}"
ADMIN_DSN="${QTRUST_MIGRATION_DB_URL:?QTRUST_MIGRATION_DB_URL must be set for role provisioning}"

if [ "$APP_USER" = "$ADMIN_USER" ]; then
  echo "POSTGRES_APP_USER must differ from POSTGRES_USER" >&2
  exit 1
fi
if [ "$APP_PASSWORD" = "$ADMIN_PASSWORD" ]; then
  echo "POSTGRES_APP_PASSWORD must differ from POSTGRES_PASSWORD" >&2
  exit 1
fi

psql -v ON_ERROR_STOP=1 --dbname "$ADMIN_DSN" \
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

REVOKE CREATE ON SCHEMA public FROM :"app_user";
GRANT USAGE ON SCHEMA public TO :"app_user";
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO :"app_user";
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO :"app_user";
SELECT format(
  'REVOKE ALL PRIVILEGES ON TABLE public.schema_migrations FROM %I',
  :'app_user'
)
WHERE to_regclass('public.schema_migrations') IS NOT NULL
\gexec
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO :"app_user";
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO :"app_user";
EOSQL
