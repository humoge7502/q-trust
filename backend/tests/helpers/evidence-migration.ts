import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";

const MIGRATION_PATH = fileURLToPath(
  new URL("../../src/db/migrations/016_evidence_org_id.sql", import.meta.url),
);

export function evidenceMigrationSql(table = "evidence_chain"): string {
  const sql = readFileSync(MIGRATION_PATH, "utf8");
  return table === "evidence_chain" ? sql : sql.replaceAll("evidence_chain", table);
}

export async function applyEvidenceMigration(
  pool: Pool,
  table = "evidence_chain",
): Promise<void> {
  await pool.query(evidenceMigrationSql(table));
}

export async function dropEvidenceTable(pool: Pool, table = "evidence_chain"): Promise<void> {
  await pool.query(`DROP TABLE IF EXISTS ${table} CASCADE`);
  await pool.query(`DROP FUNCTION IF EXISTS ${table}_append_only() CASCADE`);
}
