import { createHash, randomBytes } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";

const MIGRATION_DIR = fileURLToPath(new URL("./migrations/", import.meta.url));
const MIGRATION_LOCK_KEY = 710_269_001;
const OUTER_TRANSACTION_LINE = /^[ \t]*(?:BEGIN|COMMIT)[ \t]*;[ \t]*$/gim;
const LEGACY_MIGRATION_VERSIONS = new Set([
  "000_baseline",
  "001_dependency_scans",
  "002_enterprise_saas",
  "003_enterprise_auth",
  "004_enterprise_roles_expansion",
]);
// Tables created lazily by pre-runner services rather than by migrations
// 000-004. Legacy adoption must tolerate and preserve them without masking
// any migration-owned object.
const LEGACY_RUNTIME_OWNED_RELATIONS = new Set([
  "tenant_state_snapshots",
  "evidence_chain",
  "scan_history",
]);

export interface MigrationQueryResult {
  rows: Array<Record<string, unknown>>;
  rowCount: number | null;
}

export interface MigrationClient {
  query(text: string, values?: unknown[]): Promise<MigrationQueryResult>;
  release(): void;
}

export interface MigrationPool {
  connect(): Promise<MigrationClient>;
}

export interface MigrationFile {
  version: string;
  filePath: string;
}

export interface MigrationResult {
  applied: string[];
  skipped: string[];
  adopted: string[];
}

/** Ordered immutable migration set (000_baseline + numbered SQL files). */
export async function listMigrationFiles(
  migrationDir: string = MIGRATION_DIR,
): Promise<MigrationFile[]> {
  const names = (await readdir(migrationDir))
    .filter((name) => /^\d+.*\.sql$/.test(name))
    .sort();
  return names.map((name) => ({
    version: name.replace(/\.sql$/, ""),
    filePath: path.join(migrationDir, name),
  }));
}

function migrationChecksum(sql: string): string {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

function withoutOuterTransaction(sql: string): string {
  return sql.replace(OUTER_TRANSACTION_LINE, "").trim();
}

function quoteIdentifier(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

interface SchemaSnapshot {
  relations: string[];
  columns: string[];
  constraints: string[];
  indexes: string[];
  rls: string[];
  policies: string[];
}

function normalizeDefinition(definition: string, schema: string): string {
  const quoted = quoteIdentifier(schema);
  return definition.split(`${quoted}.`).join("").split(`${schema}.`).join("");
}

async function readSchemaSnapshot(
  client: MigrationClient,
  schema: string,
  options?: { ignoreLegacyRuntimeOwnedRelations?: boolean },
): Promise<SchemaSnapshot> {
  const ignored = (name: unknown): boolean =>
    options?.ignoreLegacyRuntimeOwnedRelations === true &&
    typeof name === "string" &&
    LEGACY_RUNTIME_OWNED_RELATIONS.has(name);
  const relations = await client.query(
    "SELECT c.relkind, c.relname, " +
      "(SELECT owner.relname FROM pg_depend d " +
      "JOIN pg_class owner ON owner.oid = d.refobjid " +
      "WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid " +
      "AND d.refclassid = 'pg_class'::regclass AND d.deptype IN ('a', 'i') " +
      "LIMIT 1) AS owner_table " +
      "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace " +
      "WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f') " +
      "AND c.relname <> 'schema_migrations' ORDER BY c.relkind, c.relname",
    [schema],
  );
  const columns = await client.query(
    "SELECT c.relname AS table_name, a.attname AS column_name, " +
      "format_type(a.atttypid, a.atttypmod) AS data_type, a.attnotnull, " +
      "pg_get_expr(d.adbin, d.adrelid) AS column_default " +
      "FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid " +
      "JOIN pg_namespace n ON n.oid = c.relnamespace " +
      "LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum " +
      "WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') " +
      "AND c.relname <> 'schema_migrations' AND a.attnum > 0 AND NOT a.attisdropped " +
      "ORDER BY c.relname, a.attnum",
    [schema],
  );
  const constraints = await client.query(
    "SELECT c.relname AS table_name, con.conname, con.contype, " +
      "pg_get_constraintdef(con.oid) AS definition " +
      "FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid " +
      "JOIN pg_namespace n ON n.oid = c.relnamespace " +
      "WHERE n.nspname = $1 AND c.relname <> 'schema_migrations' " +
      "ORDER BY c.relname, con.conname",
    [schema],
  );
  const indexes = await client.query(
    "SELECT t.relname AS table_name, i.relname AS index_name, " +
      "ix.indisunique, ix.indisprimary, pg_get_indexdef(ix.indexrelid) AS definition " +
      "FROM pg_index ix JOIN pg_class i ON i.oid = ix.indexrelid " +
      "JOIN pg_class t ON t.oid = ix.indrelid " +
      "JOIN pg_namespace n ON n.oid = t.relnamespace " +
      "WHERE n.nspname = $1 AND t.relname <> 'schema_migrations' " +
      "ORDER BY t.relname, i.relname",
    [schema],
  );
  const rls = await client.query(
    "SELECT c.relname AS table_name, c.relrowsecurity, c.relforcerowsecurity " +
      "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace " +
      "WHERE n.nspname = $1 AND c.relkind IN ('r', 'p') " +
      "AND c.relname <> 'schema_migrations' ORDER BY c.relname",
    [schema],
  );
  const policies = await client.query(
    "SELECT c.relname AS table_name, p.polname, p.polpermissive, p.polcmd::text AS polcmd, " +
      "array_to_string(p.polroles, ',') AS roles, " +
      "pg_get_expr(p.polqual, p.polrelid) AS qual, " +
      "pg_get_expr(p.polwithcheck, p.polrelid) AS with_check " +
      "FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid " +
      "JOIN pg_namespace n ON n.oid = c.relnamespace " +
      "WHERE n.nspname = $1 AND c.relname <> 'schema_migrations' " +
      "ORDER BY c.relname, p.polname",
    [schema],
  );

  return {
    relations: relations.rows
      .filter((row) => !ignored(row.relname) && !ignored(row.owner_table))
      .map((row) => JSON.stringify([row.relkind, row.relname])),
    columns: columns.rows
      .filter((row) => !ignored(row.table_name))
      .map((row) =>
        JSON.stringify([
          row.table_name,
          row.column_name,
          row.data_type,
          row.attnotnull,
          row.column_default,
        ]),
      ),
    constraints: constraints.rows
      .filter((row) => !ignored(row.table_name))
      .map((row) =>
        JSON.stringify([
          row.table_name,
          row.conname,
          row.contype,
          row.definition,
        ]),
      ),
    indexes: indexes.rows
      .filter((row) => !ignored(row.table_name))
      .map((row) =>
        JSON.stringify([
          row.table_name,
          row.index_name,
          row.indisunique,
          row.indisprimary,
          normalizeDefinition(String(row.definition), schema),
        ]),
      ),
    rls: rls.rows
      .filter((row) => !ignored(row.table_name))
      .map((row) =>
        JSON.stringify([
          row.table_name,
          row.relrowsecurity,
          row.relforcerowsecurity,
        ]),
      ),
    policies: policies.rows
      .filter((row) => !ignored(row.table_name))
      .map((row) =>
        JSON.stringify([
          row.table_name,
          row.polname,
          row.polpermissive,
          row.polcmd,
          row.roles,
          row.qual,
          row.with_check,
        ]),
      ),
  };
}

function describeItems(items: string[]): string {
  const shown = items.slice(0, 3).join("; ");
  return items.length > 3 ? `${shown}; +${items.length - 3} more` : shown;
}

function snapshotDifferences(
  actual: SchemaSnapshot,
  expected: SchemaSnapshot,
): string[] {
  const categories: Array<keyof SchemaSnapshot> = [
    "relations",
    "columns",
    "constraints",
    "indexes",
    "rls",
    "policies",
  ];
  const differences: string[] = [];
  for (const category of categories) {
    const actualItems = new Set(actual[category]);
    const expectedItems = new Set(expected[category]);
    const missing = expected[category].filter((item) => !actualItems.has(item));
    const unexpected = actual[category].filter(
      (item) => !expectedItems.has(item),
    );
    if (missing.length > 0 || unexpected.length > 0) {
      differences.push(
        `${category}: missing [${describeItems(missing)}], ` +
          `unexpected [${describeItems(unexpected)}]`,
      );
    }
  }
  return differences;
}

async function validateLegacySchema(
  client: MigrationClient,
  targetSchema: string,
  originalSearchPath: string,
  legacyFiles: MigrationFile[],
): Promise<void> {
  const targetSnapshot = await readSchemaSnapshot(client, targetSchema, {
    ignoreLegacyRuntimeOwnedRelations: true,
  });
  const scratchSchema = `qt85_verify_${process.pid}_${Date.now()}_${randomBytes(4).toString("hex")}`;
  const quotedScratch = quoteIdentifier(scratchSchema);
  await client.query(`CREATE SCHEMA ${quotedScratch}`);
  await client.query(`SET LOCAL search_path TO ${quotedScratch}`);
  for (const migration of legacyFiles) {
    const raw = await readFile(migration.filePath, "utf8");
    await client.query(withoutOuterTransaction(raw));
  }
  const expectedSnapshot = await readSchemaSnapshot(client, scratchSchema);
  const differences = snapshotDifferences(targetSnapshot, expectedSnapshot);
  if (differences.length > 0) {
    throw new Error(
      "Unversioned database schema is partially initialized or does not match " +
        "the supported legacy baseline; refusing to adopt or replay legacy DDL: " +
        differences.slice(0, 3).join("; "),
    );
  }
  await client.query(`DROP SCHEMA ${quotedScratch} CASCADE`);
  await client.query("SELECT set_config('search_path', $1, true)", [
    originalSearchPath,
  ]);
}

/**
 * QT-85: apply pending SQL migrations in version order under an advisory lock.
 * Each migration and its version/checksum row commit atomically. Previously
 * applied files with a changed checksum fail loudly instead of being modified
 * silently.
 */
export async function runMigrations(
  pool: MigrationPool,
  options?: { migrationDir?: string },
): Promise<MigrationResult> {
  const client = await pool.connect();
  try {
    await client.query("SELECT pg_advisory_lock($1::bigint)", [MIGRATION_LOCK_KEY]);
    await client.query(
      "CREATE TABLE IF NOT EXISTS schema_migrations (" +
        "version TEXT PRIMARY KEY, checksum TEXT NOT NULL, " +
        "applied_at TIMESTAMPTZ NOT NULL DEFAULT now())",
    );
    const existingRes = await client.query("SELECT version, checksum FROM schema_migrations");
    const existing = new Map<string, string>(
      existingRes.rows.map((row) => [String(row.version), String(row.checksum)]),
    );
    const files = await listMigrationFiles(options?.migrationDir);
    const applied: string[] = [];
    const skipped: string[] = [];
    const adopted: string[] = [];
    if (existing.size === 0) {
      const schemaRes = await client.query(
        "SELECT current_schema() AS schema, current_setting('search_path') AS search_path",
      );
      const targetSchema = schemaRes.rows[0]?.schema;
      const originalSearchPath = String(
        schemaRes.rows[0]?.search_path ?? targetSchema ?? "",
      );
      if (typeof targetSchema !== "string" || targetSchema.length === 0) {
        throw new Error("Database connection has no current schema; refusing to migrate");
      }
      const objectRes = await client.query(
        "SELECT COUNT(*)::int AS n FROM pg_class c " +
          "JOIN pg_namespace n ON n.oid = c.relnamespace " +
          "WHERE n.nspname = $1 AND c.relkind IN ('r', 'p', 'v', 'm', 'S', 'f') " +
          "AND c.relname <> 'schema_migrations'",
        [targetSchema],
      );
      const existingObjectCount = Number(objectRes.rows[0]?.n ?? 0);
      if (existingObjectCount > 0) {
        const legacyFiles = files.filter((file) =>
          LEGACY_MIGRATION_VERSIONS.has(file.version),
        );
        if (legacyFiles.length !== LEGACY_MIGRATION_VERSIONS.size) {
          throw new Error(
            "The immutable legacy migration baseline is incomplete; refusing to adopt " +
              "an unversioned database schema.",
          );
        }
        await client.query("BEGIN");
        try {
          await validateLegacySchema(
            client,
            targetSchema,
            originalSearchPath,
            legacyFiles,
          );
          for (const migration of legacyFiles) {
            const raw = await readFile(migration.filePath, "utf8");
            const checksum = migrationChecksum(raw);
            await client.query(
              "INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)",
              [migration.version, checksum],
            );
            existing.set(migration.version, checksum);
            adopted.push(migration.version);
          }
          await client.query("COMMIT");
        } catch (err) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw err;
        }
      }
    }

    for (const migration of files) {
      const raw = await readFile(migration.filePath, "utf8");
      const checksum = migrationChecksum(raw);
      const prior = existing.get(migration.version);
      if (prior !== undefined) {
        if (prior !== checksum) {
          throw new Error(
            `Migration checksum mismatch for ${migration.version}; refusing to continue`,
          );
        }
        if (!adopted.includes(migration.version)) {
          skipped.push(migration.version);
        }
        continue;
      }
      await client.query("BEGIN");
      try {
        await client.query(withoutOuterTransaction(raw));
        await client.query(
          "INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)",
          [migration.version, checksum],
        );
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      }
      applied.push(migration.version);
    }
    return { applied, skipped, adopted };
  } finally {
    await client
      .query("SELECT pg_advisory_unlock($1::bigint)", [MIGRATION_LOCK_KEY])
      .catch(() => undefined);
    client.release();
  }
}

/** CLI/deploy helper using a dedicated Pool. */
export async function runMigrationsFromUrl(
  connectionString: string,
  options?: { migrationDir?: string },
): Promise<MigrationResult> {
  const pool = new Pool({ connectionString, max: 2 });
  try {
    return await runMigrations(pool, options);
  } finally {
    await pool.end();
  }
}

async function main(): Promise<void> {
  const url = (
    process.env.QTRUST_MIGRATION_DB_URL ??
    process.env.QTRUST_PG_URL ??
    process.env.DATABASE_URL ??
    ""
  ).trim();
  if (!url) {
    console.error("QTRUST_MIGRATION_DB_URL or QTRUST_PG_URL is required for migrations");
    process.exitCode = 1;
    return;
  }
  const result = await runMigrationsFromUrl(url);
  console.log(JSON.stringify(result));
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((err) => {
    console.error("Database migration failed:", err);
    process.exitCode = 1;
  });
}
