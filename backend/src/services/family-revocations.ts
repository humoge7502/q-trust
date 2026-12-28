/**
 * QT-108: authoritative refresh-family revocation records.
 *
 * Redis is the fast shared marker, but a failed marker write during logout
 * must not make a revoked family acceptable again when Redis recovers (an
 * absent Redis key is not evidence of "not revoked"). The database row is the
 * durable source of truth; verification consults it whenever the Redis marker
 * is absent and repairs the marker opportunistically.
 */
import { pool as pgPool } from "./indexer.js";

export interface FamilyRevocationStore {
  record(familyId: string, expiresAtSeconds: number): Promise<void>;
  isRevoked(familyId: string): Promise<boolean>;
}

export interface FamilyRevocationDb {
  query(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: Record<string, unknown>[]; rowCount?: number | null }>;
}

const TABLE = "enterprise_family_revocations";

export function createFamilyRevocationStore(db: FamilyRevocationDb): FamilyRevocationStore {
  let schemaReady: Promise<void> | null = null;
  function ensureSchema(): Promise<void> {
    if (!schemaReady) {
      schemaReady = db
        .query(
          `CREATE TABLE IF NOT EXISTS ${TABLE} (
             family_id TEXT PRIMARY KEY,
             expires_at TIMESTAMPTZ NOT NULL,
             revoked_at TIMESTAMPTZ NOT NULL DEFAULT now()
           )`,
        )
        .then(() => undefined)
        .catch((err) => {
          schemaReady = null;
          throw err;
        });
    }
    return schemaReady;
  }

  return {
    async record(familyId, expiresAtSeconds) {
      await ensureSchema();
      await db.query(
        `INSERT INTO ${TABLE} (family_id, expires_at) VALUES ($1, to_timestamp($2))
         ON CONFLICT (family_id) DO UPDATE
           SET expires_at = GREATEST(${TABLE}.expires_at, EXCLUDED.expires_at)`,
        [familyId, expiresAtSeconds],
      );
    },
    async isRevoked(familyId) {
      await ensureSchema();
      const res = await db.query(
        `SELECT 1 FROM ${TABLE} WHERE family_id = $1 AND expires_at > now() LIMIT 1`,
        [familyId],
      );
      return res.rows.length > 0;
    },
  };
}

let override: FamilyRevocationStore | null | undefined;
let defaultStore: FamilyRevocationStore | null | undefined;

export function getFamilyRevocationStore(): FamilyRevocationStore | null {
  if (override !== undefined) return override;
  if (pgPool === null) return null;
  if (defaultStore === undefined) {
    defaultStore = createFamilyRevocationStore(pgPool as unknown as FamilyRevocationDb);
  }
  return defaultStore;
}

/** Test seam: `undefined` restores the Postgres-backed default; `null` disables. */
export function setFamilyRevocationStoreForTests(
  store: FamilyRevocationStore | null | undefined,
): void {
  override = store;
}
