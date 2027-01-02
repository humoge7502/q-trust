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
// 000-004. Legacy adoption validates these tables against their exact runtime
// shapes when present instead of exempting them from comparison.
const LEGACY_RUNTIME_OWNED_RELATIONS = new Set([
  "tenant_state_snapshots",
  "evidence_chain",
  "scan_history",
]);
// Mirrors the lazy DDL in tenant-store.ts, evidence-store.ts and
// scan-history-store.ts so legacy adoption can reject drift on these tables.
const LEGACY_RUNTIME_OWNED_DDL: Record<string, string[]> = {
  tenant_state_snapshots: [
    "CREATE TABLE tenant_state_snapshots (" +
      "scope TEXT PRIMARY KEY, state JSONB NOT NULL, " +
      "updated_at TIMESTAMPTZ NOT NULL DEFAULT now())",
    "ALTER TABLE tenant_state_snapshots " +
      "ADD COLUMN version BIGINT NOT NULL DEFAULT 0",
  ],
  evidence_chain: [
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
  ],
  scan_history: [
    "CREATE TABLE scan_history (" +
      "id BIGSERIAL PRIMARY KEY, target_hash TEXT NOT NULL, " +
      "scan_type TEXT NOT NULL, findings_count INTEGER NOT NULL, " +
      "created_at TIMESTAMPTZ NOT NULL DEFAULT now())",
    "CREATE INDEX scan_history_created_idx ON scan_history (created_at DESC, id DESC)",
  ],
};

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

/** Coerce a PostgreSQL row value to text without object-default stringification. */
function pgText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return String(value);
  }
  if (value instanceof Date) return value.toISOString();
  return "";
}

interface SchemaSnapshot {
  relations: string[];
  columns: string[];
  constraints: string[];
  indexes: string[];
  rls: string[];
  policies: string[];
  triggers: string[];
  functions: string[];
}

function normalizeDefinition(definition: string, schema: string): string {
  const quoted = quoteIdentifier(schema);
  return definition.split(`${quoted}.`).join("").split(`${schema}.`).join("");
}

function normalizeRoutineDefinition(definition: string, schema: string): string {
  return normalizeDefinition(definition, schema).replace(/\s+/g, " ").trim();
}

async function readSchemaSnapshot(
  client: MigrationClient,
  schema: string,
): Promise<SchemaSnapshot> {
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

  const triggers = await client.query(
    "SELECT c.relname AS table_name, t.tgname, t.tgenabled::text AS enabled, " +
      "pg_get_triggerdef(t.oid) AS definition " +
      "FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid " +
      "JOIN pg_namespace n ON n.oid = c.relnamespace " +
      "WHERE n.nspname = $1 AND NOT t.tgisinternal " +
      "AND c.relname <> 'schema_migrations' " +
      "ORDER BY c.relname, t.tgname",
    [schema],
  );
  const functions = await client.query(
    "SELECT p.proname, pg_get_function_identity_arguments(p.oid) AS args, " +
      "pg_get_functiondef(p.oid) AS definition " +
      "FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace " +
      "WHERE n.nspname = $1 ORDER BY p.proname, args",
    [schema],
  );

  return {
    relations: relations.rows.map((row) =>
      JSON.stringify([row.relkind, row.relname, row.owner_table ?? null]),
    ),
    columns: columns.rows.map((row) =>
      JSON.stringify([
        row.table_name,
        row.column_name,
        row.data_type,
        row.attnotnull,
        row.column_default,
      ]),
    ),
    constraints: constraints.rows.map((row) =>
      JSON.stringify([
        row.table_name,
        row.conname,
        row.contype,
        row.definition,
      ]),
    ),
    indexes: indexes.rows.map((row) =>
      JSON.stringify([
        row.table_name,
        row.index_name,
        row.indisunique,
        row.indisprimary,
        normalizeDefinition(String(row.definition), schema),
      ]),
    ),
    rls: rls.rows.map((row) =>
      JSON.stringify([
        row.table_name,
        row.relrowsecurity,
        row.relforcerowsecurity,
      ]),
    ),
    policies: policies.rows.map((row) =>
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
    triggers: triggers.rows.map((row) =>
      JSON.stringify([
        row.table_name,
        row.tgname,
        // pg_get_triggerdef does not encode tgenabled ('O' origin, 'D'
        // disabled, 'R' replica, 'A' always). Compare it explicitly so a
        // disabled append-only trigger cannot be adopted as a valid baseline.
        row.enabled,
        normalizeRoutineDefinition(String(row.definition), schema),
      ]),
    ),
    functions: functions.rows.map((row) =>
      JSON.stringify([
        row.proname,
        pgText(row.args),
        normalizeRoutineDefinition(String(row.definition), schema),
      ]),
    ),
  };
}

function describeItems(items: string[]): string {
  const shown = items.slice(0, 3).join("; ");
  return items.length > 3 ? `${shown}; +${items.length - 3} more` : shown;
}

type SnapshotCategory = keyof SchemaSnapshot;

function runtimeOwnerFor(category: SnapshotCategory, item: string): string | null {
  const parsed = JSON.parse(item) as unknown[];
  if (category === "relations") {
    const owner = parsed[2];
    if (typeof owner === "string") return owner;
    return typeof parsed[1] === "string" ? parsed[1] : null;
  }
  if (category === "functions") {
    return parsed[0] === "evidence_chain_append_only" ? "evidence_chain" : null;
  }
  return typeof parsed[0] === "string" ? parsed[0] : null;
}

function partitionByRuntimeOwnership(
  category: SnapshotCategory,
  items: string[],
): { base: string[]; runtime: Map<string, string[]> } {
  const base: string[] = [];
  const runtime = new Map<string, string[]>();
  for (const item of items) {
    const owner = runtimeOwnerFor(category, item);
    if (owner !== null && LEGACY_RUNTIME_OWNED_RELATIONS.has(owner)) {
      const list = runtime.get(owner) ?? [];
      list.push(item);
      runtime.set(owner, list);
    } else {
      base.push(item);
    }
  }
  return { base, runtime };
}

function compareSnapshotItems(
  label: string,
  actualItems: string[],
  expectedItems: string[],
  differences: string[],
): void {
  const actualSet = new Set(actualItems);
  const expectedSet = new Set(expectedItems);
  const missing = expectedItems.filter((item) => !actualSet.has(item));
  const unexpected = actualItems.filter((item) => !expectedSet.has(item));
  if (missing.length > 0 || unexpected.length > 0) {
    differences.push(
      `${label}: missing [${describeItems(missing)}], ` +
        `unexpected [${describeItems(unexpected)}]`,
    );
  }
}

function snapshotDifferences(
  actual: SchemaSnapshot,
  expected: SchemaSnapshot,
): string[] {
  const presentRuntimeTables = new Set<string>();
  for (const item of actual.relations) {
    const [kind, name, owner] = JSON.parse(item) as [string, string, unknown];
    if ((kind === "r" || kind === "p") && LEGACY_RUNTIME_OWNED_RELATIONS.has(name)) {
      presentRuntimeTables.add(name);
    } else if (
      typeof owner === "string" &&
      LEGACY_RUNTIME_OWNED_RELATIONS.has(owner)
    ) {
      presentRuntimeTables.add(owner);
    }
  }
  const categories: SnapshotCategory[] = [
    "relations",
    "columns",
    "constraints",
    "indexes",
    "rls",
    "policies",
    "triggers",
    "functions",
  ];
  const differences: string[] = [];
  for (const category of categories) {
    const actualParts = partitionByRuntimeOwnership(category, actual[category]);
    const expectedParts = partitionByRuntimeOwnership(category, expected[category]);
    compareSnapshotItems(category, actualParts.base, expectedParts.base, differences);
    for (const table of presentRuntimeTables) {
      compareSnapshotItems(
        `${category} (runtime-owned ${table})`,
        actualParts.runtime.get(table) ?? [],
        expectedParts.runtime.get(table) ?? [],
        differences,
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
  const targetSnapshot = await readSchemaSnapshot(client, targetSchema);
  const scratchSchema = `qt85_verify_${process.pid}_${Date.now()}_${randomBytes(4).toString("hex")}`;
  const quotedScratch = quoteIdentifier(scratchSchema);
  await client.query(`CREATE SCHEMA ${quotedScratch}`);
  await client.query(`SET LOCAL search_path TO ${quotedScratch}`);
  for (const migration of legacyFiles) {
    const raw = await readFile(migration.filePath, "utf8");
    await client.query(withoutOuterTransaction(raw));
  }
  for (const statements of Object.values(LEGACY_RUNTIME_OWNED_DDL)) {
    for (const statement of statements) {
      await client.query(statement);
    }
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
      const originalSearchPath = pgText(schemaRes.rows[0]?.search_path ?? targetSchema);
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
