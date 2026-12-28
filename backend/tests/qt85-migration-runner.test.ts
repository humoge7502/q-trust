import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  listMigrationFiles,
  runMigrations,
  type MigrationClient,
  type MigrationPool,
  type MigrationQueryResult,
} from "../src/db/migrate.js";

const PG_TEST_URL = process.env.QTRUST_TEST_PG_URL ?? "";
const DB_DIR = fileURLToPath(new URL("../src/db/", import.meta.url));
const EXPECTED = [
  "000_baseline",
  "001_dependency_scans",
  "002_enterprise_saas",
  "003_enterprise_auth",
  "004_enterprise_roles_expansion",
];

class FakeMigrationClient implements MigrationClient {
  readonly queries: Array<{ sql: string; values: unknown[] }> = [];
  readonly versions = new Map<string, string>();

  async query(sql: string, values: unknown[] = []): Promise<MigrationQueryResult> {
    this.queries.push({ sql, values });
    if (/FROM schema_migrations/.test(sql)) {
      return {
        rows: [...this.versions.entries()].map(([version, checksum]) => ({ version, checksum })),
        rowCount: this.versions.size,
      };
    }
    if (/INSERT INTO schema_migrations/.test(sql)) {
      this.versions.set(String(values[0]), String(values[1]));
      return { rows: [], rowCount: 1 };
    }
    return { rows: [], rowCount: null };
  }

  release(): void {
    // no-op fake
  }
}

class FakeMigrationPool implements MigrationPool {
  constructor(readonly client: FakeMigrationClient) {}
  async connect(): Promise<MigrationClient> {
    return this.client;
  }
}

describe("QT-85 versioned migration runner", () => {
  it("applies ordered migrations once under an advisory lock and skips applied versions", async () => {
    expect((await listMigrationFiles()).map((entry) => entry.version)).toEqual(EXPECTED);
    const client = new FakeMigrationClient();
    const pool = new FakeMigrationPool(client);

    const first = await runMigrations(pool);
    expect(first).toEqual({ applied: EXPECTED, skipped: [], adopted: [] });
    expect(client.versions.size).toBe(EXPECTED.length);
    expect(client.queries.some((q) => q.sql.includes("pg_advisory_lock"))).toBe(true);
    expect(client.queries.some((q) => q.sql.includes("pg_advisory_unlock"))).toBe(true);

    const enterpriseInsert = client.queries.find((q) =>
      q.sql.includes("CREATE TABLE IF NOT EXISTS organizations"),
    );
    expect(enterpriseInsert).toBeDefined();
    expect(enterpriseInsert!.sql).not.toMatch(/^[ \t]*(?:BEGIN|COMMIT)[ \t]*;/m);

    const second = await runMigrations(pool);
    expect(second).toEqual({ applied: [], skipped: EXPECTED, adopted: [] });
    expect(client.versions.size).toBe(EXPECTED.length);
  });

  it("refuses a previously applied migration whose file checksum changed", async () => {
    const client = new FakeMigrationClient();
    const pool = new FakeMigrationPool(client);
    await runMigrations(pool);
    client.versions.set("001_dependency_scans", "not-the-original-checksum");
    await expect(runMigrations(pool)).rejects.toThrow(/checksum mismatch/i);
  });
});

describe.skipIf(!PG_TEST_URL)("QT-85 Postgres migration lifecycle", () => {
  it("migrates fresh and pre-existing schemas and records checksums idempotently", async () => {
    const pg = await import("pg");
    const stamp = `${process.pid}_${Date.now()}`;
    const freshSchema = `qt85_fresh_${stamp}`;
    const existingSchema = `qt85_existing_${stamp}`;
    const bootstrap = new pg.default.Pool({ connectionString: PG_TEST_URL });
    await bootstrap.query(`CREATE SCHEMA ${freshSchema}`);
    await bootstrap.query(`CREATE SCHEMA ${existingSchema}`);
    const freshPool = new pg.default.Pool({
      connectionString: PG_TEST_URL,
      options: `-c search_path=${freshSchema}`,
    });
    const existingPool = new pg.default.Pool({
      connectionString: PG_TEST_URL,
      options: `-c search_path=${existingSchema}`,
    });
    try {
      const fresh = await runMigrations(freshPool);
      expect(fresh).toEqual({ applied: EXPECTED, skipped: [], adopted: [] });
      const again = await runMigrations(freshPool);
      expect(again).toEqual({ applied: [], skipped: EXPECTED, adopted: [] });
      const count = await freshPool.query("SELECT COUNT(*)::int AS n FROM schema_migrations");
      expect(count.rows[0].n).toBe(EXPECTED.length);
      const orgTable = await freshPool.query("SELECT to_regclass('organizations') AS reg");
      expect(orgTable.rows[0].reg).toBeTruthy();

      await freshPool.query(
        "UPDATE schema_migrations SET checksum = 'bad-checksum' WHERE version = '001_dependency_scans'",
      );
      await expect(runMigrations(freshPool)).rejects.toThrow(/checksum mismatch/i);

      // Simulate an existing deployment initialized by docker-entrypoint-initdb.d:
      // schema + migrations were applied without a schema_migrations table.
      const schemaSql = readFileSync(path.join(DB_DIR, "schema.sql"), "utf8");
      await existingPool.query(schemaSql);
      for (const name of [
        "001_dependency_scans.sql",
        "002_enterprise_saas.sql",
        "003_enterprise_auth.sql",
        "004_enterprise_roles_expansion.sql",
      ]) {
        await existingPool.query(readFileSync(path.join(DB_DIR, "migrations", name), "utf8"));
      }
      await existingPool.query(
        "INSERT INTO organizations (id, slug, name, plan_tier, status) " +
          "VALUES ('legacy-org', 'legacy', 'Legacy', 'free', 'active')",
      );
      const adopted = await runMigrations(existingPool);
      expect(adopted).toEqual({ applied: [], skipped: [], adopted: EXPECTED });
      const preserved = await existingPool.query(
        "SELECT name FROM organizations WHERE id = 'legacy-org'",
      );
      expect(preserved.rows[0].name).toBe("Legacy");
      const adoptedAgain = await runMigrations(existingPool);
      expect(adoptedAgain).toEqual({ applied: [], skipped: EXPECTED, adopted: [] });
    } finally {
      await freshPool.end();
      await existingPool.end();
      await bootstrap.query(`DROP SCHEMA IF EXISTS ${freshSchema} CASCADE`);
      await bootstrap.query(`DROP SCHEMA IF EXISTS ${existingSchema} CASCADE`);
      await bootstrap.end();
    }
  }, 180_000);

  it("serializes concurrent runners on a fresh schema", async () => {
    const pg = await import("pg");
    const schema = `qt85_concurrent_${process.pid}_${Date.now()}`;
    const bootstrap = new pg.default.Pool({ connectionString: PG_TEST_URL });
    await bootstrap.query(`CREATE SCHEMA ${schema}`);
    const pool = new pg.default.Pool({
      connectionString: PG_TEST_URL,
      options: `-c search_path=${schema}`,
    });
    try {
      const [first, second] = await Promise.all([runMigrations(pool), runMigrations(pool)]);
      expect([...first.applied, ...second.applied].sort()).toEqual(
        [...EXPECTED].sort(),
      );
      expect([...first.skipped, ...second.skipped].sort()).toEqual(
        [...EXPECTED].sort(),
      );
      const count = await pool.query("SELECT COUNT(*)::int AS n FROM schema_migrations");
      expect(count.rows[0].n).toBe(EXPECTED.length);
    } finally {
      await pool.end();
      await bootstrap.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await bootstrap.end();
    }
  }, 180_000);

  it("refuses a partially initialized unversioned schema without replaying DDL", async () => {
    const pg = await import("pg");
    const schema = `qt85_partial_${process.pid}_${Date.now()}`;
    const bootstrap = new pg.default.Pool({ connectionString: PG_TEST_URL });
    await bootstrap.query(`CREATE SCHEMA ${schema}`);
    const pool = new pg.default.Pool({
      connectionString: PG_TEST_URL,
      options: `-c search_path=${schema}`,
    });
    try {
      await pool.query(readFileSync(path.join(DB_DIR, "schema.sql"), "utf8"));
      await pool.query(
        readFileSync(path.join(DB_DIR, "migrations", "002_enterprise_saas.sql"), "utf8"),
      );
      await expect(runMigrations(pool)).rejects.toThrow(/partially initialized/i);
    } finally {
      await pool.end();
      await bootstrap.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await bootstrap.end();
    }
  }, 180_000);
});
