import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";

const MIGRATION_PATH = fileURLToPath(
  new URL("../../src/db/migrations/020_scan_history_operation_id.sql", import.meta.url),
);

export function scanHistoryMigrationSql(table = "scan_history"): string {
  const sql = readFileSync(MIGRATION_PATH, "utf8");
  return table === "scan_history" ? sql : sql.replaceAll("scan_history", table);
}

export async function applyScanHistoryMigration(
  pool: Pool,
  table = "scan_history",
): Promise<void> {
  await pool.query(scanHistoryMigrationSql(table));
}
