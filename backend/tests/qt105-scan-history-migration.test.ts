import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import pg from "pg";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  ScanHistoryOperationConflictError,
  createScanHistoryStore,
} from "../src/services/scan-history-store.js";
import { scanHistoryMigrationSql } from "./helpers/scan-history-migration.js";

const POSTGRES_IMAGE = "postgres:16-alpine";
const POSTGRES_PASSWORD = "qtrust-scanhistory-test";
const CONTAINER = `qtrust-scanhistory-migration-${process.pid}-${Date.now()}`;
const MIGRATION_SQL = scanHistoryMigrationSql();

function dockerAvailable(): boolean {
  try {
    execFileSync("docker", ["info"], { stdio: "ignore", timeout: 30_000 });
    return true;
  } catch {
    return false;
  }
}

const DOCKER_AVAILABLE = dockerAvailable();

function docker(args: string[], timeoutMs = 120_000): string {
  return execFileSync("docker", args, {
    encoding: "utf8",
    timeout: timeoutMs,
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 10 * 1024 * 1024,
  }).trim();
}

function connectionFor(base: string, role: string, password: string, database: string): string {
  const url = new URL(base);
  url.username = role;
  url.password = password;
  url.pathname = `/${database}`;
  return url.toString();
}

async function startPostgres(): Promise<string> {
  docker([
    "run",
    "--rm",
    "-d",
    "--name",
    CONTAINER,
    "-e",
    `POSTGRES_PASSWORD=${POSTGRES_PASSWORD}`,
    "-e",
    "POSTGRES_USER=postgres",
    "-e",
    "POSTGRES_DB=postgres",
    "-p",
    "127.0.0.1::5432",
    POSTGRES_IMAGE,
  ]);
  const hostPort = docker([
    "inspect",
    "-f",
    '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}',
    CONTAINER,
  ]);
  const url = `postgresql://postgres:${POSTGRES_PASSWORD}@127.0.0.1:${hostPort}/postgres`;
  let lastError: unknown;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const client = new pg.Client({ connectionString: url, connectionTimeoutMillis: 1_000 });
    try {
      await client.connect();
      await client.query("SELECT 1");
      await client.end();
      return url;
    } catch (err) {
      lastError = err;
      await client.end().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 1_000));
    }
  }
  throw new Error(
    `postgres:16-alpine did not become ready: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}

interface TestDatabase {
  admin: Pool;
  owner: Pool;
  runtimeUrl: string;
  runtimeRole: string;
  dbName: string;
}

async function withTestDatabase<T>(fn: (database: TestDatabase) => Promise<T>): Promise<T> {
  const suffix = randomBytes(5).toString("hex");
  const ownerRole = `qt_sh_owner_${suffix}`;
  const runtimeRole = `qt_sh_runtime_${suffix}`;
  const dbName = `qt_scanhistory_${suffix}`;
  const ownerPassword = `owner_${suffix}`;
  const runtimePassword = `runtime_${suffix}`;
  const admin = new pg.Pool({ connectionString: adminUrl, max: 2 });
  // The ephemeral container is removed right after the assertions; idle pg
  // clients emit FATAL 57P01 during teardown, so attach error handlers.
  admin.on("error", () => undefined);
  let owner: Pool | undefined;
  let ownerCreated = false;
  let runtimeCreated = false;
  let databaseCreated = false;
  try {
    await admin.query(
      `CREATE ROLE ${ownerRole} LOGIN PASSWORD '${ownerPassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
    );
    ownerCreated = true;
    await admin.query(
      `CREATE ROLE ${runtimeRole} LOGIN PASSWORD '${runtimePassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
    );
    runtimeCreated = true;
    await admin.query(`CREATE DATABASE ${dbName} OWNER ${ownerRole}`);
    databaseCreated = true;
    const ownerUrl = connectionFor(adminUrl, ownerRole, ownerPassword, dbName);
    const runtimeUrl = connectionFor(adminUrl, runtimeRole, runtimePassword, dbName);
    owner = new pg.Pool({ connectionString: ownerUrl, max: 2 });
    owner.on("error", () => undefined);
    return await fn({ admin, owner, runtimeUrl, runtimeRole, dbName });
  } finally {
    if (owner) await owner.end().catch(() => undefined);
    if (databaseCreated) {
      await admin.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`).catch(() => undefined);
    }
    if (runtimeCreated) {
      await admin.query(`DROP ROLE IF EXISTS ${runtimeRole}`).catch(() => undefined);
    }
    if (ownerCreated) {
      await admin.query(`DROP ROLE IF EXISTS ${ownerRole}`).catch(() => undefined);
    }
    await admin.end().catch(() => undefined);
  }
}

const LEGACY_TABLE_SQL = `
  CREATE TABLE scan_history (
    id             BIGSERIAL PRIMARY KEY,
    target_hash    TEXT NOT NULL,
    scan_type      TEXT NOT NULL,
    findings_count INTEGER NOT NULL,
    created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
  )
`;

function entry(hash: string, count: number) {
  return { targetHash: hash, type: "source", timestamp: "2026-10-05T09:00:00.000Z", count };
}

let adminUrl = "";

describe.skipIf(!DOCKER_AVAILABLE)(
  "QT-105 scan-history migration (ephemeral postgres:16-alpine)",
  () => {
    beforeAll(async () => {
      adminUrl = await startPostgres();
    }, 120_000);

    afterAll(() => {
      try {
        docker(["rm", "-f", CONTAINER], 30_000);
      } catch {
        // The container may already be gone after an interrupted beforeAll.
      }
    }, 30_000);

    it("applies migration 020 idempotently to a legacy table and preserves rows", async () => {
      await withTestDatabase(async ({ owner }) => {
        await owner.query(LEGACY_TABLE_SQL);
        await owner.query(
          `INSERT INTO scan_history (target_hash, scan_type, findings_count)
           VALUES ('legacy-h1', 'source', 2), ('legacy-h2', 'repo', 3)`,
        );
        await owner.query(MIGRATION_SQL);
        await owner.query(MIGRATION_SQL); // idempotent re-application

        const rows = await owner.query<{
          target_hash: string;
          findings_count: number;
          operation_id: string | null;
          operation_namespace: string | null;
          request_hash: string | null;
        }>(
          `SELECT target_hash, findings_count, operation_id, operation_namespace, request_hash
             FROM scan_history ORDER BY id`,
        );
        expect(rows.rows).toEqual([
          {
            target_hash: "legacy-h1",
            findings_count: 2,
            operation_id: null,
            operation_namespace: null,
            request_hash: null,
          },
          {
            target_hash: "legacy-h2",
            findings_count: 3,
            operation_id: null,
            operation_namespace: null,
            request_hash: null,
          },
        ]);

        const columns = await owner.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'scan_history'`,
        );
        expect(columns.rows.map((row) => row.column_name)).toEqual(
          expect.arrayContaining([
            "id",
            "target_hash",
            "scan_type",
            "findings_count",
            "created_at",
            "operation_id",
            "operation_namespace",
            "request_hash",
          ]),
        );

        const indexes = await owner.query<{ indexname: string }>(
          `SELECT indexname FROM pg_indexes
            WHERE schemaname = 'public' AND tablename = 'scan_history'`,
        );
        expect(indexes.rows.map((row) => row.indexname)).toEqual(
          expect.arrayContaining([
            "scan_history_operation_idx",
            "scan_history_operation_namespace_idx",
            "scan_history_created_idx",
          ]),
        );
      });
    }, 60_000);

    it("lets a restricted DML-only role use the store and fails closed when outdated", async () => {
      await withTestDatabase(async ({ admin, owner, runtimeUrl, runtimeRole, dbName }) => {
        const privileges = await admin.query<{
          can_create_schema: boolean;
          can_create_database: boolean;
        }>(
          `SELECT has_schema_privilege($1, 'public', 'CREATE') AS can_create_schema,
                  has_database_privilege($1, $2, 'CREATE') AS can_create_database`,
          [runtimeRole, dbName],
        );
        expect(privileges.rows[0]).toEqual({
          can_create_schema: false,
          can_create_database: false,
        });

        await owner.query(MIGRATION_SQL);
        await owner.query(`GRANT USAGE ON SCHEMA public TO ${runtimeRole}`);
        await owner.query(
          `GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON scan_history TO ${runtimeRole}`,
        );
        await owner.query(
          `GRANT USAGE, SELECT ON SEQUENCE scan_history_id_seq TO ${runtimeRole}`,
        );

        const store = createScanHistoryStore(runtimeUrl);
        expect(store.mode).toBe("postgres");
        const identity = {
          operationId: "op-runtime-1",
          operationNamespace: "ns-runtime-1",
          requestHash: "hash-runtime-1",
        };
        expect(await store.append(entry("runtime-h1", 2), identity)).toBe(true);
        expect(await store.checkOperation(identity)).toBe("duplicate");
        expect(await store.append(entry("runtime-h1", 2), identity)).toBe(false);
        await expect(
          store.append(entry("runtime-h1", 2), {
            operationId: "op-runtime-2",
            operationNamespace: "ns-runtime-1",
            requestHash: "hash-runtime-2",
          }),
        ).rejects.toBeInstanceOf(ScanHistoryOperationConflictError);
        expect(await store.stats()).toEqual({ totalScans: 1, totalFindings: 2 });
        expect((await store.list()).map((item) => item.targetHash)).toEqual(["runtime-h1"]);

        const runtime = new pg.Client({ connectionString: runtimeUrl });
        await runtime.connect();
        try {
          await expect(
            runtime.query(`CREATE TABLE scan_history_ddl_forbidden (id INTEGER)`),
          ).rejects.toThrow(/permission denied/i);
          await expect(
            runtime.query(`ALTER TABLE scan_history ADD COLUMN forbidden TEXT`),
          ).rejects.toThrow(/must be owner|permission denied/i);
        } finally {
          await runtime.end();
        }

        await owner.query(`ALTER TABLE scan_history DROP COLUMN operation_id`);
        const outdated = createScanHistoryStore(runtimeUrl);
        await expect(outdated.checkOperation({ operationId: "op-after" })).rejects.toMatchObject({
          code: "SCAN_HISTORY_SCHEMA_OUTDATED",
        });
        await expect(outdated.append(entry("after", 1))).rejects.toThrow(
          /020_scan_history_operation_id\.sql/,
        );
        const rows = await owner.query<{ n: number }>(
          `SELECT COUNT(*)::int AS n FROM scan_history`,
        );
        expect(rows.rows[0]?.n).toBe(1);

        // Close store pools before the harness drops the database so
        // DROP DATABASE ... WITH (FORCE) cannot surface a 57P01 as unhandled.
        await store.close?.();
        await outdated.close?.();
      });
    }, 60_000);
  },
);
