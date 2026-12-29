import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Redis } from "ioredis";
import pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import {
  createFamilyRevocationStore,
  setFamilyRevocationStoreForTests,
} from "../src/services/family-revocations.js";
import {
  resetRevokedAccessTokens,
  revokeRefreshFamilyShared,
  signAccessToken,
  verifyAccessToken,
  verifyAccessTokenShared,
} from "../src/services/enterprise-auth.js";
import { setSharedRedisForTests } from "../src/services/shared-redis.js";
import { tenantStore } from "../src/services/tenant-store.js";

/**
 * QT-108 review: verify the authoritative family-revocation record against a
 * real Postgres instance. Gated on QTRUST_TEST_PG_URL (disposable database).
 *
 * Migration 014 is applied as the database owner. Runtime connections use a
 * restricted NOSUPERUSER role granted DML only (no CREATE), matching the
 * QT-98/#373 production app role contract.
 */
const PG_TEST_URL = process.env.QTRUST_TEST_PG_URL ?? "";
const { Pool } = pg;
type PgPool = InstanceType<typeof Pool>;
const MIGRATION_PATH = fileURLToPath(
  new URL("../src/db/migrations/014_refresh_family_revocations.sql", import.meta.url),
);
const SERVICE_PATH = fileURLToPath(
  new URL("../src/services/family-revocations.ts", import.meta.url),
);
const table = "enterprise_family_revocations";
const originalEnv = {
  NODE_ENV: process.env.NODE_ENV,
  QTRUST_JWT_SECRET: process.env.QTRUST_JWT_SECRET,
};

class FakeRedis {
  status = "ready";
  failWrites = false;
  readonly store = new Map<string, { value: string; expiresAt: number }>();

  private sweep(key: string): void {
    const entry = this.store.get(key);
    if (entry && entry.expiresAt <= Date.now()) this.store.delete(key);
  }

  async set(key: string, value: string, ...args: unknown[]): Promise<"OK"> {
    if (this.failWrites) throw new Error("Redis write failed");
    let ttlMs: number | null = null;
    for (let i = 0; i < args.length; i += 1) {
      if (String(args[i]).toUpperCase() === "EX") {
        ttlMs = Number(args[++i]) * 1000;
      }
    }
    this.sweep(key);
    this.store.set(key, {
      value,
      expiresAt: ttlMs === null ? Number.POSITIVE_INFINITY : Date.now() + ttlMs,
    });
    return "OK";
  }

  async exists(key: string): Promise<number> {
    this.sweep(key);
    return this.store.has(key) ? 1 : 0;
  }
}

function restoreEnv(): void {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function restrictedUrl(base: string, username: string, password: string): string {
  const url = new URL(base);
  url.username = username;
  url.password = password;
  return url.toString();
}

describe("QT-108 refresh-family revocation schema ownership", () => {
  it("keeps idempotent DDL in migration 014 and out of the runtime service", () => {
    const serviceSource = readFileSync(SERVICE_PATH, "utf8");
    expect(serviceSource).not.toMatch(/\b(?:CREATE|ALTER)\s+TABLE\b/i);

    const migration = readFileSync(MIGRATION_PATH, "utf8");
    expect(migration).toMatch(
      /CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+enterprise_family_revocations/i,
    );
    expect(migration).toMatch(
      /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_enterprise_family_revocations_expires_at/i,
    );
  });
});

describe.skipIf(!PG_TEST_URL)("QT-108 durable family revocations (real Postgres)", () => {
  const stamp = `${process.pid}_${Date.now()}`;
  const schema = `qt108_family_${stamp}`;
  const missingSchema = `qt108_missing_${stamp}`;
  const role = `qt108_app_${stamp}`;
  const password = randomBytes(16).toString("hex");
  let restrictedConnection = "";
  let adminPool: PgPool | null = null;
  let ownerPool: PgPool | null = null;
  let appPool: PgPool | null = null;
  let replicaPool: PgPool | null = null;
  let missingPool: PgPool | null = null;

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: PG_TEST_URL });
    await adminPool.query(`CREATE SCHEMA ${schema}`);
    await adminPool.query(`CREATE SCHEMA ${missingSchema}`);

    ownerPool = new Pool({
      connectionString: PG_TEST_URL,
      options: `-c search_path=${schema}`,
    });
    const migration = readFileSync(MIGRATION_PATH, "utf8");
    await ownerPool.query(migration);
    await ownerPool.query(migration);

    await adminPool.query(
      `CREATE ROLE ${role} LOGIN PASSWORD '${password}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
    );
    for (const targetSchema of [schema, missingSchema]) {
      await adminPool.query(`REVOKE CREATE ON SCHEMA ${targetSchema} FROM PUBLIC`);
      await adminPool.query(`GRANT USAGE ON SCHEMA ${targetSchema} TO ${role}`);
      await adminPool.query(`REVOKE CREATE ON SCHEMA ${targetSchema} FROM ${role}`);
    }
    await adminPool.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ${schema}.${table} TO ${role}`,
    );

    restrictedConnection = restrictedUrl(PG_TEST_URL, role, password);
    const restrictedPool = (targetSchema: string) =>
      new Pool({
        connectionString: restrictedConnection,
        options: `-c search_path=${targetSchema}`,
      });
    appPool = restrictedPool(schema);
    replicaPool = restrictedPool(schema);
    missingPool = restrictedPool(missingSchema);
  });

  afterEach(() => {
    setSharedRedisForTests(undefined);
    setFamilyRevocationStoreForTests(undefined);
    resetRevokedAccessTokens();
    tenantStore.reset();
    restoreEnv();
  });

  afterAll(async () => {
    await appPool?.end().catch(() => undefined);
    await replicaPool?.end().catch(() => undefined);
    await missingPool?.end().catch(() => undefined);
    await ownerPool?.end().catch(() => undefined);
    if (adminPool) {
      await adminPool.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined);
      await adminPool
        .query(`DROP SCHEMA IF EXISTS ${missingSchema} CASCADE`)
        .catch(() => undefined);
      const exists = await adminPool
        .query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role])
        .catch(() => ({ rows: [] }));
      if (exists.rows.length > 0) {
        await adminPool.query(`DROP OWNED BY ${role}`).catch(() => undefined);
        await adminPool.query(`DROP ROLE ${role}`).catch(() => undefined);
      }
      await adminPool.end();
    }
  });

  it("uses a DML-only restricted role and shares live records across instances while ignoring expired rows", async () => {
    const admin = adminPool!;
    const app = appPool!;
    const roleInfo = await admin.query(
      "SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls FROM pg_roles WHERE rolname = $1",
      [role],
    );
    expect(roleInfo.rows[0]).toMatchObject({
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolbypassrls: false,
    });
    const privileges = await app.query(
      "SELECT current_user AS current_role_name, " +
        "has_schema_privilege(current_user, $1, 'CREATE') AS can_create, " +
        "has_table_privilege(current_user, $2::regclass, 'INSERT') AS can_insert, " +
        "has_table_privilege(current_user, $2::regclass, 'SELECT') AS can_select",
      [schema, `${schema}.${table}`],
    );
    expect(privileges.rows[0]).toMatchObject({
      current_role_name: role,
      can_create: false,
      can_insert: true,
      can_select: true,
    });
    await expect(
      app.query(`CREATE TABLE ${schema}.runtime_ddl_probe (id INTEGER)`),
    ).rejects.toThrow();

    const first = createFamilyRevocationStore(app);
    const second = createFamilyRevocationStore(replicaPool!);
    const nowSec = Math.floor(Date.now() / 1000);
    const family = `qt108-pg-live-${stamp}`;
    const expired = `qt108-pg-expired-${stamp}`;

    await first.record(family, nowSec + 60);
    expect(await second.isRevoked(family)).toBe(true);

    await first.record(family, nowSec + 10);
    expect(await second.isRevoked(family)).toBe(true);

    await first.record(expired, nowSec - 1);
    expect(await second.isRevoked(expired)).toBe(false);
  });

  it("rejects a revoked family on a second replica with a stale snapshot after a failed Redis write and recovery", async () => {
    process.env.NODE_ENV = "production";
    process.env.QTRUST_JWT_SECRET = randomBytes(32).toString("hex");
    const owner = ownerPool!;
    const fake = new FakeRedis();
    setSharedRedisForTests(fake as unknown as Redis);
    setFamilyRevocationStoreForTests(createFamilyRevocationStore(appPool!));

    const familyId = `qt108-pg-recovery-${stamp}`;
    const userId = `qt108-user-${stamp}`;
    const orgId = `qt108-org-${stamp}`;
    const familyExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    tenantStore.createRefreshToken({
      userId,
      orgId,
      tokenHash: `qt108-stale-${stamp}`,
      familyId,
      expiresAt: familyExpiresAt,
    });
    const staleSnapshot = structuredClone(tenantStore.exportState());
    const signed = signAccessToken({
      userId,
      email: "qt108-pg@family.example",
      orgId,
      role: "owner",
      familyId,
      familyExpiresAt,
    });
    expect(tenantStore.isRefreshTokenFamilyRevoked(familyId)).toBe(false);
    expect(await verifyAccessTokenShared(signed.token)).not.toBeNull();

    fake.failWrites = true;
    expect(await revokeRefreshFamilyShared(familyId)).toBe(true);
    const markerKey = `qtrust:enterprise:revoked-family:${familyId}`;
    expect(fake.store.has(markerKey)).toBe(false);
    const persisted = await owner.query(
      `SELECT 1 FROM ${table} WHERE family_id = $1 AND expires_at > now()`,
      [familyId],
    );
    expect(persisted.rows).toHaveLength(1);
    expect(await createFamilyRevocationStore(replicaPool!).isRevoked(familyId)).toBe(true);

    // Second replica: empty local revocation map, stale pre-revocation tenant
    // snapshot, recovered Redis with no marker. The durable row must reject the
    // family and repair the marker.
    resetRevokedAccessTokens();
    tenantStore.reset();
    tenantStore.importState(staleSnapshot);
    setFamilyRevocationStoreForTests(createFamilyRevocationStore(replicaPool!));
    expect(tenantStore.isRefreshTokenFamilyRevoked(familyId)).toBe(false);
    expect(verifyAccessToken(signed.token)).not.toBeNull();
    fake.failWrites = false;
    expect(fake.store.has(markerKey)).toBe(false);
    expect(await verifyAccessTokenShared(signed.token)).toBeNull();
    expect(fake.store.has(markerKey)).toBe(true);
  });

  it("fails closed when migration 014 is missing and never creates the table at runtime", async () => {
    const missingStore = createFamilyRevocationStore(missingPool!);
    const family = `qt108-pg-missing-${stamp}`;
    const nowSec = Math.floor(Date.now() / 1000);
    await expect(missingStore.record(family, nowSec + 60)).rejects.toThrow();
    await expect(missingStore.isRevoked(family)).rejects.toThrow();

    process.env.NODE_ENV = "production";
    process.env.QTRUST_JWT_SECRET = randomBytes(32).toString("hex");
    const fake = new FakeRedis();
    fake.failWrites = true;
    setSharedRedisForTests(fake as unknown as Redis);
    setFamilyRevocationStoreForTests(missingStore);
    expect(await revokeRefreshFamilyShared(family)).toBe(false);

    resetRevokedAccessTokens();
    tenantStore.reset();
    const signed = signAccessToken({
      userId: `qt108-missing-user-${stamp}`,
      email: "qt108-missing@family.example",
      orgId: `qt108-missing-org-${stamp}`,
      role: "owner",
      familyId: family,
      familyExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    });
    fake.failWrites = false;
    expect(await verifyAccessTokenShared(signed.token)).toBeNull();
    expect(fake.store.has(`qtrust:enterprise:revoked-family:${family}`)).toBe(false);

    const relation = await ownerPool!.query("SELECT to_regclass($1) AS relation", [
      `${missingSchema}.${table}`,
    ]);
    expect(relation.rows[0].relation).toBeNull();
  });
});
