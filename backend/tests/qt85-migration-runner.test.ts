import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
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
const BASELINE = [
  "000_baseline",
  "001_dependency_scans",
  "002_enterprise_saas",
  "003_enterprise_auth",
  "004_enterprise_roles_expansion",
];
// Later PRs add migrations after the immutable legacy baseline. Derive the
// full ordered set from disk so the foundation tests do not fail merely
// because another migration has landed after 004.
const EXPECTED = readdirSync(path.join(DB_DIR, "migrations"))
  .filter((name) => /^\d+.*\.sql$/.test(name))
  .sort()
  .map((name) => name.replace(/\.sql$/, ""));
const POST_BASELINE = EXPECTED.filter((version) => !BASELINE.includes(version));
const RUNTIME_OWNED_DDL = [
  "CREATE TABLE tenant_state_snapshots (" +
    "scope TEXT PRIMARY KEY, state JSONB NOT NULL, " +
    "updated_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  "ALTER TABLE tenant_state_snapshots ADD COLUMN version BIGINT NOT NULL DEFAULT 0",
  "CREATE TABLE evidence_chain (" +
    "chain_index BIGINT PRIMARY KEY, version TEXT NOT NULL, " +
    "data JSONB NOT NULL, previous_hash TEXT NOT NULL, " +
    "integrity_hash TEXT NOT NULL, " +
    "created_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  "CREATE OR REPLACE FUNCTION evidence_chain_append_only() RETURNS trigger AS $$ " +
    "BEGIN RAISE EXCEPTION '% is append-only (QT-20)', TG_TABLE_NAME; END; " +
    "$$ LANGUAGE plpgsql",
  "CREATE TRIGGER evidence_chain_no_update BEFORE UPDATE ON evidence_chain " +
    "FOR EACH ROW EXECUTE FUNCTION evidence_chain_append_only()",
  "CREATE TRIGGER evidence_chain_no_delete BEFORE DELETE ON evidence_chain " +
    "FOR EACH ROW EXECUTE FUNCTION evidence_chain_append_only()",
  "CREATE TRIGGER evidence_chain_no_truncate BEFORE TRUNCATE ON evidence_chain " +
    "FOR EACH STATEMENT EXECUTE FUNCTION evidence_chain_append_only()",
  "CREATE TABLE scan_history (" +
    "id BIGSERIAL PRIMARY KEY, target_hash TEXT NOT NULL, " +
    "scan_type TEXT NOT NULL, findings_count INTEGER NOT NULL, " +
    "created_at TIMESTAMPTZ NOT NULL DEFAULT now())",
  "CREATE INDEX scan_history_created_idx ON scan_history (created_at DESC, id DESC)",
];

const LEGACY_MIGRATION_FILES = [
  "001_dependency_scans.sql",
  "002_enterprise_saas.sql",
  "003_enterprise_auth.sql",
  "004_enterprise_roles_expansion.sql",
];

class FakeMigrationClient implements MigrationClient {
  readonly queries: Array<{ sql: string; values: unknown[] }> = [];
  readonly versions = new Map<string, string>();

  async query(sql: string, values: unknown[] = []): Promise<MigrationQueryResult> {
    this.queries.push({ sql, values });
    if (/SELECT current_schema\(\)/.test(sql)) {
      return {
        rows: [{ schema: "fake_schema", search_path: "fake_schema" }],
        rowCount: 1,
      };
    }
    if (/SELECT COUNT\(\*\)::int AS n FROM pg_class/.test(sql)) {
      return { rows: [{ n: 0 }], rowCount: 1 };
    }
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
      for (const name of LEGACY_MIGRATION_FILES) {
        await existingPool.query(readFileSync(path.join(DB_DIR, "migrations", name), "utf8"));
      }
      // These three tables were created lazily by the pre-runner application,
      // not by migrations 000-004. Adoption must tolerate and preserve them,
      // but validate their exact shapes when present.
      for (const statement of RUNTIME_OWNED_DDL) {
        await existingPool.query(statement);
      }
      await existingPool.query(
        "INSERT INTO organizations (id, slug, name, plan_tier, status) " +
          "VALUES ('legacy-org', 'legacy', 'Legacy', 'free', 'active')",
      );
      await existingPool.query(
        "INSERT INTO tenant_state_snapshots (scope, state, version) " +
          "VALUES ('singleton', '{\"organizations\":[\"preserved\"]}'::jsonb, 7)",
      );
      const adopted = await runMigrations(existingPool);
      expect(adopted).toEqual({ applied: POST_BASELINE, skipped: [], adopted: BASELINE });
      const preserved = await existingPool.query(
        "SELECT name FROM organizations WHERE id = 'legacy-org'",
      );
      expect(preserved.rows[0].name).toBe("Legacy");
      const preservedSnapshot = await existingPool.query(
        "SELECT state, version FROM tenant_state_snapshots WHERE scope = 'singleton'",
      );
      expect(preservedSnapshot.rows[0]).toEqual({
        state: { organizations: ["preserved"] },
        version: "7",
      });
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

  it("rolls back an interrupted legacy adoption and adopts cleanly on restart", async () => {
    const pg = await import("pg");
    const schema = `qt85_interrupted_${process.pid}_${Date.now()}`;
    const bootstrap = new pg.default.Pool({ connectionString: PG_TEST_URL });
    await bootstrap.query(`CREATE SCHEMA ${schema}`);
    const targetPool = new pg.default.Pool({
      connectionString: PG_TEST_URL,
      options: `-c search_path=${schema}`,
    });
    try {
      await targetPool.query(readFileSync(path.join(DB_DIR, "schema.sql"), "utf8"));
      for (const name of LEGACY_MIGRATION_FILES) {
        await targetPool.query(
          readFileSync(path.join(DB_DIR, "migrations", name), "utf8"),
        );
      }

      let adoptionInserts = 0;
      const interruptingPool: MigrationPool = {
        async connect(): Promise<MigrationClient> {
          const client = await targetPool.connect();
          return {
            async query(sql: string, values?: unknown[]): Promise<MigrationQueryResult> {
              if (/INSERT INTO schema_migrations/.test(sql)) {
                adoptionInserts += 1;
                if (adoptionInserts === 2) {
                  throw new Error("simulated interruption during adoption");
                }
              }
              return client.query(sql, values);
            },
            release(): void {
              client.release();
            },
          };
        },
      };

      await expect(runMigrations(interruptingPool)).rejects.toThrow(
        /simulated interruption during adoption/,
      );
      const interrupted = await targetPool.query(
        "SELECT COUNT(*)::int AS n FROM schema_migrations",
      );
      expect(interrupted.rows[0].n).toBe(0);

      const restarted = await runMigrations(targetPool);
      expect(restarted).toEqual({ applied: POST_BASELINE, skipped: [], adopted: BASELINE });
      const committed = await targetPool.query(
        "SELECT version FROM schema_migrations ORDER BY version",
      );
      expect(committed.rows.map((row) => row.version)).toEqual(EXPECTED);
    } finally {
      await targetPool.end();
      await bootstrap.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await bootstrap.end();
    }
  }, 180_000);

  it("rejects legacy databases with missing tables, columns, indexes or policies", async () => {
    const pg = await import("pg");
    const stamp = `${process.pid}_${Date.now()}`;
    const bootstrap = new pg.default.Pool({ connectionString: PG_TEST_URL });
    const corruptions = [
      { name: "table", sql: "DROP TABLE usage_records CASCADE" },
      { name: "column", sql: "ALTER TABLE users DROP COLUMN email_verified" },
      { name: "index", sql: "DROP INDEX idx_assets_org" },
      { name: "policy", sql: "DROP POLICY tenant_isolation_projects ON projects" },
      { name: "unexpected table", sql: "CREATE TABLE unexpected_legacy_table (id INT)" },
    ];
    try {
      for (const [index, corruption] of corruptions.entries()) {
        const schema = `qt85_missing_${stamp}_${index}`;
        await bootstrap.query(`CREATE SCHEMA ${schema}`);
        const pool = new pg.default.Pool({
          connectionString: PG_TEST_URL,
          options: `-c search_path=${schema}`,
        });
        try {
          await pool.query(readFileSync(path.join(DB_DIR, "schema.sql"), "utf8"));
          for (const name of LEGACY_MIGRATION_FILES) {
            await pool.query(
              readFileSync(path.join(DB_DIR, "migrations", name), "utf8"),
            );
          }
          await pool.query(corruption.sql);
          await expect(runMigrations(pool), `missing ${corruption.name}`).rejects.toThrow(
            /partially initialized|does not match the supported legacy baseline/i,
          );
          const versions = await pool.query(
            "SELECT COUNT(*)::int AS n FROM schema_migrations",
          );
          expect(versions.rows[0].n).toBe(0);
        } finally {
          await pool.end();
          await bootstrap.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        }
      }
    } finally {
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

  it("refuses drifted runtime-owned tables and unexpected triggers or functions", async () => {
    const pg = await import("pg");
    const stamp = `${process.pid}_${Date.now()}`;
    const bootstrap = new pg.default.Pool({ connectionString: PG_TEST_URL });
    const corruptions = [
      {
        name: "unexpected column on a runtime-owned table",
        sql: "ALTER TABLE tenant_state_snapshots ADD COLUMN unexpected TEXT",
      },
      {
        name: "unexpected trigger on a runtime-owned table",
        sql:
          "CREATE TRIGGER evidence_chain_extra AFTER UPDATE ON evidence_chain " +
          "FOR EACH ROW EXECUTE FUNCTION evidence_chain_append_only()",
      },
      {
        name: "disabled append-only trigger",
        sql: "ALTER TABLE evidence_chain DISABLE TRIGGER evidence_chain_no_update",
      },
      {
        name: "unexpected trigger on a migration-owned table",
        sql:
          "CREATE FUNCTION qt85_evil_trigger() RETURNS trigger AS $$ " +
          "BEGIN RETURN NEW; END; $$ LANGUAGE plpgsql; " +
          "CREATE TRIGGER qt85_evil BEFORE INSERT ON organizations " +
          "FOR EACH ROW EXECUTE FUNCTION qt85_evil_trigger()",
      },
      {
        name: "unexpected standalone function",
        sql: "CREATE FUNCTION qt85_evil_fn() RETURNS int AS $$ SELECT 1 $$ LANGUAGE sql",
      },
    ];
    try {
      for (const [index, corruption] of corruptions.entries()) {
        const schema = `qt85_runtime_drift_${stamp}_${index}`;
        await bootstrap.query(`CREATE SCHEMA ${schema}`);
        const pool = new pg.default.Pool({
          connectionString: PG_TEST_URL,
          options: `-c search_path=${schema}`,
        });
        try {
          await pool.query(readFileSync(path.join(DB_DIR, "schema.sql"), "utf8"));
          for (const name of LEGACY_MIGRATION_FILES) {
            await pool.query(
              readFileSync(path.join(DB_DIR, "migrations", name), "utf8"),
            );
          }
          for (const statement of RUNTIME_OWNED_DDL) {
            await pool.query(statement);
          }
          await pool.query(corruption.sql);
          await expect(runMigrations(pool), corruption.name).rejects.toThrow(
            /partially initialized|does not match the supported legacy baseline/i,
          );
          const versions = await pool.query(
            "SELECT COUNT(*)::int AS n FROM schema_migrations",
          );
          expect(versions.rows[0].n).toBe(0);
        } finally {
          await pool.end();
          await bootstrap.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        }
      }
    } finally {
      await bootstrap.end();
    }
  }, 180_000);

  it("rejects adoption while an append-only trigger is disabled, then adopts after re-enabling it", async () => {
    const pg = await import("pg");
    const stamp = `${process.pid}_${Date.now()}`;
    const bootstrap = new pg.default.Pool({ connectionString: PG_TEST_URL });
    const triggerNames = [
      "evidence_chain_no_update",
      "evidence_chain_no_delete",
      "evidence_chain_no_truncate",
    ];
    try {
      for (const [index, triggerName] of triggerNames.entries()) {
        const schema = `qt85_trigger_state_${stamp}_${index}`;
        await bootstrap.query(`CREATE SCHEMA ${schema}`);
        const pool = new pg.default.Pool({
          connectionString: PG_TEST_URL,
          options: `-c search_path=${schema}`,
        });
        try {
          await pool.query(readFileSync(path.join(DB_DIR, "schema.sql"), "utf8"));
          for (const name of LEGACY_MIGRATION_FILES) {
            await pool.query(
              readFileSync(path.join(DB_DIR, "migrations", name), "utf8"),
            );
          }
          for (const statement of RUNTIME_OWNED_DDL) {
            await pool.query(statement);
          }
          await pool.query(
            `ALTER TABLE evidence_chain DISABLE TRIGGER ${triggerName}`,
          );
          await expect(runMigrations(pool), `disabled ${triggerName}`).rejects.toThrow(
            /partially initialized|does not match the supported legacy baseline/i,
          );
          const rejected = await pool.query(
            "SELECT COUNT(*)::int AS n FROM schema_migrations",
          );
          expect(rejected.rows[0].n).toBe(0);
          const disabled = await pool.query(
            "SELECT tgenabled FROM pg_trigger " +
              "WHERE tgname = $1 AND tgrelid = 'evidence_chain'::regclass",
            [triggerName],
          );
          expect(disabled.rows[0].tgenabled).toBe("D");

          await pool.query(
            `ALTER TABLE evidence_chain ENABLE TRIGGER ${triggerName}`,
          );
          const reenabled = await runMigrations(pool);
          expect(reenabled).toEqual({ applied: POST_BASELINE, skipped: [], adopted: BASELINE });
          const adopted = await pool.query(
            "SELECT version FROM schema_migrations ORDER BY version",
          );
          expect(adopted.rows.map((row) => row.version)).toEqual(EXPECTED);
        } finally {
          await pool.end();
          await bootstrap.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
        }
      }
    } finally {
      await bootstrap.end();
    }
  }, 180_000);

  it("adopts the pre-org_id baseline before applying a later evidence_chain migration", async () => {
    const pg = await import("pg");
    const stamp = `${process.pid}_${Date.now()}`;
    const schema = `qt85_org_compose_${stamp}`;
    const bootstrap = new pg.default.Pool({ connectionString: PG_TEST_URL });
    const migrationDir = await mkdtemp(path.join(tmpdir(), "qt85-compose-"));
    await bootstrap.query(`CREATE SCHEMA ${schema}`);
    const pool = new pg.default.Pool({
      connectionString: PG_TEST_URL,
      options: `-c search_path=${schema}`,
    });
    try {
      await pool.query(readFileSync(path.join(DB_DIR, "schema.sql"), "utf8"));
      for (const name of LEGACY_MIGRATION_FILES) {
        await pool.query(
          readFileSync(path.join(DB_DIR, "migrations", name), "utf8"),
        );
      }
      for (const statement of RUNTIME_OWNED_DDL) {
        await pool.query(statement);
      }
      for (const name of ["000_baseline.sql", ...LEGACY_MIGRATION_FILES]) {
        await writeFile(
          path.join(migrationDir, name),
          readFileSync(path.join(DB_DIR, "migrations", name)),
        );
      }
      // Synthetic #389 composition: migration 016 lands after legacy
      // adoption has validated and recorded the pre-org_id baseline.
      await writeFile(
        path.join(migrationDir, "016_evidence_org_id.sql"),
        [
          "ALTER TABLE evidence_chain ADD COLUMN IF NOT EXISTS org_id TEXT;",
          "CREATE INDEX IF NOT EXISTS evidence_chain_org_idx " +
            "ON evidence_chain (org_id, chain_index);",
          "",
        ].join("\n"),
      );

      const composed = await runMigrations(pool, { migrationDir });
      expect(composed).toEqual({
        applied: ["016_evidence_org_id"],
        skipped: [],
        adopted: BASELINE,
      });
      const orgColumn = await pool.query(
        "SELECT data_type, is_nullable FROM information_schema.columns " +
          "WHERE table_schema = $1 AND table_name = 'evidence_chain' " +
          "AND column_name = 'org_id'",
        [schema],
      );
      expect(orgColumn.rows[0]).toEqual({ data_type: "text", is_nullable: "YES" });
      const orgIndex = await pool.query(
        "SELECT indexname FROM pg_indexes " +
          "WHERE schemaname = $1 AND tablename = 'evidence_chain' " +
          "AND indexname = 'evidence_chain_org_idx'",
        [schema],
      );
      expect(orgIndex.rows[0]?.indexname).toBe("evidence_chain_org_idx");

      const rerun = await runMigrations(pool, { migrationDir });
      expect(rerun).toEqual({
        applied: [],
        skipped: [...BASELINE, "016_evidence_org_id"],
        adopted: [],
      });
    } finally {
      await pool.end();
      await bootstrap.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await bootstrap.end();
      await rm(migrationDir, { recursive: true, force: true });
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
