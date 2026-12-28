import { existsSync } from "node:fs";
import { FileKmsStateStore } from "./kms-file-store.js";

/**
 * Durable KMS key custody storage.
 *
 * Production uses the PostgreSQL store: every key allocation/rotation runs
 * inside a transaction holding a per-ring advisory lock and a row lock, and
 * `(ring_id, version)` is unique. Independent replicas therefore converge on
 * the same active key instead of generating competing key material, and a
 * concurrent rotation advances to the next version rather than overwriting a
 * newer pointer.
 *
 * The file store is retained only for local development and tests. It takes an
 * exclusive process lock so two processes cannot share a state volume, and it
 * refuses to silently replace an established state file.
 */

export type KeyStatus = "active" | "decrypt-only";
export type KmsInitMode = "bootstrap" | "existing";

export interface WrappedKeyMaterial {
  iv: string;
  tag: string;
  ciphertext: string;
}

export interface StoredKeyVersion {
  keyId: string;
  ringId: string;
  version: number;
  createdAt: string;
  status: KeyStatus;
  wrapped: WrappedKeyMaterial;
}

export interface KmsStateStoreInitOptions {
  /** Wrap a legacy deterministic key row in memory before it is served. */
  wrapLegacyKey?: (row: StoredKeyVersion) => WrappedKeyMaterial;
}

export interface KmsStateStore {
  readonly mode: "postgres" | "file";
  init(options?: KmsStateStoreInitOptions): Promise<{ needsBootstrap: boolean }>;
  getKey(keyId: string): Promise<StoredKeyVersion | null>;
  getActiveKey(ringId: string): Promise<StoredKeyVersion | null>;
  getOrCreateActiveKey(
    ringId: string,
    createKey: (version: number) => StoredKeyVersion,
  ): Promise<StoredKeyVersion>;
  rotateRing(
    ringId: string,
    createKey: (version: number) => StoredKeyVersion,
  ): Promise<StoredKeyVersion>;
  listKeys(ringId: string): Promise<StoredKeyVersion[]>;
  listAllKeys(): Promise<StoredKeyVersion[]>;
}

export const KEY_ID_PATTERN = /^qtrust-kms-(?:org-([A-Za-z0-9-]+)-)?v(\d+)$/;
export const ORG_ID_PATTERN = /^[A-Za-z0-9-]+$/;

export const GLOBAL_RING_ID = "global";

export function ringIdOfKeyId(keyId: string): string | null {
  const match = KEY_ID_PATTERN.exec(keyId);
  if (!match) return null;
  return match[1] ?? GLOBAL_RING_ID;
}

export function versionOfKeyId(keyId: string): number {
  const match = KEY_ID_PATTERN.exec(keyId);
  return match ? Number(match[2]) : 0;
}

export function keyIdForRing(ringId: string, version: number): string {
  return ringId === GLOBAL_RING_ID
    ? `qtrust-kms-v${version}`
    : `qtrust-kms-org-${ringId}-v${version}`;
}

export function parseInitMode(raw: string | undefined): KmsInitMode {
  const value = raw?.trim();
  if (!value) return "existing";
  if (value === "bootstrap" || value === "existing") return value;
  throw new Error("QTRUST_KMS_INIT_MODE must be 'bootstrap' or 'existing'");
}

export function validateWrapped(raw: unknown): WrappedKeyMaterial {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("KMS state contains invalid wrapped key material");
  }
  const record = raw as Record<string, unknown>;
  if (
    typeof record.iv !== "string" ||
    typeof record.tag !== "string" ||
    typeof record.ciphertext !== "string"
  ) {
    throw new Error("KMS state contains invalid wrapped key material");
  }
  return { iv: record.iv, tag: record.tag, ciphertext: record.ciphertext };
}

export function validateKeyForRing(key: StoredKeyVersion, ringId: string, version: number): void {
  if (
    key.ringId !== ringId ||
    key.version !== version ||
    key.keyId !== keyIdForRing(ringId, version) ||
    key.status !== "active"
  ) {
    throw new Error("KMS state returned an invalid key version");
  }
  validateWrapped(key.wrapped);
}


export interface KmsPgResult {
  rows: Array<Record<string, unknown>>;
  rowCount: number | null;
}

export interface KmsPgClient {
  query(text: string, params?: unknown[]): Promise<KmsPgResult>;
  release(): void;
}

export interface KmsPgPool {
  query(text: string, params?: unknown[]): Promise<KmsPgResult>;
  connect(): Promise<KmsPgClient>;
}

const KMS_RING_LOCK_NAMESPACE = 7_326_005;

function mapKeyRow(row: Record<string, unknown>): StoredKeyVersion {
  const keyId = row.key_id;
  const ringId = row.ring_id;
  const version = Number(row.version);
  const status = row.status;
  const createdAt = row.created_at;
  if (
    typeof keyId !== "string" ||
    typeof ringId !== "string" ||
    !Number.isSafeInteger(version) ||
    version < 1 ||
    (status !== "active" && status !== "decrypt-only") ||
    !(createdAt instanceof Date) &&
      typeof createdAt !== "string"
  ) {
    throw new Error("KMS shared state contains invalid key metadata");
  }
  if (ringIdOfKeyId(keyId) !== ringId || keyIdForRing(ringId, version) !== keyId) {
    throw new Error("KMS shared state contains mismatched key identifiers");
  }
  return {
    keyId,
    ringId,
    version,
    createdAt: createdAt instanceof Date ? createdAt.toISOString() : createdAt,
    status,
    wrapped: validateWrapped(row.wrapped_material),
  };
}

const KEY_COLUMNS =
  "key_id, ring_id, version, status, created_at, wrapped_material";

/**
 * Shared PostgreSQL-backed KMS state. The migration creates the tables; this
 * store deliberately performs no DDL so the restricted application role only
 * needs table privileges granted by the migration/operator.
 */
export class PostgresKmsStateStore implements KmsStateStore {
  readonly mode = "postgres" as const;
  private readonly initMode: KmsInitMode;

  constructor(
    private readonly pool: KmsPgPool,
    initModeRaw: string | undefined = undefined,
    private readonly legacyStatePath: string | null = null,
    private readonly now: () => Date = () => new Date(),
  ) {
    this.initMode = parseInitMode(initModeRaw);
  }

  async init(options: KmsStateStoreInitOptions = {}): Promise<{ needsBootstrap: boolean }> {
    try {
      await this.pool.query("SELECT ring_id FROM kms_key_rings LIMIT 1");
      await this.pool.query("SELECT key_id FROM kms_key_versions LIMIT 1");
    } catch (err) {
      throw new Error(
        "KMS shared state is unavailable or migration 006_kms_key_state.sql has not been applied: " +
          (err as Error).message,
      );
    }
    const rings = await this.pool.query("SELECT ring_id FROM kms_key_rings");
    if (rings.rows.length > 0) {
      const global = await this.getActiveKey(GLOBAL_RING_ID);
      if (!global) {
        throw new Error("KMS shared state is missing the global active key");
      }
      return { needsBootstrap: false };
    }
    const orphanKeys = await this.pool.query("SELECT key_id FROM kms_key_versions LIMIT 1");
    if (orphanKeys.rows.length > 0) {
      throw new Error("KMS shared state has key versions without any ring");
    }
    if (this.legacyStatePath && existsSync(this.legacyStatePath)) {
      // Upgrade path from the earlier single-host state file: import its
      // wrapped/derived rows once, transactionally, before treating the
      // database as empty. This preserves historical tenant keys/signatures
      // across the move to shared custody.
      const legacy = new FileKmsStateStore(this.legacyStatePath, "existing", this.now, true);
      await legacy.init(options);
      await this.importLegacyState(legacy.exportStoredState());
      return { needsBootstrap: false };
    }
    let organizations: KmsPgResult;
    try {
      organizations = await this.pool.query("SELECT 1 FROM organizations LIMIT 1");
    } catch (err) {
      throw new Error(
        "Unable to determine whether this deployment is established; organizations table is unavailable: " +
          (err as Error).message,
      );
    }
    if (organizations.rows.length > 0) {
      throw new Error(
        "KMS shared state is missing for an established deployment (organizations exist); refusing to create fresh key material",
      );
    }
    if (this.initMode !== "bootstrap") {
      throw new Error(
        "KMS shared state is not initialized; set QTRUST_KMS_INIT_MODE=bootstrap only for a fresh deployment",
      );
    }
    return { needsBootstrap: true };
  }

  private async importLegacyState(legacy: {
    versions: StoredKeyVersion[];
    activeByRing: Record<string, string>;
  }): Promise<void> {
    if (legacy.versions.length === 0 || !legacy.activeByRing[GLOBAL_RING_ID]) {
      throw new Error("Legacy KMS state is missing the global key ring");
    }
    await this.withTransaction(async (client) => {
      await this.lockRing(client, GLOBAL_RING_ID);
      const existing = await client.query("SELECT ring_id FROM kms_key_rings LIMIT 1");
      if (existing.rows.length > 0) {
        // Another replica won the one-time import race; keep its state and
        // let the manager validate it after init.
        return;
      }
      const ringIds = Object.keys(legacy.activeByRing);
      for (const ringId of ringIds) {
        await client.query(
          "INSERT INTO kms_key_rings (ring_id, active_key_id, next_version) VALUES ($1, NULL, 1)",
          [ringId],
        );
      }
      const sorted = [...legacy.versions].sort(
        (a, b) =>
          a.ringId.localeCompare(b.ringId) || a.version - b.version,
      );
      for (const key of sorted) {
        if (!ringIds.includes(key.ringId)) {
          throw new Error("Legacy KMS state references a missing ring");
        }
        validateWrapped(key.wrapped);
        await this.insertKey(client, key);
      }
      for (const ringId of ringIds) {
        const ringKeys = sorted.filter((key) => key.ringId === ringId);
        const activeKeys = ringKeys.filter((key) => key.status === "active");
        const activeKeyId = legacy.activeByRing[ringId];
        if (
          activeKeys.length !== 1 ||
          activeKeys[0].keyId !== activeKeyId ||
          ringKeys.some((key) => key.keyId !== keyIdForRing(ringId, key.version))
        ) {
          throw new Error("Legacy KMS state has inconsistent active key metadata");
        }
        const nextVersion =
          Math.max(...ringKeys.map((key) => key.version)) + 1;
        await client.query(
          "UPDATE kms_key_rings SET active_key_id = $2, next_version = $3, updated_at = now() WHERE ring_id = $1",
          [ringId, activeKeyId, nextVersion],
        );
      }
    });
  }

  private async withTransaction<T>(fn: (client: KmsPgClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // Preserve the original error if the connection is already gone.
      }
      throw err;
    } finally {
      client.release();
    }
  }

  private async lockRing(
    client: KmsPgClient,
    ringId: string,
  ): Promise<{ active_key_id: unknown; next_version: unknown } | null> {
    await client.query(
      "SELECT pg_advisory_xact_lock($1::int, hashtext($2)::int)",
      [KMS_RING_LOCK_NAMESPACE, ringId],
    );
    const ring = await client.query(
      "SELECT active_key_id, next_version FROM kms_key_rings WHERE ring_id = $1 FOR UPDATE",
      [ringId],
    );
    return ring.rows.length > 0
      ? (ring.rows[0] as { active_key_id: unknown; next_version: unknown })
      : null;
  }

  private async selectKey(
    queryable: KmsPgPool | KmsPgClient,
    keyId: string,
  ): Promise<StoredKeyVersion | null> {
    const res = await queryable.query(
      `SELECT ${KEY_COLUMNS} FROM kms_key_versions WHERE key_id = $1`,
      [keyId],
    );
    if (res.rows.length === 0) return null;
    return mapKeyRow(res.rows[0]);
  }

  private async insertKey(
    client: KmsPgClient,
    key: StoredKeyVersion,
  ): Promise<void> {
    await client.query(
      `INSERT INTO kms_key_versions
         (key_id, ring_id, version, status, created_at, wrapped_material)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [
        key.keyId,
        key.ringId,
        key.version,
        key.status,
        key.createdAt,
        JSON.stringify(key.wrapped),
      ],
    );
  }

  async getKey(keyId: string): Promise<StoredKeyVersion | null> {
    const ringId = ringIdOfKeyId(keyId);
    if (!ringId) return null;
    return this.selectKey(this.pool, keyId);
  }

  async getActiveKey(ringId: string): Promise<StoredKeyVersion | null> {
    const res = await this.pool.query(
      `SELECT k.key_id, k.ring_id, k.version, k.status, k.created_at, k.wrapped_material
       FROM kms_key_rings r
       JOIN kms_key_versions k ON k.key_id = r.active_key_id AND k.ring_id = r.ring_id
       WHERE r.ring_id = $1`,
      [ringId],
    );
    if (res.rows.length === 0) {
      const ring = await this.pool.query(
        "SELECT active_key_id FROM kms_key_rings WHERE ring_id = $1",
        [ringId],
      );
      if (ring.rows.length > 0) {
        throw new Error(`KMS shared state ring ${ringId} is missing its active key`);
      }
      return null;
    }
    const active = mapKeyRow(res.rows[0]);
    if (active.ringId !== ringId || active.status !== "active") {
      throw new Error(`KMS shared state ring ${ringId} has an invalid active key`);
    }
    return active;
  }

  async getOrCreateActiveKey(
    ringId: string,
    createKey: (version: number) => StoredKeyVersion,
  ): Promise<StoredKeyVersion> {
    const existing = await this.getActiveKey(ringId);
    if (existing) return existing;
    return this.withTransaction(async (client) => {
      const ring = await this.lockRing(client, ringId);
      if (ring) {
        if (typeof ring.active_key_id !== "string") {
          throw new Error(`KMS shared state ring ${ringId} is missing its active key`);
        }
        const active = await this.selectKey(client, ring.active_key_id);
        if (!active || active.ringId !== ringId || active.status !== "active") {
          throw new Error(`KMS shared state ring ${ringId} is missing its active key`);
        }
        return active;
      }
      const orphan = await client.query(
        "SELECT key_id FROM kms_key_versions WHERE ring_id = $1 LIMIT 1",
        [ringId],
      );
      if (orphan.rows.length > 0) {
        throw new Error(`KMS shared state ring ${ringId} has versions but no ring row`);
      }
      const created = createKey(1);
      validateKeyForRing(created, ringId, 1);
      await client.query(
        "INSERT INTO kms_key_rings (ring_id, active_key_id, next_version) VALUES ($1, NULL, 1)",
        [ringId],
      );
      await this.insertKey(client, created);
      await client.query(
        "UPDATE kms_key_rings SET active_key_id = $2, next_version = $3, updated_at = now() WHERE ring_id = $1",
        [ringId, created.keyId, 2],
      );
      return created;
    });
  }

  async rotateRing(
    ringId: string,
    createKey: (version: number) => StoredKeyVersion,
  ): Promise<StoredKeyVersion> {
    return this.withTransaction(async (client) => {
      const ring = await this.lockRing(client, ringId);
      let nextVersion: number;
      if (!ring) {
        const orphan = await client.query(
          "SELECT key_id FROM kms_key_versions WHERE ring_id = $1 LIMIT 1",
          [ringId],
        );
        if (orphan.rows.length > 0) {
          throw new Error(`KMS shared state ring ${ringId} has versions but no ring row`);
        }
        const v1 = createKey(1);
        validateKeyForRing(v1, ringId, 1);
        await client.query(
          "INSERT INTO kms_key_rings (ring_id, active_key_id, next_version) VALUES ($1, NULL, 1)",
          [ringId],
        );
        await this.insertKey(client, v1);
        nextVersion = 2;
      } else {
        if (typeof ring.active_key_id !== "string") {
          throw new Error(`KMS shared state ring ${ringId} is missing its active key`);
        }
        const active = await this.selectKey(client, ring.active_key_id);
        if (!active || active.ringId !== ringId || active.status !== "active") {
          throw new Error(`KMS shared state ring ${ringId} is missing its active key`);
        }
        nextVersion = Number(ring.next_version);
        if (!Number.isSafeInteger(nextVersion) || nextVersion <= active.version) {
          throw new Error(`KMS shared state ring ${ringId} has an invalid next version`);
        }
        const maxVersion = await client.query(
          "SELECT COALESCE(MAX(version), 0)::int AS max_version FROM kms_key_versions WHERE ring_id = $1",
          [ringId],
        );
        if (Number(maxVersion.rows[0]?.max_version ?? 0) >= nextVersion) {
          throw new Error(`KMS shared state ring ${ringId} has a non-monotonic next version`);
        }
      }
      const next = createKey(nextVersion);
      validateKeyForRing(next, ringId, nextVersion);
      await client.query(
        "UPDATE kms_key_versions SET status = 'decrypt-only' WHERE ring_id = $1 AND status = 'active' AND key_id <> $2",
        [ringId, next.keyId],
      );
      await this.insertKey(client, next);
      await client.query(
        "UPDATE kms_key_rings SET active_key_id = $2, next_version = $3, updated_at = now() WHERE ring_id = $1",
        [ringId, next.keyId, nextVersion + 1],
      );
      return next;
    });
  }

  async listKeys(ringId: string): Promise<StoredKeyVersion[]> {
    const res = await this.pool.query(
      `SELECT ${KEY_COLUMNS} FROM kms_key_versions WHERE ring_id = $1 ORDER BY version ASC`,
      [ringId],
    );
    return res.rows.map(mapKeyRow);
  }

  async listAllKeys(): Promise<StoredKeyVersion[]> {
    const res = await this.pool.query(
      `SELECT ${KEY_COLUMNS} FROM kms_key_versions ORDER BY ring_id ASC, version ASC`,
    );
    return res.rows.map(mapKeyRow);
  }
}
