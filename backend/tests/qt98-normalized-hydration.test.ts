import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  hydrateNormalizedState,
  syncNormalizedState,
} from "../src/services/tenant-normalized-store.js";
import type {
  TenantPersistenceClient,
  TenantPersistencePool,
  TenantPersistenceResult,
  TenantStoreSnapshot,
} from "../src/services/tenant-store.js";

const ORG_A = "11111111-1111-4111-8111-111111111111";
const ORG_B = "44444444-4444-4444-8444-444444444444";
const USER_A = "22222222-2222-4222-8222-222222222222";
const USER_B = "55555555-5555-4555-8555-555555555555";
const PROJECT_A = "33333333-3333-4333-8333-333333333333";
const PROJECT_B = "66666666-6666-4666-8666-666666666666";
const PG_TEST_URL = process.env.QTRUST_TEST_PG_URL ?? "";
const MIGRATION_DIR = fileURLToPath(new URL("../src/db/migrations/", import.meta.url));
const ROLE_PASSWORD = ["qt98", "test", "password"].join("-");
const RLS_TABLES = [
  "projects",
  "crypto_assets",
  "tenant_api_keys",
  "enterprise_audit_logs",
  "usage_records",
  "subscriptions",
  "enterprise_refresh_tokens",
];

function rlsTableRows(override?: Record<string, Partial<Record<string, unknown>>>) {
  return RLS_TABLES.map((relname) => ({
    relname,
    owned: false,
    relrowsecurity: true,
    relforcerowsecurity: true,
    ...(override?.[relname] ?? {}),
  }));
}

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
      return result(rlsTableRows());
    }
    return custom ?? result([]);
  }
  release(): void {
    // no-op fake
  }
}

function poolFor(client: TenantPersistenceClient): TenantPersistencePool {
  return {
    query: (sql, params) => client.query(sql, params),
    connect: async () => client,
  };
}

function emptyState(): TenantStoreSnapshot {
  return {
    version: 1,
    orgs: [],
    users: [],
    memberships: [],
    apiKeys: [],
    projects: [],
    assets: [],
    auditLogsByOrg: {},
    subscriptionsByOrg: {},
    usageRecords: [],
    refreshTokens: [],
    securityEvents: [],
  };
}

function twoOrgState(): TenantStoreSnapshot {
  const now = "2026-12-22T00:00:00.000Z";
  return {
    version: 1,
    orgs: [
      { id: ORG_A, name: "Alpha", slug: "alpha", planTier: "free", createdAt: now },
      { id: ORG_B, name: "Beta", slug: "beta", planTier: "pro", createdAt: now },
    ],
    users: [
      {
        id: USER_A,
        email: "owner@alpha.example",
        fullName: "Alpha Owner",
        passwordHash: "scrypt$aa$bb",
        emailVerified: true,
        emailVerifiedAt: now,
        createdAt: now,
      },
      {
        id: USER_B,
        email: "owner@beta.example",
        fullName: "Beta Owner",
        passwordHash: "scrypt$cc$dd",
        emailVerified: false,
        createdAt: now,
      },
    ],
    memberships: [
      { id: "mA", orgId: ORG_A, userId: USER_A, role: "owner", createdAt: now },
      { id: "mB", orgId: ORG_B, userId: USER_B, role: "owner", createdAt: now },
    ],
    apiKeys: [
      {
        id: "kA",
        orgId: ORG_A,
        name: "alpha key",
        keyPrefix: "qt_ent_aaa",
        keyHash: "hash-a",
        scopes: ["scan:write"],
        createdBy: USER_A,
        revokedAt: null,
        createdAt: now,
      },
      {
        id: "kB",
        orgId: ORG_B,
        name: "beta key",
        keyPrefix: "qt_ent_bbb",
        keyHash: "hash-b",
        scopes: ["scan:write"],
        createdBy: USER_B,
        revokedAt: null,
        createdAt: now,
      },
    ],
    projects: [
      {
        id: PROJECT_A,
        orgId: ORG_A,
        name: "Alpha Core",
        description: "",
        repositoryRef: "repo-a",
        environment: "production",
        crqcHorizonYears: 8,
        createdBy: USER_A,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: PROJECT_B,
        orgId: ORG_B,
        name: "Beta Core",
        description: "",
        repositoryRef: "repo-b",
        environment: "staging",
        crqcHorizonYears: 8,
        createdBy: USER_B,
        createdAt: now,
        updatedAt: now,
      },
    ],
    assets: [
      {
        id: "aA",
        orgId: ORG_A,
        projectId: PROJECT_A,
        name: "alpha tls",
        algorithm: "RSA-2048",
        keySize: 2048,
        criticality: "High",
        location: "edge-a",
        internetFacing: true,
        dataShelfLifeYears: 7,
        migrationStatus: "discovered",
        notes: "",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "aB",
        orgId: ORG_B,
        projectId: PROJECT_B,
        name: "beta tls",
        algorithm: "ECDSA-P256",
        keySize: 256,
        criticality: "Medium",
        location: "edge-b",
        internetFacing: false,
        dataShelfLifeYears: 5,
        migrationStatus: "discovered",
        notes: "",
        createdAt: now,
        updatedAt: now,
      },
    ],
    auditLogsByOrg: {
      [ORG_A]: [
        {
          id: "lA",
          orgId: ORG_A,
          actorUserId: USER_A,
          actorEmail: "owner@alpha.example",
          action: "organization.onboarded",
          resourceType: "organization",
          resourceId: ORG_A,
          metadata: { planTier: "free" },
          prevHash: "0".repeat(64),
          entryHash: "1".repeat(64),
          createdAt: now,
        },
      ],
      [ORG_B]: [
        {
          id: "lB",
          orgId: ORG_B,
          actorUserId: USER_B,
          actorEmail: "owner@beta.example",
          action: "organization.onboarded",
          resourceType: "organization",
          resourceId: ORG_B,
          metadata: { planTier: "pro" },
          prevHash: "0".repeat(64),
          entryHash: "2".repeat(64),
          createdAt: now,
        },
      ],
    },
    subscriptionsByOrg: {
      [ORG_A]: {
        id: ORG_A,
        orgId: ORG_A,
        planTier: "free",
        status: "active",
        billingCycle: "monthly",
        providerCustomerId: null,
        providerSubscriptionId: null,
        currentPeriodStart: now,
        currentPeriodEnd: now,
        updatedAt: now,
      },
      [ORG_B]: {
        id: ORG_B,
        orgId: ORG_B,
        planTier: "pro",
        status: "active",
        billingCycle: "annual",
        providerCustomerId: "cus_b",
        providerSubscriptionId: "sub_b",
        currentPeriodStart: now,
        currentPeriodEnd: now,
        updatedAt: now,
      },
    },
    usageRecords: [
      { id: "uA", orgId: ORG_A, metric: "scans", quantity: 2, periodKey: "2026-12", recordedAt: now },
      { id: "uB", orgId: ORG_B, metric: "scans", quantity: 5, periodKey: "2026-12", recordedAt: now },
    ],
    refreshTokens: [
      {
        id: "rtA",
        userId: USER_A,
        orgId: ORG_A,
        tokenHash: "token-a",
        familyId: "fam-a",
        expiresAt: now,
        revokedAt: null,
        replacedBy: null,
        createdAt: now,
      },
      {
        id: "rtB",
        userId: USER_B,
        orgId: ORG_B,
        tokenHash: "token-b",
        familyId: "fam-b",
        expiresAt: now,
        revokedAt: null,
        replacedBy: null,
        createdAt: now,
      },
    ],
    securityEvents: [],
  };
}

describe("QT-98 normalized hydration tenant isolation", () => {
  it("uses explicit org predicates for every tenant table during hydration", async () => {
    const orgRows = [
      { id: ORG_A, slug: "alpha", name: "Alpha", plan_tier: "free", created_at: "2026-12-22T00:00:00.000Z" },
      { id: ORG_B, slug: "beta", name: "Beta", plan_tier: "pro", created_at: "2026-12-22T00:00:00.000Z" },
    ];
    const client = new RecordingClient((sql) => {
      if (sql.includes("to_regclass")) return result([{ reg: "organizations" }]);
      if (/FROM pg_roles/.test(sql)) return result([{ rolsuper: false, rolbypassrls: false }]);
      if (/FROM organizations/.test(sql)) return result(orgRows);
      return result([]);
    });
    const state = await hydrateNormalizedState(poolFor(client));
    expect(state?.orgs).toHaveLength(2);

    for (const table of [
      "memberships",
      "projects",
      "crypto_assets",
      "tenant_api_keys",
      "enterprise_audit_logs",
      "subscriptions",
      "usage_records",
      "enterprise_refresh_tokens",
    ]) {
      const calls = client.calls.filter((call) => new RegExp(`FROM ${table}\\b`).test(call.sql));
      expect(calls, table).toHaveLength(2);
      for (const call of calls) {
        expect(call.sql, table).toMatch(/org_id = \$1/);
        expect([ORG_A, ORG_B]).toContain(call.params[0]);
      }
      expect(new Set(calls.map((call) => call.params[0])), table).toEqual(new Set([ORG_A, ORG_B]));
    }
  });

  it("refuses normalized sync and hydration under superuser or BYPASSRLS roles", async () => {
    for (const flags of [
      { rolsuper: true, rolbypassrls: false },
      { rolsuper: false, rolbypassrls: true },
    ]) {
      const client = new RecordingClient((sql) => {
        if (sql.includes("to_regclass")) return result([{ reg: "organizations" }]);
        if (/FROM pg_roles/.test(sql)) return result([flags]);
        if (/FROM organizations/.test(sql)) {
          return result([{ id: ORG_A, slug: "alpha", name: "Alpha", plan_tier: "free", created_at: "2026-12-22T00:00:00.000Z" }]);
        }
        return result([]);
      });
      expect(await syncNormalizedState(client, emptyState())).toBe(false);
      expect(await hydrateNormalizedState(poolFor(client))).toBeNull();
    }
  });

  it("refuses table owners and tables without FORCE RLS", async () => {
    const cases = [
      { owned: true, relrowsecurity: true, relforcerowsecurity: true },
      { owned: false, relrowsecurity: false, relforcerowsecurity: true },
      { owned: false, relrowsecurity: true, relforcerowsecurity: false },
    ];
    for (const bad of cases) {
      const client = new RecordingClient((sql) => {
        if (sql.includes("to_regclass")) return result([{ reg: "organizations" }]);
        if (/FROM pg_roles/.test(sql)) return result([{ rolsuper: false, rolbypassrls: false }]);
        if (/FROM pg_class/.test(sql)) return result(rlsTableRows({ projects: bad }));
        if (/FROM organizations/.test(sql)) {
          return result([{ id: ORG_A, slug: "alpha", name: "Alpha", plan_tier: "free", created_at: "2026-12-22T00:00:00.000Z" }]);
        }
        return result([]);
      });
      expect(await syncNormalizedState(client, emptyState())).toBe(false);
      expect(await hydrateNormalizedState(poolFor(client))).toBeNull();
    }
  });
});

describe.skipIf(!PG_TEST_URL)("QT-98 two-org Postgres isolation with restricted role", () => {
  it("round-trips two organizations without mixed or duplicated rows", async () => {
    const pg = await import("pg");
    const schema = `qt98_hydration_${process.pid}_${Date.now()}`;
    const role = `qt98_app_${process.pid}_${Date.now()}`;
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
        "005_tenant_state_snapshots.sql",
      ]) {
        await admin.query(readFileSync(path.join(MIGRATION_DIR, file), "utf8"));
      }
      await admin.query(
        `CREATE ROLE ${role} LOGIN PASSWORD '${ROLE_PASSWORD}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`,
      );
      await admin.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
      await admin.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${schema} TO ${role}`);
      await admin.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO ${role}`);

      const url = new URL(PG_TEST_URL);
      url.username = role;
      url.password = ROLE_PASSWORD;
      restricted = new pg.default.Pool({
        connectionString: url.toString(),
        options: `-c search_path=${schema}`,
      });
      const state = twoOrgState();
      const client = await restricted.connect();
      try {
        await client.query("BEGIN");
        expect(await syncNormalizedState(client, state)).toBe(true);
        await client.query("COMMIT");
      } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
      expect(await hydrateNormalizedState(admin)).toBeNull();

      const restored = await hydrateNormalizedState(restricted);
      expect(restored).not.toBeNull();
      expect(restored!.orgs.map((o) => o.id).sort()).toEqual([ORG_A, ORG_B].sort());
      expect(restored!.memberships.map((m) => m.orgId).sort()).toEqual([ORG_A, ORG_B].sort());
      expect(restored!.projects.map((p) => p.orgId).sort()).toEqual([ORG_A, ORG_B].sort());
      expect(restored!.assets.map((a) => a.orgId).sort()).toEqual([ORG_A, ORG_B].sort());
      expect(restored!.apiKeys.map((k) => k.orgId).sort()).toEqual([ORG_A, ORG_B].sort());
      expect(restored!.usageRecords.map((u) => u.orgId).sort()).toEqual([ORG_A, ORG_B].sort());
      expect(restored!.refreshTokens?.map((t) => t.orgId).sort()).toEqual([ORG_A, ORG_B].sort());
      expect(restored!.auditLogsByOrg[ORG_A]?.map((l) => l.id)).toEqual(["lA"]);
      expect(restored!.auditLogsByOrg[ORG_B]?.map((l) => l.id)).toEqual(["lB"]);
      expect(restored!.subscriptionsByOrg[ORG_A]?.planTier).toBe("free");
      expect(restored!.subscriptionsByOrg[ORG_B]?.planTier).toBe("pro");
      expect(
        restored!.usageRecords.find((u) => u.orgId === ORG_A)?.quantity,
      ).toBe(2);
      expect(
        restored!.usageRecords.find((u) => u.orgId === ORG_B)?.quantity,
      ).toBe(5);

      // Prove PostgreSQL RLS is actually enforced for the restricted role:
      // without the tenant GUC no rows are visible, and with org A's GUC only
      // org A's project is visible.
      const isolationClient = await restricted.connect();
      try {
        await isolationClient.query("BEGIN");
        const noGuc = await isolationClient.query("SELECT COUNT(*)::int AS n FROM projects");
        expect(noGuc.rows[0].n).toBe(0);
        await isolationClient.query("SELECT set_config('app.current_org_id', $1, true)", [ORG_A]);
        const scoped = await isolationClient.query("SELECT org_id FROM projects");
        expect(scoped.rows.map((row) => row.org_id)).toEqual([ORG_A]);
        await isolationClient.query("ROLLBACK");
      } finally {
        isolationClient.release();
      }
    } finally {
      if (restricted) await restricted.end();
      await admin.end();
      await bootstrap.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
      await bootstrap.query(`DROP ROLE IF EXISTS ${role}`);
      await bootstrap.end();
    }
  });
});
