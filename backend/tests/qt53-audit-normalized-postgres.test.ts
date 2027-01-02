import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  TenantStore,
  type EnterpriseAuditLogRecord,
  type TenantPersistenceClient,
  type TenantPersistencePool,
} from "../src/services/tenant-store.js";
import {
  AuditHashSchemaError,
  hydrateNormalizedState,
  syncNormalizedState,
} from "../src/services/tenant-normalized-store.js";

const PG_TEST_URL = process.env.QTRUST_TEST_PG_URL ?? "";
const DB_NAME = `qtrust_qt53_${process.pid}`;
const ROLE_NAME = `qtrust_qt53_app_${process.pid}`;
// Disposable role for the gated test database only; not a production secret.
const ROLE_PASSWORD = "qt53-test-password";
const SCHEMA_FILES = [
  "../src/db/schema.sql",
  "../src/db/migrations/001_dependency_scans.sql",
  "../src/db/migrations/002_enterprise_saas.sql",
  "../src/db/migrations/003_enterprise_auth.sql",
  "../src/db/migrations/004_enterprise_roles_expansion.sql",
  "../src/db/migrations/005_tenant_state_snapshots.sql",
  "../src/db/migrations/007_audit_hash_version.sql",
];

function databaseUrl(base: string, database: string): string {
  const url = new URL(base);
  url.pathname = `/${database}`;
  return url.toString();
}

describe.skipIf(!PG_TEST_URL)("QT-53 normalized PostgreSQL audit round trip", () => {
  let adminPool: import("pg").Pool;
  let testPool: import("pg").Pool;
  let restrictedPool: import("pg").Pool;
  let persistence: TenantPersistencePool;

  beforeAll(async () => {
    const pg = await import("pg");
    adminPool = new pg.default.Pool({ connectionString: PG_TEST_URL });
    await adminPool.query(`DROP DATABASE IF EXISTS "${DB_NAME}" WITH (FORCE)`);
    await adminPool.query(`DROP ROLE IF EXISTS ${ROLE_NAME}`);
    await adminPool.query(`CREATE DATABASE "${DB_NAME}"`);
    const testUrl = databaseUrl(PG_TEST_URL, DB_NAME);
    const setup = new pg.default.Client({ connectionString: testUrl });
    await setup.connect();
    try {
      for (const relative of SCHEMA_FILES) {
        const sql = readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
        await setup.query(sql);
      }
      // Model the restricted runtime role from #373: login, non-superuser,
      // non-BYPASSRLS, no schema CREATE, and only USAGE + DML grants. The
      // tables stay owned by the migration/admin role.
      await setup.query(
        `CREATE ROLE ${ROLE_NAME} LOGIN PASSWORD '${ROLE_PASSWORD}' ` +
          "NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS",
      );
      await setup.query("REVOKE CREATE ON SCHEMA public FROM PUBLIC");
      await setup.query(`GRANT USAGE ON SCHEMA public TO ${ROLE_NAME}`);
      await setup.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE_NAME}`,
      );
      await setup.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ROLE_NAME}`);
      await setup.query(`GRANT CONNECT ON DATABASE "${DB_NAME}" TO ${ROLE_NAME}`);
    } finally {
      await setup.end();
    }
    testPool = new pg.default.Pool({ connectionString: testUrl });
    persistence = testPool as unknown as TenantPersistencePool;
    const restrictedUrl = new URL(testUrl);
    restrictedUrl.username = ROLE_NAME;
    restrictedUrl.password = ROLE_PASSWORD;
    restrictedPool = new pg.default.Pool({ connectionString: restrictedUrl.toString() });
  });

  afterAll(async () => {
    if (restrictedPool) await restrictedPool.end();
    if (testPool) await testPool.end();
    if (adminPool) {
      await adminPool.query(`DROP DATABASE IF EXISTS "${DB_NAME}" WITH (FORCE)`);
      await adminPool.query(`DROP ROLE IF EXISTS ${ROLE_NAME}`);
      await adminPool.end();
    }
  });

  it("round-trips a legacy v1 entry and a canonical v2 entry through normalized tables", async () => {
    const writer = new TenantStore({ pool: persistence });
    const org = writer.createOrganization("QT53 Normalized Corp");
    const versioned = writer.appendAuditLog({
      orgId: org.id,
      actorUserId: null,
      actorEmail: "owner@qt53.example",
      action: "project.created",
      resourceType: "project",
      resourceId: "proj-v2",
      metadata: { severity: "info", category: "lifecycle", note: "canonicalized" },
    });

    // Insert a genuine pre-versioning chain entry after the v2 one. Its
    // metadata is already in JSONB's stable key order for these equal-length
    // keys, so the legacy insertion-order digest remains verifiable after the
    // database round trip.
    const snapshot = writer.exportState();
    const legacy: EnterpriseAuditLogRecord = {
      id: "qt53-legacy-row",
      orgId: org.id,
      actorUserId: null,
      actorEmail: "owner@qt53.example",
      action: "member.added",
      resourceType: "member",
      resourceId: "member-v1",
      metadata: { category: "lifecycle", severity: "info" },
      prevHash: versioned.entryHash,
      entryHash: "",
      createdAt: new Date(Date.parse(versioned.createdAt) + 1_000).toISOString(),
    };
    legacy.entryHash = createHash("sha256")
      .update(
        JSON.stringify({
          orgId: legacy.orgId,
          actorEmail: legacy.actorEmail,
          action: legacy.action,
          resourceType: legacy.resourceType,
          resourceId: legacy.resourceId,
          metadata: legacy.metadata,
          prevHash: legacy.prevHash,
          createdAt: legacy.createdAt,
        }),
      )
      .digest("hex");
    snapshot.auditLogsByOrg[org.id]!.push(legacy);

    const seed = new TenantStore({ pool: persistence });
    seed.importState(snapshot);
    await seed.flush();

    const stored = await testPool.query<{ id: string; hash_version: number }>(
      "SELECT id, hash_version FROM enterprise_audit_logs WHERE org_id = $1",
      [org.id],
    );
    expect(Object.fromEntries(stored.rows.map((row) => [row.id, row.hash_version]))).toEqual({
      [versioned.id]: 2,
      [legacy.id]: 1,
    });

    const reader = new TenantStore({ pool: persistence });
    await expect(reader.hydrateFromPostgres()).resolves.toBe(true);
    const audit = reader.getAuditLogs(org.id);
    expect(audit.totalEntries).toBe(2);
    expect(audit.chainVerified).toBe(true);
    expect(
      Object.fromEntries(audit.entries.map((entry) => [entry.id, entry.hashVersion])),
    ).toEqual({
      [versioned.id]: 2,
      [legacy.id]: 1,
    });
  });

  it("round-trips mixed v1/v2 entries as a restricted non-superuser role", async () => {
    // Protect the test premise: this is the restricted #373-style app role.
    const role = await restrictedPool.query<{
      current_user: string;
      rolsuper: boolean;
      rolbypassrls: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      schema_create: boolean;
      audit_insert: boolean;
    }>(
      "SELECT current_user, rolsuper, rolbypassrls, rolcreatedb, rolcreaterole, " +
        "has_schema_privilege(current_user, 'public', 'CREATE') AS schema_create, " +
        "has_table_privilege(current_user, 'public.enterprise_audit_logs', 'INSERT') AS audit_insert " +
        "FROM pg_roles WHERE rolname = current_user",
    );
    expect(role.rows[0]).toMatchObject({
      current_user: ROLE_NAME,
      rolsuper: false,
      rolbypassrls: false,
      rolcreatedb: false,
      rolcreaterole: false,
      schema_create: false,
      audit_insert: true,
    });
    const owner = await testPool.query<{ tableowner: string }>(
      "SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'enterprise_audit_logs'",
    );
    // The runtime role neither owns the table nor can create schema objects,
    // so a successful sync proves it did not need runtime DDL.
    expect(owner.rows[0]?.tableowner).toBeDefined();
    expect(owner.rows[0]?.tableowner).not.toBe(ROLE_NAME);

    const writer = new TenantStore();
    const org = writer.createOrganization("QT53 Restricted Corp");
    const legacy: EnterpriseAuditLogRecord = {
      id: "qt53-restricted-legacy",
      orgId: org.id,
      actorUserId: null,
      actorEmail: "owner@qt53.example",
      action: "member.added",
      resourceType: "member",
      resourceId: "member-v1",
      metadata: { category: "lifecycle", severity: "info" },
      prevHash: "GENESIS",
      entryHash: "",
      createdAt: "2026-12-01T00:00:00.000Z",
    };
    legacy.entryHash = createHash("sha256")
      .update(
        JSON.stringify({
          orgId: legacy.orgId,
          actorEmail: legacy.actorEmail,
          action: legacy.action,
          resourceType: legacy.resourceType,
          resourceId: legacy.resourceId,
          metadata: legacy.metadata,
          prevHash: legacy.prevHash,
          createdAt: legacy.createdAt,
        }),
      )
      .digest("hex");

    const seeded = writer.exportState();
    seeded.auditLogsByOrg[org.id] = [legacy];
    writer.importState(seeded);
    const versioned = writer.appendAuditLog({
      orgId: org.id,
      actorUserId: null,
      actorEmail: "owner@qt53.example",
      action: "project.created",
      resourceType: "project",
      resourceId: "proj-v2",
      metadata: { severity: "info", category: "lifecycle", note: "canonicalized" },
    });
    expect(writer.getAuditLogs(org.id).chainVerified).toBe(true);

    const client = await restrictedPool.connect();
    try {
      await client.query("BEGIN");
      await expect(
        syncNormalizedState(
          client as unknown as TenantPersistenceClient,
          writer.exportState(),
        ),
      ).resolves.toBe(true);
      await client.query("COMMIT");
    } catch (err) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }

    const stored = await testPool.query<{ id: string; hash_version: number }>(
      "SELECT id, hash_version FROM enterprise_audit_logs WHERE org_id = $1",
      [org.id],
    );
    expect(Object.fromEntries(stored.rows.map((row) => [row.id, row.hash_version]))).toEqual({
      [legacy.id]: 1,
      [versioned.id]: 2,
    });

    const restored = await hydrateNormalizedState(
      restrictedPool as unknown as TenantPersistencePool,
    );
    expect(restored).not.toBeNull();
    const hydratedV2 = restored!.auditLogsByOrg[org.id]!.find(
      (entry) => entry.id === versioned.id,
    );
    expect(hydratedV2).toBeDefined();
    // JSONB normalized the v2 metadata key order; the canonical v2 digest must
    // still verify. The full chain (legacy v1 + canonical v2) must verify too.
    expect(Object.keys(hydratedV2!.metadata)).not.toEqual(Object.keys(versioned.metadata));

    const reader = new TenantStore();
    reader.importState(restored!);
    const audit = reader.getAuditLogs(org.id);
    expect(audit.totalEntries).toBe(2);
    expect(audit.chainVerified).toBe(true);
    expect(
      Object.fromEntries(audit.entries.map((entry) => [entry.id, entry.hashVersion])),
    ).toEqual({
      [versioned.id]: 2,
      [legacy.id]: 1,
    });
  });

  it("fails closed without runtime DDL when migration 007 has not been applied", async () => {
    const pg = await import("pg");
    const preDbName = `${DB_NAME}_pre007`;
    const preUrl = databaseUrl(PG_TEST_URL, preDbName);
    await adminPool.query(`DROP DATABASE IF EXISTS "${preDbName}" WITH (FORCE)`);
    await adminPool.query(`CREATE DATABASE "${preDbName}"`);
    const preAdmin = new pg.default.Client({ connectionString: preUrl });
    let prePool: import("pg").Pool | null = null;
    try {
      await preAdmin.connect();
      for (const relative of SCHEMA_FILES) {
        if (relative.includes("007_audit_hash_version")) continue;
        const sql = readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
        await preAdmin.query(sql);
      }
      await preAdmin.query("REVOKE CREATE ON SCHEMA public FROM PUBLIC");
      await preAdmin.query(`GRANT CONNECT ON DATABASE "${preDbName}" TO ${ROLE_NAME}`);
      await preAdmin.query(`GRANT USAGE ON SCHEMA public TO ${ROLE_NAME}`);
      await preAdmin.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${ROLE_NAME}`,
      );
      await preAdmin.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${ROLE_NAME}`);

      const preUrlForRole = new URL(preUrl);
      preUrlForRole.username = ROLE_NAME;
      preUrlForRole.password = ROLE_PASSWORD;
      prePool = new pg.default.Pool({ connectionString: preUrlForRole.toString() });

      const before = await preAdmin.query(
        "SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' " +
          "AND table_name = 'enterprise_audit_logs' AND column_name = 'hash_version'",
      );
      expect(before.rowCount).toBe(0);

      const writer = new TenantStore();
      const org = writer.createOrganization("QT53 Pre Migration Corp");
      writer.appendAuditLog({
        orgId: org.id,
        actorUserId: null,
        actorEmail: "owner@qt53.example",
        action: "project.created",
        resourceType: "project",
        resourceId: "proj-before-007",
        metadata: { severity: "info", category: "lifecycle" },
      });

      const client = await prePool.connect();
      try {
        await client.query("BEGIN");
        await expect(
          syncNormalizedState(
            client as unknown as TenantPersistenceClient,
            writer.exportState(),
          ),
        ).rejects.toBeInstanceOf(AuditHashSchemaError);
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }

      // A real organization row makes hydrate reach the schema check; it must
      // reject rather than read versionless rows or issue DDL.
      await preAdmin.query(
        "INSERT INTO organizations (id, slug, name, plan_tier, created_at) " +
          "VALUES ($1, $2, $3, 'free', now())",
        [org.id, org.slug, org.name],
      );
      await expect(
        hydrateNormalizedState(prePool as unknown as TenantPersistencePool),
      ).rejects.toBeInstanceOf(AuditHashSchemaError);

      const after = await preAdmin.query(
        "SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' " +
          "AND table_name = 'enterprise_audit_logs' AND column_name = 'hash_version'",
      );
      expect(after.rowCount).toBe(0);
      const rows = await preAdmin.query<{ n: number }>(
        "SELECT COUNT(*)::int AS n FROM enterprise_audit_logs",
      );
      expect(rows.rows[0]?.n).toBe(0);
    } finally {
      if (prePool) await prePool.end();
      await preAdmin.end().catch(() => undefined);
      await adminPool.query(`DROP DATABASE IF EXISTS "${preDbName}" WITH (FORCE)`);
    }
  });
});
