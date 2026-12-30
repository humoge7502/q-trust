import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import pg from "pg";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CURRENT_LEDGER_VERSION,
  GENESIS_HASH,
  computeIntegrityHash,
  type EvidenceStore,
  createEvidenceStore,
} from "../src/services/evidence-store.js";
import { evidenceMigrationSql } from "./helpers/evidence-migration.js";

const POSTGRES_IMAGE = "postgres:16-alpine";
const POSTGRES_PASSWORD = "qtrust-evidence-test";
const CONTAINER = `qtrust-evidence-migration-${process.pid}-${Date.now()}`;
const MIGRATION_SQL = evidenceMigrationSql();
const ENV_KEYS = [
  "QTRUST_EVIDENCE_ORG_QUOTA",
  "QTRUST_EVIDENCE_ORG_DAILY_QUOTA",
  "QTRUST_EVIDENCE_MAX_CHAIN_ENTRIES",
] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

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
  openStore: (connectionString: string) => EvidenceStore;
}

async function closeEvidenceStores(stores: EvidenceStore[]): Promise<void> {
  const results = await Promise.allSettled(stores.map((store) => store.close()));
  const failure = results.find(
    (result): result is PromiseRejectedResult => result.status === "rejected",
  );
  if (failure) throw failure.reason;
}

async function withTestDatabase<T>(fn: (database: TestDatabase) => Promise<T>): Promise<T> {
  const suffix = randomBytes(5).toString("hex");
  const ownerRole = `qt_owner_${suffix}`;
  const runtimeRole = `qt_runtime_${suffix}`;
  const dbName = `qt_evidence_${suffix}`;
  const ownerPassword = `owner_${suffix}`;
  const runtimePassword = `runtime_${suffix}`;
  const admin = new pg.Pool({ connectionString: adminUrl, max: 2 });
  const stores: EvidenceStore[] = [];
  let owner: Pool | undefined;
  let ownerCreated = false;
  let runtimeCreated = false;
  let databaseCreated = false;
  let result: T | undefined;
  let testFailure: unknown;
  let testFailed = false;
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
    const openStore = (connectionString: string): EvidenceStore => {
      const store = createEvidenceStore(connectionString);
      stores.push(store);
      return store;
    };
    result = await fn({ admin, owner, runtimeUrl, runtimeRole, dbName, openStore });
  } catch (err) {
    testFailed = true;
    testFailure = err;
  }

  const cleanupErrors: unknown[] = [];
  async function cleanup(step: () => Promise<unknown>): Promise<void> {
    try {
      await step();
    } catch (err) {
      cleanupErrors.push(err);
    }
  }

  // Drain every store-owned pool before dropping. No `WITH (FORCE)`: a
  // remaining session must fail this cleanup visibly instead of being killed.
  await cleanup(() => closeEvidenceStores(stores));
  if (owner) {
    const ownerPool = owner;
    await cleanup(() => ownerPool.end());
  }
  if (databaseCreated) {
    await cleanup(() => admin.query(`DROP DATABASE IF EXISTS ${dbName}`));
  }
  if (runtimeCreated) {
    await cleanup(() => admin.query(`DROP ROLE IF EXISTS ${runtimeRole}`));
  }
  if (ownerCreated) {
    await cleanup(() => admin.query(`DROP ROLE IF EXISTS ${ownerRole}`));
  }
  await cleanup(() => admin.end());

  if (testFailed && cleanupErrors.length > 0) {
    throw new AggregateError(
      [testFailure, ...cleanupErrors],
      "ephemeral database test and cleanup both failed",
    );
  }
  if (testFailed) throw testFailure;
  if (cleanupErrors.length === 1) throw cleanupErrors[0];
  if (cleanupErrors.length > 1) {
    throw new AggregateError(cleanupErrors, "ephemeral database cleanup failed");
  }
  return result as T;
}

function makeLegacyEntries() {
  const payloads = [
    {
      orgDid: "did:qtrust:org:legacy-a",
      scanTarget: "legacy-a",
      findingsCount: 1,
      timestamp: "2025-01-01T00:00:00.000Z",
    },
    {
      orgDid: "did:qtrust:org:legacy-b",
      scanTarget: "legacy-b",
      findingsCount: 2,
    },
    { scanTarget: "legacy-no-org", findingsCount: 3 },
  ];
  let previousHash = GENESIS_HASH;
  return payloads.map((data, chainIndex) => {
    const base = { version: CURRENT_LEDGER_VERSION, data, previousHash, chainIndex };
    const integrityHash = computeIntegrityHash(base);
    previousHash = integrityHash;
    return { ...base, integrityHash };
  });
}

async function createLegacyEvidenceTable(owner: Pool): Promise<void> {
  await owner.query(`
    CREATE TABLE evidence_chain (
      chain_index    BIGINT PRIMARY KEY,
      version        TEXT NOT NULL,
      data           JSONB NOT NULL,
      previous_hash  TEXT NOT NULL,
      integrity_hash TEXT NOT NULL,
      created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
    )
  `);
}

async function installLegacyAppendOnlyTriggers(owner: Pool): Promise<void> {
  await owner.query(`
    CREATE OR REPLACE FUNCTION evidence_chain_append_only() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION '% is append-only (QT-20)', TG_TABLE_NAME;
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER evidence_chain_no_update BEFORE UPDATE ON evidence_chain
      FOR EACH ROW EXECUTE FUNCTION evidence_chain_append_only();
    CREATE TRIGGER evidence_chain_no_delete BEFORE DELETE ON evidence_chain
      FOR EACH ROW EXECUTE FUNCTION evidence_chain_append_only();
    CREATE TRIGGER evidence_chain_no_truncate BEFORE TRUNCATE ON evidence_chain
      FOR EACH STATEMENT EXECUTE FUNCTION evidence_chain_append_only();
  `);
}

async function insertLegacyEntries(
  owner: Pool,
  entries: ReturnType<typeof makeLegacyEntries>,
): Promise<void> {
  for (const entry of entries) {
    await owner.query(
      `INSERT INTO evidence_chain
         (chain_index, version, data, previous_hash, integrity_hash, created_at)
       VALUES ($1, $2, $3::jsonb, $4, $5, now() - interval '1 day')`,
      [
        entry.chainIndex,
        entry.version,
        JSON.stringify(entry.data),
        entry.previousHash,
        entry.integrityHash,
      ],
    );
  }
  await installLegacyAppendOnlyTriggers(owner);
}

let adminUrl = "";

describe.skipIf(!DOCKER_AVAILABLE)(
  "QT-60 evidence migration (ephemeral postgres:16-alpine)",
  () => {
    beforeAll(async () => {
      process.env.QTRUST_EVIDENCE_ORG_QUOTA = "100";
      process.env.QTRUST_EVIDENCE_ORG_DAILY_QUOTA = "100";
      process.env.QTRUST_EVIDENCE_MAX_CHAIN_ENTRIES = "1000";
      adminUrl = await startPostgres();
    }, 120_000);

    afterAll(() => {
      for (const key of ENV_KEYS) {
        const value = savedEnv[key];
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      try {
        docker(["rm", "-f", CONTAINER], 30_000);
      } catch {
        // The container may already be gone after an interrupted beforeAll.
      }
    }, 30_000);

    it("applies migration 016 idempotently to a legacy table and backfills org_id/index/triggers", async () => {
      await withTestDatabase(async ({ owner }) => {
        const entries = makeLegacyEntries();
        await createLegacyEvidenceTable(owner);
        await insertLegacyEntries(owner, entries);

        const before = await owner.query<{ column_name: string }>(
          `SELECT column_name FROM information_schema.columns
           WHERE table_schema = 'public' AND table_name = 'evidence_chain'`,
        );
        expect(before.rows.map((row) => row.column_name)).not.toContain("org_id");
        const oldTriggers = await owner.query<{ tgname: string }>(
          `SELECT tgname FROM pg_trigger
           WHERE tgrelid = 'public.evidence_chain'::regclass AND NOT tgisinternal
           ORDER BY tgname`,
        );
        expect(oldTriggers.rows.map((row) => row.tgname)).toEqual([
          "evidence_chain_no_delete",
          "evidence_chain_no_truncate",
          "evidence_chain_no_update",
        ]);

        await owner.query(MIGRATION_SQL);

        const migrated = await owner.query<{
          chain_index: string;
          data: Record<string, unknown>;
          org_id: string | null;
        }>(
          `SELECT chain_index, data, org_id FROM evidence_chain ORDER BY chain_index`,
        );
        expect(migrated.rows).toHaveLength(3);
        expect(migrated.rows.map((row) => Number(row.chain_index))).toEqual([0, 1, 2]);
        expect(migrated.rows.map((row) => row.org_id)).toEqual([
          "did:qtrust:org:legacy-a",
          "did:qtrust:org:legacy-b",
          null,
        ]);
        expect(migrated.rows.map((row) => row.data)).toEqual(entries.map((entry) => entry.data));

        const index = await owner.query<{ indexdef: string }>(
          `SELECT indexdef FROM pg_indexes
           WHERE schemaname = 'public'
             AND tablename = 'evidence_chain'
             AND indexname = 'evidence_chain_org_idx'`,
        );
        expect(index.rows).toHaveLength(1);
        expect(index.rows[0].indexdef).toContain("(org_id, chain_index)");

        const triggers = await owner.query<{ tgname: string }>(
          `SELECT tgname FROM pg_trigger
           WHERE tgrelid = 'public.evidence_chain'::regclass AND NOT tgisinternal
           ORDER BY tgname`,
        );
        expect(triggers.rows.map((row) => row.tgname)).toEqual([
          "evidence_chain_no_delete",
          "evidence_chain_no_truncate",
          "evidence_chain_no_update",
        ]);

        await owner.query(MIGRATION_SQL);
        const rerun = await owner.query<{ chain_index: string; org_id: string | null }>(
          `SELECT chain_index, org_id FROM evidence_chain ORDER BY chain_index`,
        );
        expect(rerun.rows.map((row) => row.org_id)).toEqual([
          "did:qtrust:org:legacy-a",
          "did:qtrust:org:legacy-b",
          null,
        ]);
        expect(rerun.rows).toHaveLength(3);
      });
    }, 60_000);

    it("lets a restricted DML-only role read/append/verify and fails closed without org_id", async () => {
      await withTestDatabase(async ({ admin, owner, runtimeUrl, runtimeRole, dbName, openStore }) => {
        const role = await admin.query<{
          rolsuper: boolean;
          rolcreatedb: boolean;
          rolcreaterole: boolean;
          rolreplication: boolean;
          rolbypassrls: boolean;
        }>(
          `SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls
           FROM pg_roles WHERE rolname = $1`,
          [runtimeRole],
        );
        expect(role.rows[0]).toEqual({
          rolsuper: false,
          rolcreatedb: false,
          rolcreaterole: false,
          rolreplication: false,
          rolbypassrls: false,
        });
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

        const entries = makeLegacyEntries();
        await createLegacyEvidenceTable(owner);
        await insertLegacyEntries(owner, entries);
        await owner.query(MIGRATION_SQL);
        await owner.query(`GRANT USAGE ON SCHEMA public TO ${runtimeRole}`);
        await owner.query(
          `GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON evidence_chain TO ${runtimeRole}`,
        );

        const store = openStore(runtimeUrl);
        expect(store.mode).toBe("postgres");
        expect(await store.count()).toBe(3);
        expect((await store.list()).map((entry) => entry.chainIndex)).toEqual([0, 1, 2]);
        expect((await store.listRecent(2)).map((entry) => entry.chainIndex)).toEqual([1, 2]);
        expect((await store.find(1))?.data).toMatchObject({ scanTarget: "legacy-b" });
        expect(await store.countForOrg("did:qtrust:org:legacy-a")).toBe(1);
        expect(await store.verifyBatched({ batchSize: 2 })).toMatchObject({
          valid: true,
          chainLength: 3,
          head: { chainIndex: 2 },
          snapshotThroughIndex: 2,
          verifiedThroughIndex: 2,
        });

        const appended = await store.append(
          { scanTarget: "runtime-write", orgDid: "did:qtrust:org:legacy-a" },
          { orgId: "did:qtrust:org:legacy-a" },
        );
        expect(appended.chainIndex).toBe(3);
        expect(appended.previousHash).toBe(entries[2].integrityHash);
        const persisted = await owner.query<{ org_id: string | null; data: unknown }>(
          `SELECT org_id, data FROM evidence_chain WHERE chain_index = 3`,
        );
        expect(persisted.rows[0]).toMatchObject({
          org_id: "did:qtrust:org:legacy-a",
          data: { scanTarget: "runtime-write" },
        });
        expect(await store.countForOrg("did:qtrust:org:legacy-a")).toBe(2);
        expect(await store.verifyBatched({ batchSize: 2 })).toMatchObject({
          valid: true,
          chainLength: 4,
        });

        const runtime = new pg.Client({ connectionString: runtimeUrl });
        await runtime.connect();
        try {
          await expect(
            runtime.query(`CREATE TABLE evidence_ddl_forbidden (id INTEGER)`),
          ).rejects.toThrow(/permission denied/i);
          await expect(
            runtime.query(`ALTER TABLE evidence_chain ADD COLUMN forbidden TEXT`),
          ).rejects.toThrow(/must be owner|permission denied/i);
        } finally {
          await runtime.end();
        }

        await owner.query(`ALTER TABLE evidence_chain DROP COLUMN org_id`);
        const outdated = openStore(runtimeUrl);
        await expect(outdated.list()).rejects.toMatchObject({
          code: "EVIDENCE_SCHEMA_OUTDATED",
        });
        await expect(outdated.list()).rejects.toThrow(/016_evidence_org_id\.sql/);
        await expect(outdated.append({ scanTarget: "must-not-write" })).rejects.toThrow(
          /016_evidence_org_id\.sql/,
        );
        const rows = await owner.query<{ n: number }>(
          `SELECT COUNT(*)::int AS n FROM evidence_chain`,
        );
        expect(rows.rows[0]?.n).toBe(4);
      });
    }, 60_000);

    it("closes Postgres evidence stores idempotently before dropping the database", async () => {
      await withTestDatabase(async ({ openStore, runtimeUrl }) => {
        const store = openStore(runtimeUrl);
        // Open a pooled session before closing; the non-force DROP in
        // withTestDatabase will fail if close leaves that session behind.
        await expect(store.count()).rejects.toMatchObject({
          code: "EVIDENCE_SCHEMA_OUTDATED",
        });
        await Promise.all([store.close(), store.close()]);
        await store.close();
      });
    }, 60_000);

    it("closes store pools when the test body throws", async () => {
      const failure = new Error("intentional failure-path teardown check");
      await expect(
        withTestDatabase(async ({ openStore, runtimeUrl }) => {
          const store = openStore(runtimeUrl);
          await expect(store.count()).rejects.toMatchObject({
            code: "EVIDENCE_SCHEMA_OUTDATED",
          });
          throw failure;
        }),
      ).rejects.toBe(failure);
    }, 60_000);
  },
);
