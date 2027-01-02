import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AuditHashSchemaError,
  hydrateNormalizedState,
  syncNormalizedState,
  TenantApiKeySchemaError,
} from "../src/services/tenant-normalized-store.js";
import type {
  TenantPersistenceClient,
  TenantPersistencePool,
  TenantPersistenceResult,
  TenantStoreSnapshot,
} from "../src/services/tenant-store.js";

interface Recorded {
  sql: string;
  params: unknown[];
}

function result(rows: Array<Record<string, unknown>> = []): TenantPersistenceResult {
  return { rows, rowCount: rows.length };
}

class RecordingClient implements TenantPersistenceClient {
  readonly calls: Recorded[] = [];
  constructor(
    private readonly responder?: (sql: string, params: unknown[]) => TenantPersistenceResult | undefined,
  ) {}
  async query(sql: string, params: unknown[] = []): Promise<TenantPersistenceResult> {
    this.calls.push({ sql, params });
    const custom = this.responder?.(sql, params);
    if (/FROM pg_roles/.test(sql) && (!custom || custom.rows.length === 0)) {
      return result([{ rolsuper: false, rolbypassrls: false }]);
    }
    if (/FROM pg_class/.test(sql) && (!custom || custom.rows.length === 0)) {
      return result(
        [
          "projects",
          "crypto_assets",
          "tenant_api_keys",
          "enterprise_audit_logs",
          "usage_records",
          "subscriptions",
          "enterprise_refresh_tokens",
        ].map((relname) => ({
          relname,
          owned: false,
          relrowsecurity: true,
          relforcerowsecurity: true,
        })),
      );
    }
    if (custom) return custom;
    return result([]);
  }
  release(): void {
    // no-op fake
  }
}

const UUID_ORG = "11111111-1111-4111-8111-111111111111";
const UUID_USER = "22222222-2222-4222-8222-222222222222";
const UUID_PROJECT = "33333333-3333-4333-8333-333333333333";
const PG_TEST_URL = process.env.QTRUST_TEST_PG_URL ?? "";
const MIGRATION_DIR = fileURLToPath(new URL("../src/db/migrations/", import.meta.url));

function sampleState(): TenantStoreSnapshot {
  const now = "2026-12-22T00:00:00.000Z";
  return {
    version: 1,
    orgs: [{ id: UUID_ORG, name: "Alpha", slug: "alpha", planTier: "free", createdAt: now }],
    users: [
      {
        id: UUID_USER,
        email: "owner@alpha.example",
        fullName: "Owner",
        passwordHash: "scrypt$aa$bb",
        emailVerified: true,
        emailVerifiedAt: now,
        createdAt: now,
      },
    ],
    memberships: [
      { id: "m1", orgId: UUID_ORG, userId: UUID_USER, role: "owner", createdAt: now },
    ],
    apiKeys: [
      {
        id: "k1",
        orgId: UUID_ORG,
        name: "ci",
        keyPrefix: "qt_ent_abc",
        keyHash: "hmac-digest",
        scopes: ["projects:read"],
        createdBy: UUID_USER,
        revokedAt: null,
        expiresAt: "2027-01-01T00:00:00.000Z",
        lastUsedAt: "2026-12-23T00:00:00.000Z",
        createdAt: now,
      },
    ],
    projects: [
      {
        id: UUID_PROJECT,
        orgId: UUID_ORG,
        name: "Core",
        description: "",
        repositoryRef: "repo",
        environment: "production",
        crqcHorizonYears: 8,
        createdBy: UUID_USER,
        createdAt: now,
        updatedAt: now,
      },
    ],
    assets: [
      {
        id: "a1",
        orgId: UUID_ORG,
        projectId: UUID_PROJECT,
        name: "tls",
        algorithm: "RSA-2048",
        keySize: 2048,
        criticality: "High",
        location: "edge",
        internetFacing: true,
        dataShelfLifeYears: 7,
        migrationStatus: "discovered",
        notes: "",
        createdAt: now,
        updatedAt: now,
      },
    ],
    auditLogsByOrg: {
      [UUID_ORG]: [
        {
          id: "l1",
          orgId: UUID_ORG,
          actorUserId: UUID_USER,
          actorEmail: "owner@alpha.example",
          action: "organization.onboarded",
          resourceType: "organization",
          resourceId: UUID_ORG,
          metadata: { planTier: "free" },
          prevHash: "0".repeat(64),
          entryHash: "1".repeat(64),
          createdAt: now,
        },
      ],
    },
    subscriptionsByOrg: {
      [UUID_ORG]: {
        id: "s1",
        orgId: UUID_ORG,
        planTier: "free",
        status: "active",
        billingCycle: "monthly",
        providerCustomerId: null,
        providerSubscriptionId: null,
        currentPeriodStart: now,
        currentPeriodEnd: now,
        updatedAt: now,
      },
    },
    usageRecords: [
      { id: "u1", orgId: UUID_ORG, metric: "scans", quantity: 2, periodKey: "2026-12", recordedAt: now },
    ],
    refreshTokens: [
      {
        id: "rt1",
        userId: UUID_USER,
        orgId: UUID_ORG,
        tokenHash: "token-hash",
        familyId: "fam1",
        expiresAt: now,
        revokedAt: null,
        replacedBy: null,
        createdAt: now,
      },
    ],
    securityEvents: [],
  };
}

describe("F-06 normalized RLS persistence", () => {
  it("is a no-op when the migration-002 schema is absent", async () => {
    const client = new RecordingClient((sql) => {
      if (sql.includes("to_regclass")) return result([{ reg: null }]);
      return undefined;
    });
    const ran = await syncNormalizedState(client, sampleState());
    expect(ran).toBe(false);
    expect(client.calls.length).toBeGreaterThan(0);
    expect(client.calls.some((c) => /INSERT INTO organizations/i.test(c.sql))).toBe(false);
  });

  it("mirrors state into normalized tables under the per-org RLS GUC", async () => {
    const client = new RecordingClient((sql) => {
      if (sql.includes("to_regclass")) return result([{ reg: "organizations" }]);
      if (sql.includes("information_schema.columns")) return result([{ ok: 1 }]);
      return undefined;
    });
    const ran = await syncNormalizedState(client, sampleState());
    expect(ran).toBe(true);
    // Runtime code must never issue DDL for the audit hash-version column.
    expect(client.calls.some((c) => /\b(?:ALTER|CREATE)\s+TABLE\b/i.test(c.sql))).toBe(false);

    // RLS GUC set for the tenant before its scoped tables are written.
    const gucIdx = client.calls.findIndex(
      (c) => c.sql.includes("set_config('app.current_org_id'") && c.params[0] === UUID_ORG,
    );
    const projectIdx = client.calls.findIndex((c) => /INSERT INTO projects/i.test(c.sql));
    expect(gucIdx).toBeGreaterThanOrEqual(0);
    expect(projectIdx).toBeGreaterThan(gucIdx);

    const byTable = (name: string) =>
      client.calls.filter((c) => c.sql.toLowerCase().startsWith(`insert into ${name.toLowerCase()}`));
    expect(byTable("organizations")).toHaveLength(1);
    expect(byTable("users")[0].params[4]).toBe(true); // email_verified
    expect(byTable("memberships")).toHaveLength(1);
    expect(byTable("tenant_api_keys")).toHaveLength(1);
    const keyParams = byTable("tenant_api_keys")[0].params;
    expect(keyParams).toContain("hmac-digest");
    expect(keyParams[7]).toBe("2027-01-01T00:00:00.000Z"); // expires_at
    expect(keyParams[8]).toBeNull(); // revoked_at
    expect(keyParams[9]).toBe("2026-12-23T00:00:00.000Z"); // last_used_at
    expect(byTable("projects")).toHaveLength(1);
    expect(byTable("crypto_assets")).toHaveLength(1);
    expect(byTable("enterprise_audit_logs")).toHaveLength(1);
    expect(byTable("enterprise_audit_logs")[0].sql).toContain("hash_version");
    expect(byTable("enterprise_audit_logs")[0].params[11]).toBe(1);
    expect(byTable("subscriptions")).toHaveLength(1);
    const usageInserts = byTable("usage_records");
    expect(usageInserts).toHaveLength(1);
    // QT-48: usage rows are coalesced counters, so an existing id must have
    // its quantity updated (not silently ignored with DO NOTHING).
    expect(usageInserts[0].sql).toContain("ON CONFLICT (id) DO UPDATE SET");
    expect(usageInserts[0].sql).toContain("quantity = EXCLUDED.quantity");
    expect(byTable("enterprise_refresh_tokens")).toHaveLength(1);

    // Stale rows are removed only within the current org's RLS scope.
    const stale = client.calls.filter((c) => /DELETE FROM projects WHERE org_id = \$1 AND NOT/i.test(c.sql));
    expect(stale).toHaveLength(1);
    expect(stale[0].params[0]).toBe(UUID_ORG);
    expect(stale[0].params[1]).toEqual([UUID_PROJECT]);
  });

  it("hydrates a snapshot from normalized rows", async () => {
    const now = "2026-12-22T00:00:00.000Z";
    const respond = (sql: string): TenantPersistenceResult | undefined => {
      if (sql.includes("to_regclass")) return result([{ reg: "organizations" }]);
      if (sql.includes("information_schema.columns")) return result([{ ok: 1 }]);
      if (/FROM organizations/.test(sql)) {
        return result([{ id: UUID_ORG, slug: "alpha", name: "Alpha", plan_tier: "free", created_at: now }]);
      }
      if (/FROM users/.test(sql)) {
        return result([
          {
            id: UUID_USER,
            email: "owner@alpha.example",
            display_name: "Owner",
            password_hash: "scrypt$aa$bb",
            email_verified: true,
            email_verified_at: now,
            created_at: now,
          },
        ]);
      }
      if (/FROM memberships/.test(sql)) {
        return result([{ id: "m1", org_id: UUID_ORG, user_id: UUID_USER, role: "owner", created_at: now }]);
      }
      if (/FROM projects/.test(sql)) {
        return result([
          {
            id: UUID_PROJECT,
            org_id: UUID_ORG,
            name: "Core",
            description: "",
            repo_url: "repo",
            environment: "production",
            crqc_horizon_years: 8,
            created_by: UUID_USER,
            created_at: now,
            updated_at: now,
          },
        ]);
      }
      if (/FROM crypto_assets/.test(sql)) {
        return result([
          {
            id: "a1",
            org_id: UUID_ORG,
            project_id: UUID_PROJECT,
            name: "tls",
            algorithm: "RSA-2048",
            key_size: 2048,
            criticality: "High",
            location: "edge",
            internet_facing: true,
            data_shelf_life_years: 7,
            migration_status: "discovered",
            notes: "",
            created_at: now,
            updated_at: now,
          },
        ]);
      }
      if (/FROM tenant_api_keys/.test(sql)) {
        return result([
          {
            id: "k1",
            org_id: UUID_ORG,
            name: "ci",
            key_prefix: "qt_ent_abc",
            key_hash: "hmac-digest",
            scopes: ["projects:read"],
            created_by: UUID_USER,
            expires_at: "2027-01-01T00:00:00.000Z",
            revoked_at: null,
            last_used_at: "2026-12-23T00:00:00.000Z",
            created_at: now,
          },
        ]);
      }
      if (/FROM enterprise_audit_logs/.test(sql)) {
        return result([
          {
            id: "l1",
            org_id: UUID_ORG,
            actor_id: UUID_USER,
            actor_email: "owner@alpha.example",
            action: "organization.onboarded",
            resource_type: "organization",
            resource_id: UUID_ORG,
            metadata: { planTier: "free" },
            previous_hash: "0".repeat(64),
            entry_hash: "1".repeat(64),
            created_at: now,
            hash_version: 2,
          },
          {
            id: "l2",
            org_id: UUID_ORG,
            actor_id: UUID_USER,
            actor_email: "owner@alpha.example",
            action: "member.added",
            resource_type: "member",
            resource_id: "m2",
            metadata: { category: "lifecycle", severity: "info" },
            previous_hash: "1".repeat(64),
            entry_hash: "2".repeat(64),
            created_at: now,
            hash_version: 1,
          },
        ]);
      }
      if (/FROM subscriptions/.test(sql)) {
        return result([
          {
            org_id: UUID_ORG,
            plan_id: "free",
            status: "active",
            billing_cycle: "monthly",
            provider_customer_id: null,
            provider_subscription_id: null,
            current_period_start: now,
            current_period_end: now,
            updated_at: now,
          },
        ]);
      }
      if (/FROM usage_records/.test(sql)) {
        return result([
          {
            id: "u1",
            org_id: UUID_ORG,
            metric: "scans",
            quantity: 2,
            period_ym: "2026-12",
            created_at: now,
          },
        ]);
      }
      if (/FROM enterprise_refresh_tokens/.test(sql)) {
        return result([
          {
            id: "rt1",
            org_id: UUID_ORG,
            user_id: UUID_USER,
            token_hash: "token-hash",
            family_id: "fam1",
            expires_at: now,
            revoked_at: null,
            replaced_by: null,
            created_at: now,
          },
        ]);
      }
      return result([]);
    };

    const client = new RecordingClient(respond);
    const pool: TenantPersistencePool = {
      async query(sql, params) {
        return client.query(sql, params);
      },
      async connect() {
        return client;
      },
    };
    const state = await hydrateNormalizedState(pool);
    expect(state).not.toBeNull();
    expect(state!.orgs).toHaveLength(1);
    expect(state!.orgs[0]).toMatchObject({ id: UUID_ORG, slug: "alpha", planTier: "free" });
    expect(state!.users[0]).toMatchObject({ id: UUID_USER, emailVerified: true });
    expect(state!.projects[0]).toMatchObject({ id: UUID_PROJECT, repositoryRef: "repo" });
    expect(state!.assets[0]).toMatchObject({ id: "a1", keySize: 2048 });
    expect(state!.apiKeys[0].keyHash).toBe("hmac-digest");
    expect(state!.apiKeys[0].expiresAt).toBe("2027-01-01T00:00:00.000Z");
    expect(state!.apiKeys[0].lastUsedAt).toBe("2026-12-23T00:00:00.000Z");
    expect(state!.auditLogsByOrg[UUID_ORG]).toHaveLength(2);
    expect(state!.auditLogsByOrg[UUID_ORG].map((l) => l.hashVersion)).toEqual([2, 1]);
    expect(state!.subscriptionsByOrg[UUID_ORG].planTier).toBe("free");
    expect(state!.usageRecords[0]).toMatchObject({ metric: "scans", quantity: 2 });
    expect(state!.refreshTokens?.[0].tokenHash).toBe("token-hash");

    // The scoped reads ran with the tenant GUC inside a transaction.
    const guc = client.calls.find((c) => c.sql.includes("set_config('app.current_org_id'"));
    expect(guc?.params[0]).toBe(UUID_ORG);
    expect(client.calls.some((c) => c.sql === "BEGIN")).toBe(true);
    expect(client.calls.some((c) => c.sql === "COMMIT")).toBe(true);
  });

  it("round-trips tenant API-key expiry and last-used timestamps through normalized sync and hydrate", async () => {
    const now = "2026-12-22T00:00:00.000Z";
    const keyRows = new Map<string, Record<string, unknown>>();
    const respond = (sql: string, params: unknown[]): TenantPersistenceResult | undefined => {
      if (sql.includes("to_regclass")) return result([{ reg: "organizations" }]);
      if (sql.includes("information_schema.columns")) return result([{ ok: 1 }]);
      if (sql.toLowerCase().startsWith("insert into tenant_api_keys")) {
        const [id, orgId, name, keyPrefix, keyHash, scopes, createdBy, expiresAt, revokedAt, lastUsedAt, createdAt] =
          params;
        keyRows.set(String(id), {
          id,
          org_id: orgId,
          name,
          key_prefix: keyPrefix,
          key_hash: keyHash,
          scopes,
          created_by: createdBy,
          expires_at: expiresAt,
          revoked_at: revokedAt,
          last_used_at: lastUsedAt,
          created_at: createdAt,
        });
        return result([]);
      }
      if (/FROM tenant_api_keys/.test(sql)) return result([...keyRows.values()]);
      if (/FROM organizations/.test(sql)) {
        return result([{ id: UUID_ORG, slug: "alpha", name: "Alpha", plan_tier: "free", created_at: now }]);
      }
      return result([]);
    };
    const client = new RecordingClient(respond);
    await syncNormalizedState(client, sampleState());
    expect(keyRows.size).toBe(1);

    const pool: TenantPersistencePool = {
      query: (sql, params) => client.query(sql, params),
      connect: async () => client,
    };
    const state = await hydrateNormalizedState(pool);
    expect(state?.apiKeys[0]).toMatchObject({
      id: "k1",
      orgId: UUID_ORG,
      scopes: ["projects:read"],
      expiresAt: "2027-01-01T00:00:00.000Z",
      lastUsedAt: "2026-12-23T00:00:00.000Z",
      revokedAt: null,
    });
  });

  it("persists legacy rows as hash_version 1 and v2 rows as 2", async () => {
    const state = sampleState();
    const baseLog = state.auditLogsByOrg[UUID_ORG][0]!;
    state.auditLogsByOrg[UUID_ORG] = [
      { ...baseLog, id: "legacy", hashVersion: undefined },
      { ...baseLog, id: "v2", entryHash: "2".repeat(64), hashVersion: 2 },
    ];
    const client = new RecordingClient((sql) => {
      if (sql.includes("to_regclass")) return result([{ reg: "organizations" }]);
      if (sql.includes("information_schema.columns")) return result([{ ok: 1 }]);
      return undefined;
    });
    await expect(syncNormalizedState(client, state)).resolves.toBe(true);
    const inserts = client.calls.filter((c) =>
      c.sql.toLowerCase().startsWith("insert into enterprise_audit_logs"),
    );
    expect(inserts).toHaveLength(2);
    expect(inserts[0].sql).toContain("hash_version");
    expect(inserts[0].params[11]).toBe(1);
    expect(inserts[1].params[11]).toBe(2);
  });

  it("fails closed without runtime DDL when the hash_version column is missing", async () => {
    const client = new RecordingClient((sql, params) => {
      if (sql.includes("to_regclass")) return result([{ reg: "organizations" }]);
      if (
        sql.includes("information_schema.columns") &&
        params[0] === "enterprise_audit_logs" &&
        params[1] === "hash_version"
      ) {
        return result([]);
      }
      if (sql.includes("information_schema.columns")) return result([{ ok: 1 }]);
      return undefined;
    });
    await expect(syncNormalizedState(client, sampleState())).rejects.toBeInstanceOf(
      AuditHashSchemaError,
    );
    expect(client.calls.some((c) => /\b(?:ALTER|CREATE)\s+TABLE\b/i.test(c.sql))).toBe(false);
    expect(
      client.calls.some((c) => c.sql.toLowerCase().startsWith("insert into enterprise_audit_logs")),
    ).toBe(false);
  });

  it("fails closed when hydrating normalized audit rows without the hash_version column", async () => {
    const client = new RecordingClient((sql, params) => {
      if (sql.includes("to_regclass")) return result([{ reg: "organizations" }]);
      if (/FROM organizations/.test(sql)) {
        return result([
          {
            id: UUID_ORG,
            slug: "alpha",
            name: "Alpha",
            plan_tier: "free",
            created_at: "2026-12-22T00:00:00.000Z",
          },
        ]);
      }
      if (sql.includes("information_schema.columns")) {
        if (params[0] === "enterprise_audit_logs" && params[1] === "hash_version") {
          return result([]);
        }
        return result([{ ok: 1 }]);
      }
      return result([]);
    });
    const pool: TenantPersistencePool = {
      query: (sql, params) => client.query(sql, params),
      connect: async () => client,
    };
    await expect(hydrateNormalizedState(pool)).rejects.toBeInstanceOf(AuditHashSchemaError);
    expect(client.calls.some((c) => /\b(?:ALTER|CREATE)\s+TABLE\b/i.test(c.sql))).toBe(false);
    expect(client.calls.some((c) => /FROM enterprise_audit_logs/.test(c.sql))).toBe(false);
  });

  it("returns null when normalized tables have no organizations", async () => {
    const client = new RecordingClient((sql) => {
      if (sql.includes("to_regclass")) return result([{ reg: "organizations" }]);
      return result([]);
    });
    const pool: TenantPersistencePool = {
      query: (sql, params) => client.query(sql, params),
      connect: async () => client,
    };
    expect(await hydrateNormalizedState(pool)).toBeNull();
  });

  it("fails closed when tenant API-key lifecycle columns are missing", async () => {
    const syncClient = new RecordingClient((sql, params) => {
      if (sql.includes("to_regclass")) return result([{ reg: "organizations" }]);
      if (sql.includes("information_schema.columns")) {
        if (params[0] === "tenant_api_keys" && params[1] === "last_used_at") {
          return result([]);
        }
        return result([{ ok: 1 }]);
      }
      return result([]);
    });
    await expect(syncNormalizedState(syncClient, sampleState())).rejects.toBeInstanceOf(
      TenantApiKeySchemaError,
    );
    expect(
      syncClient.calls.some((call) => /CREATE TABLE|ALTER TABLE/i.test(call.sql)),
    ).toBe(false);

    const hydrateClient = new RecordingClient((sql, params) => {
      if (sql.includes("to_regclass")) return result([{ reg: "organizations" }]);
      if (/FROM organizations/.test(sql)) {
        return result([
          {
            id: UUID_ORG,
            slug: "alpha",
            name: "Alpha",
            plan_tier: "free",
            created_at: "2026-12-22T00:00:00.000Z",
          },
        ]);
      }
      if (sql.includes("information_schema.columns")) {
        if (params[0] === "tenant_api_keys" && params[1] === "expires_at") {
          return result([]);
        }
        return result([{ ok: 1 }]);
      }
      return result([]);
    });
    const pool: TenantPersistencePool = {
      query: (sql, params) => hydrateClient.query(sql, params),
      connect: async () => hydrateClient,
    };
    await expect(hydrateNormalizedState(pool)).rejects.toBeInstanceOf(
      TenantApiKeySchemaError,
    );
    expect(
      hydrateClient.calls.some((call) => /CREATE TABLE|ALTER TABLE/i.test(call.sql)),
    ).toBe(false);
  });
});

describe.skipIf(!PG_TEST_URL)("tenant API-key lifecycle (real Postgres round-trip)", () => {
  const schema = `qt72_lifecycle_${process.pid}_${Date.now()}`;
  let pool: import("pg").Pool | null = null;

  beforeAll(async () => {
    const pg = await import("pg");
    const admin = new pg.default.Pool({ connectionString: PG_TEST_URL });
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.end();
    pool = new pg.default.Pool({
      connectionString: PG_TEST_URL,
      options: `-c search_path=${schema}`,
    });
    for (const file of [
      "002_enterprise_saas.sql",
      "003_enterprise_auth.sql",
      "004_enterprise_roles_expansion.sql",
      "012_tenant_api_key_lifecycle.sql",
    ]) {
      await pool.query(readFileSync(path.join(MIGRATION_DIR, file), "utf8"));
    }
  });

  afterAll(async () => {
    if (pool) await pool.end();
    const pg = await import("pg");
    const admin = new pg.default.Pool({ connectionString: PG_TEST_URL });
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  });

  it("persists and updates expiresAt/lastUsedAt through migrations, upsert and hydrate", async () => {
    expect(pool).not.toBeNull();
    const state = sampleState();
    await syncNormalizedState(pool!, state);
    let restored = await hydrateNormalizedState(pool!);
    expect(restored?.apiKeys[0]).toMatchObject({
      id: "k1",
      scopes: ["projects:read"],
      expiresAt: "2027-01-01T00:00:00.000Z",
      lastUsedAt: "2026-12-23T00:00:00.000Z",
      revokedAt: null,
    });

    const updated = sampleState();
    updated.apiKeys[0].expiresAt = null;
    updated.apiKeys[0].lastUsedAt = "2026-12-24T12:00:00.000Z";
    await syncNormalizedState(pool!, updated);
    restored = await hydrateNormalizedState(pool!);
    expect(restored?.apiKeys[0]).toMatchObject({
      expiresAt: null,
      lastUsedAt: "2026-12-24T12:00:00.000Z",
    });
  });
});

describe.skipIf(!PG_TEST_URL)("tenant API-key lifecycle existing-schema upgrade", () => {
  const schema = `qt72_upgrade_${process.pid}_${Date.now()}`;
  const role = `qt72_upgrade_app_${process.pid}_${Date.now()}`;
  const ROLE_PASSWORD = ["qt72", "upgrade", "password"].join("-");

  it("fails closed before 012 and upgrades an existing schema for a restricted role", async () => {
    const pg = await import("pg");
    const bootstrap = new pg.default.Pool({ connectionString: PG_TEST_URL });
    await bootstrap.query(`CREATE SCHEMA ${schema}`);
    const admin = new pg.default.Pool({
      connectionString: PG_TEST_URL,
      options: `-c search_path=${schema}`,
    });
    let restricted: import("pg").Pool | null = null;
    try {
      for (const file of [
        "002_enterprise_saas.sql",
        "003_enterprise_auth.sql",
        "004_enterprise_roles_expansion.sql",
      ]) {
        await admin.query(readFileSync(path.join(MIGRATION_DIR, file), "utf8"));
      }
      // Simulate an older installation whose table predates both lifecycle
      // columns, before migration 012 is known to the runner.
      await admin.query("ALTER TABLE tenant_api_keys DROP COLUMN IF EXISTS expires_at");
      const before = await admin.query(
        "SELECT column_name FROM information_schema.columns " +
          "WHERE table_schema = $1 AND table_name = 'tenant_api_keys' " +
          "AND column_name IN ('expires_at', 'last_used_at')",
        [schema],
      );
      expect(before.rowCount).toBe(0);
      await admin.query(
        "INSERT INTO organizations (id, slug, name, plan_tier, status) " +
          "VALUES ($1, 'alpha', 'Alpha', 'free', 'active')",
        [UUID_ORG],
      );

      await bootstrap.query(
        `CREATE ROLE ${role} LOGIN PASSWORD '${ROLE_PASSWORD}' ` +
          "NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS",
      );
      await admin.query(`REVOKE CREATE ON SCHEMA ${schema} FROM PUBLIC`);
      await admin.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
      await admin.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${schema} TO ${role}`,
      );
      await admin.query(
        `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO ${role}`,
      );
      const url = new URL(PG_TEST_URL);
      url.username = role;
      url.password = ROLE_PASSWORD;
      restricted = new pg.default.Pool({
        connectionString: url.toString(),
        options: `-c search_path=${schema}`,
      });
      const syncAsRestricted = async (state: TenantStoreSnapshot): Promise<void> => {
        const client = await restricted!.connect();
        try {
          await client.query("BEGIN");
          await syncNormalizedState(client, state);
          await client.query("COMMIT");
        } catch (err) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw err;
        } finally {
          client.release();
        }
      };

      await expect(syncAsRestricted(sampleState())).rejects.toBeInstanceOf(
        TenantApiKeySchemaError,
      );
      await expect(hydrateNormalizedState(restricted)).rejects.toBeInstanceOf(
        TenantApiKeySchemaError,
      );
      const unmodified = await admin.query(
        "SELECT COUNT(*)::int AS n FROM tenant_api_keys",
      );
      expect(unmodified.rows[0].n).toBe(0);

      await admin.query(
        readFileSync(path.join(MIGRATION_DIR, "012_tenant_api_key_lifecycle.sql"), "utf8"),
      );
      const after = await admin.query(
        "SELECT column_name FROM information_schema.columns " +
          "WHERE table_schema = $1 AND table_name = 'tenant_api_keys' " +
          "AND column_name IN ('expires_at', 'last_used_at') ORDER BY column_name",
        [schema],
      );
      expect(after.rows.map((row) => row.column_name)).toEqual([
        "expires_at",
        "last_used_at",
      ]);

      await syncAsRestricted(sampleState());
      const restored = await hydrateNormalizedState(restricted);
      expect(restored?.apiKeys[0]).toMatchObject({
        id: "k1",
        scopes: ["projects:read"],
        expiresAt: "2027-01-01T00:00:00.000Z",
        lastUsedAt: "2026-12-23T00:00:00.000Z",
      });
    } finally {
      if (restricted) await restricted.end();
      await admin.end();
      await bootstrap.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await bootstrap.query(`DROP ROLE IF EXISTS ${role}`);
      await bootstrap.end();
    }
  }, 180_000);
});
