import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";

const MIGRATION_DIR = fileURLToPath(new URL("./migrations/", import.meta.url));
const SCHEMA_FILE = fileURLToPath(new URL("./schema.sql", import.meta.url));
const MIGRATION_LOCK_KEY = 710_269_001;
const OUTER_TRANSACTION_LINE = /^[ \t]*(?:BEGIN|COMMIT)[ \t]*;[ \t]*$/gim;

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
}

/** Ordered migration set: base schema first, then numbered SQL files. */
export async function listMigrationFiles(
  migrationDir: string = MIGRATION_DIR,
  schemaFile: string = SCHEMA_FILE,
): Promise<MigrationFile[]> {
  const files: MigrationFile[] = [{ version: "000_schema", filePath: schemaFile }];
  const names = (await readdir(migrationDir))
    .filter((name) => /^\d+.*\.sql$/.test(name))
    .sort();
  for (const name of names) {
    files.push({
      version: name.replace(/\.sql$/, ""),
      filePath: path.join(migrationDir, name),
    });
  }
  return files;
}

function migrationChecksum(sql: string): string {
  return createHash("sha256").update(sql, "utf8").digest("hex");
}

function withoutOuterTransaction(sql: string): string {
  return sql.replace(OUTER_TRANSACTION_LINE, "").trim();
}

/**
 * QT-85: apply pending SQL migrations in version order under an advisory lock.
 * Each migration and its version/checksum row commit atomically. Previously
 * applied files with a changed checksum fail loudly instead of being modified
 * silently.
 */
export async function runMigrations(
  pool: MigrationPool,
  options?: { migrationDir?: string; schemaFile?: string },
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
    const applied: string[] = [];
    const skipped: string[] = [];

    for (const migration of await listMigrationFiles(
      options?.migrationDir,
      options?.schemaFile,
    )) {
      const raw = await readFile(migration.filePath, "utf8");
      const checksum = migrationChecksum(raw);
      const prior = existing.get(migration.version);
      if (prior !== undefined) {
        if (prior !== checksum) {
          throw new Error(
            `Migration checksum mismatch for ${migration.version}; refusing to continue`,
          );
        }
        skipped.push(migration.version);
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
    return { applied, skipped };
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
  options?: { migrationDir?: string; schemaFile?: string },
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
