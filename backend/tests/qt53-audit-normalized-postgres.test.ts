import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  TenantStore,
  type EnterpriseAuditLogRecord,
  type TenantPersistencePool,
} from "../src/services/tenant-store.js";

const PG_TEST_URL = process.env.QTRUST_TEST_PG_URL ?? "";
const DB_NAME = `qtrust_qt53_${process.pid}`;
const SCHEMA_FILES = [
  "../src/db/schema.sql",
  "../src/db/migrations/001_dependency_scans.sql",
  "../src/db/migrations/002_enterprise_saas.sql",
  "../src/db/migrations/003_enterprise_auth.sql",
  "../src/db/migrations/004_enterprise_roles_expansion.sql",
  "../src/db/migrations/005_audit_hash_version.sql",
];

function databaseUrl(base: string, database: string): string {
  const url = new URL(base);
  url.pathname = `/${database}`;
  return url.toString();
}

describe.skipIf(!PG_TEST_URL)("QT-53 normalized PostgreSQL audit round trip", () => {
  let adminPool: import("pg").Pool;
  let testPool: import("pg").Pool;
  let persistence: TenantPersistencePool;

  beforeAll(async () => {
    const pg = await import("pg");
    adminPool = new pg.default.Pool({ connectionString: PG_TEST_URL });
    await adminPool.query(`DROP DATABASE IF EXISTS "${DB_NAME}" WITH (FORCE)`);
    await adminPool.query(`CREATE DATABASE "${DB_NAME}"`);
    const testUrl = databaseUrl(PG_TEST_URL, DB_NAME);
    const setup = new pg.default.Client({ connectionString: testUrl });
    await setup.connect();
    try {
      for (const relative of SCHEMA_FILES) {
        const sql = readFileSync(fileURLToPath(new URL(relative, import.meta.url)), "utf8");
        await setup.query(sql);
      }
    } finally {
      await setup.end();
    }
    testPool = new pg.default.Pool({ connectionString: testUrl });
    persistence = testPool as unknown as TenantPersistencePool;
  });

  afterAll(async () => {
    if (testPool) await testPool.end();
    if (adminPool) {
      await adminPool.query(`DROP DATABASE IF EXISTS "${DB_NAME}" WITH (FORCE)`);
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
});
