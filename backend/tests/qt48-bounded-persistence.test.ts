import { afterEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import {
  TenantStore,
  currentPeriodKey,
  usageRetentionMonths,
  type TenantPersistenceClient,
  type TenantPersistencePool,
  type TenantPersistenceResult,
  type TenantStoreSnapshot,
  type UsageRecord,
} from "../src/services/tenant-store.js";

const TEST_KEY_PEPPER = ["qt48", "test", "fixture"].join("-");

function testApiKeyDigest(plaintext: string): string {
  return createHmac("sha256", TEST_KEY_PEPPER).update(plaintext).digest("hex");
}

/**
 * QT-48 — bounded per-tenant persistence work.
 *
 * These tests pin the performance-shaped guarantees without a live database or
 * timing thresholds: unchanged flushes perform zero serialization/DB work,
 * every mutator marks dirty, API-key and usage lookups do not scan whole
 * tables, retention bounds state, and audit verification is incremental.
 */

interface Deferred {
  promise: Promise<void>;
  resolve: () => void;
}

function deferred(): Deferred {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

class FakeSnapshotDb implements TenantPersistencePool {
  row: { state: TenantStoreSnapshot; version: number } | null = null;
  queries: Array<{ text: string; params?: unknown[] }> = [];
  connectCalls = 0;
  releases = 0;
  pauseBeforeUpdate: Promise<void> | null = null;
  paused = false;
  failNextUpdate = false;

  private run(text: string, params?: unknown[]): TenantPersistenceResult {
    this.queries.push({ text, params });
    const upper = text.toUpperCase();
    if (upper === "BEGIN" || upper === "COMMIT" || upper === "ROLLBACK") {
      return { rows: [], rowCount: 0 };
    }
    if (text.includes("pg_advisory_xact_lock")) return { rows: [], rowCount: 0 };
    if (upper.startsWith("CREATE TABLE") || upper.startsWith("ALTER TABLE")) {
      return { rows: [], rowCount: 0 };
    }
    if (text.includes("SELECT state, version")) {
      return this.row
        ? {
            rows: [
              { state: structuredClone(this.row.state), version: String(this.row.version) },
            ],
            rowCount: 1,
          }
        : { rows: [], rowCount: 0 };
    }
    if (text.includes("SELECT version FROM tenant_state_snapshots")) {
      return this.row
        ? { rows: [{ version: String(this.row.version) }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }
    if (text.includes("UPDATE tenant_state_snapshots SET state")) {
      if (!this.row) return { rows: [], rowCount: 0 };
      if (this.failNextUpdate) {
        this.failNextUpdate = false;
        throw new Error("simulated persistence failure");
      }
      this.row = {
        state: JSON.parse(String(params?.[0])) as TenantStoreSnapshot,
        version: this.row.version + 1,
      };
      return { rows: [{ version: String(this.row.version) }], rowCount: 1 };
    }
    if (text.includes("INSERT INTO tenant_state_snapshots")) {
      if (this.row) throw new Error("duplicate key value violates unique constraint");
      this.row = {
        state: JSON.parse(String(params?.[0])) as TenantStoreSnapshot,
        version: 1,
      };
      return { rows: [{ version: "1" }], rowCount: 1 };
    }
    // Normalized-schema probe (QT-98): report the schema absent so hydration
    // falls back to the snapshot row this fake is built around.
    if (text.includes("to_regclass")) {
      return { rows: [{ reg: null }], rowCount: 1 };
    }
    // Force any other unexpected statement to fail loudly.
    throw new Error(`Unexpected SQL: ${text}`);
  }

  async query(text: string, params?: unknown[]): Promise<TenantPersistenceResult> {
    return this.run(text, params);
  }

  async connect(): Promise<TenantPersistenceClient> {
    this.connectCalls += 1;
    return {
      query: async (text, params) => {
        if (
          text.includes("UPDATE tenant_state_snapshots SET state") &&
          this.pauseBeforeUpdate &&
          !this.paused
        ) {
          this.paused = true;
          await this.pauseBeforeUpdate;
        }
        return this.run(text, params);
      },
      release: () => {
        this.releases += 1;
      },
    };
  }
}

interface SeedIds {
  orgId: string;
  userId: string;
  membershipId: string;
  apiKeyId: string;
  projectId: string;
  assetId: string;
  refreshId: string;
  plaintextKey: string;
}

function seedState(): { snapshot: TenantStoreSnapshot; ids: SeedIds } {
  process.env.QTRUST_TENANT_KEY_PEPPER = TEST_KEY_PEPPER;
  const store = new TenantStore();
  const org = store.createOrganization("Seed Org");
  const user = store.createUser({
    email: "seed@example.test",
    fullName: "Seed User",
    passwordHash: "hash",
  });
  const membership = store.addMembership(org.id, user.id, "owner");
  const apiKey = store.createTenantApiKey({
    orgId: org.id,
    name: "seed key",
    scopes: ["scan:read"],
    createdBy: user.id,
  });
  const project = store.createProject({ orgId: org.id, name: "Core", createdBy: user.id });
  const asset = store.createAsset({
    orgId: org.id,
    projectId: project.id,
    name: "TLS",
    algorithm: "RSA-2048",
  });
  store.appendAuditLog({
    orgId: org.id,
    actorUserId: user.id,
    actorEmail: user.email,
    action: "seed.audit",
    resourceType: "asset",
    resourceId: asset.id,
  });
  store.recordUsage(org.id, "scans", 2);
  const refresh = store.createRefreshToken({
    userId: user.id,
    orgId: org.id,
    tokenHash: "seed-token-hash",
    expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  });
  const snapshot = JSON.parse(JSON.stringify(store.exportState())) as TenantStoreSnapshot;
  const seedPlaintextKey = ["qt48", "seed", "fixture"].join("-");
  const storedKey = snapshot.apiKeys.find((key) => key.id === apiKey.record.id)!;
  storedKey.keyHash = testApiKeyDigest(seedPlaintextKey);
  return {
    snapshot,
    ids: {
      orgId: org.id,
      userId: user.id,
      membershipId: membership.id,
      apiKeyId: apiKey.record.id,
      projectId: project.id,
      assetId: asset.id,
      refreshId: refresh.id,
      plaintextKey: seedPlaintextKey,
    },
  };
}

async function hydratedStore(snapshot: TenantStoreSnapshot, version = 1) {
  const db = new FakeSnapshotDb();
  db.row = { state: structuredClone(snapshot), version };
  const store = new TenantStore({ pool: db });
  expect(await store.hydrateFromPostgres()).toBe(true);
  return { store, db };
}

function emptySnapshot(usageRecords: UsageRecord[] = []): TenantStoreSnapshot {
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
    usageRecords,
    securityEvents: [],
  };
}

function usageRow(
  id: string,
  periodKey: string,
  quantity: number,
  orgId = "org-1",
): UsageRecord {
  return {
    id,
    orgId,
    metric: "scans",
    quantity,
    periodKey,
    recordedAt: "2026-12-01T00:00:00.000Z",
  };
}

describe("QT-48 bounded persistence", () => {
  afterEach(() => {
    delete process.env.QTRUST_USAGE_RETENTION_MONTHS;
    delete process.env.QTRUST_TENANT_KEY_PEPPER;
  });

  it("skips serialization and DB work for unchanged flushes, like health/read responses", async () => {
    const { snapshot } = seedState();
    const { store, db } = await hydratedStore(snapshot);
    expect(store.hasUnsavedChanges()).toBe(false);
    expect(store.persistenceMetrics()).toMatchObject({
      flushesRequested: 0,
      stateSerializations: 0,
      durableWrites: 0,
      cleanFlushesSkipped: 0,
    });

    db.queries = [];
    const connectsBefore = db.connectCalls;
    for (let i = 0; i < 25; i++) await store.flush();

    expect(store.persistenceMetrics()).toMatchObject({
      flushesRequested: 25,
      stateSerializations: 0,
      durableWrites: 0,
      cleanFlushesSkipped: 25,
      dirty: false,
    });
    expect(db.connectCalls).toBe(connectsBefore);
    expect(db.queries).toHaveLength(0);
    expect(db.row?.version).toBe(1);
  });

  it("serializes and writes once after a mutation, then skips clean flushes again", async () => {
    const { snapshot, ids } = seedState();
    const { store, db } = await hydratedStore(snapshot);

    store.updateOrganizationPlan(ids.orgId, "pro");
    expect(store.hasUnsavedChanges()).toBe(true);
    await store.flush();
    expect(db.row?.version).toBe(2);
    expect(store.hasUnsavedChanges()).toBe(false);
    expect(store.persistenceMetrics()).toMatchObject({
      stateSerializations: 1,
      durableWrites: 1,
    });

    for (let i = 0; i < 10; i++) await store.flush();
    expect(db.row?.version).toBe(2);
    expect(store.persistenceMetrics()).toMatchObject({
      stateSerializations: 1,
      durableWrites: 1,
    });
  });

  it("marks dirty on every mutator, including nested record updates", async () => {
    const { snapshot, ids } = seedState();
    const mutators: Array<[string, (store: TenantStore, ids: SeedIds) => void]> = [
      ["createOrganization", (s) => void s.createOrganization("Another Org")],
      ["updateOrganizationPlan", (s, i) => void s.updateOrganizationPlan(i.orgId, "enterprise")],
      [
        "createUser",
        (s) =>
          void s.createUser({
            email: "second@example.test",
            fullName: "Second",
            passwordHash: "hash2",
          }),
      ],
      ["addMembership existing role", (s, i) => void s.addMembership(i.orgId, i.userId, "admin")],
      [
        "updateMembershipRole",
        (s, i) => void s.updateMembershipRole(i.orgId, i.membershipId, "admin"),
      ],
      ["removeMembership", (s, i) => void s.removeMembership(i.orgId, i.membershipId)],
      [
        "createTenantApiKey",
        (s, i) =>
          void s.createTenantApiKey({
            orgId: i.orgId,
            name: "second key",
            scopes: [],
            createdBy: i.userId,
          }),
      ],
      ["revokeTenantApiKey", (s, i) => void s.revokeTenantApiKey(i.orgId, i.apiKeyId)],
      [
        "createProject",
        (s, i) => void s.createProject({ orgId: i.orgId, name: "P2", createdBy: i.userId }),
      ],
      ["updateProject", (s, i) => void s.updateProject(i.orgId, i.projectId, { name: "Renamed" })],
      ["deleteProject", (s, i) => void s.deleteProject(i.orgId, i.projectId)],
      [
        "createAsset",
        (s, i) =>
          void s.createAsset({
            orgId: i.orgId,
            projectId: i.projectId,
            name: "A2",
            algorithm: "RSA-2048",
          }),
      ],
      [
        "updateAsset",
        (s, i) => void s.updateAsset(i.orgId, i.projectId, i.assetId, { notes: "changed" }),
      ],
      ["deleteAsset", (s, i) => void s.deleteAsset(i.orgId, i.projectId, i.assetId)],
      [
        "appendAuditLog",
        (s, i) =>
          void s.appendAuditLog({
            orgId: i.orgId,
            actorUserId: i.userId,
            actorEmail: "seed@example.test",
            action: "test.action",
            resourceType: "asset",
            resourceId: i.assetId,
          }),
      ],
      ["upsertSubscription", (s, i) => void s.upsertSubscription(i.orgId, { status: "past_due" })],
      ["recordUsage", (s, i) => void s.recordUsage(i.orgId, "scans", 1)],
      [
        "createRefreshToken",
        (s, i) =>
          void s.createRefreshToken({
            userId: i.userId,
            orgId: i.orgId,
            tokenHash: "new-token-hash",
            expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          }),
      ],
      ["markRefreshTokenRotated", (s, i) => void s.markRefreshTokenRotated(i.refreshId, "next-id")],
      ["revokeRefreshToken", (s, i) => void s.revokeRefreshToken(i.refreshId)],
      [
        "revokeRefreshTokenFamily",
        (s, i) => {
          const family = s.getRefreshTokenById(i.refreshId)?.familyId;
          expect(family).toBeTruthy();
          void s.revokeRefreshTokenFamily(family!);
        },
      ],
      ["revokeAllRefreshTokensForUser", (s, i) => void s.revokeAllRefreshTokensForUser(i.userId)],
      ["markUserEmailVerified", (s, i) => void s.markUserEmailVerified(i.userId)],
      [
        "recordSecurityEvent",
        (s, i) =>
          void s.recordSecurityEvent({
            orgId: i.orgId,
            severity: "info",
            category: "test",
            message: "test event",
          }),
      ],
    ];

    for (const [name, mutate] of mutators) {
      const { store, db } = await hydratedStore(snapshot);
      expect(store.hasUnsavedChanges(), `${name}: clean after hydrate`).toBe(false);
      mutate(store, ids);
      expect(store.hasUnsavedChanges(), `${name}: marks dirty`).toBe(true);
      const before = store.persistenceMetrics();
      await store.flush();
      const after = store.persistenceMetrics();
      expect(after.durableWrites - before.durableWrites, `${name}: writes once`).toBe(1);
      expect(after.stateSerializations - before.stateSerializations, `${name}: serializes once`).toBe(1);
      expect(store.hasUnsavedChanges(), `${name}: clean after flush`).toBe(false);
      expect(db.row?.version, `${name}: persisted version`).toBe(2);
    }
  });

  it("marks snapshot import and reset dirty", async () => {
    const { snapshot, ids } = seedState();
    const { store } = await hydratedStore(snapshot);
    store.reset();
    expect(store.hasUnsavedChanges()).toBe(true);
    expect(store.lookupTenantApiKey(ids.plaintextKey)).toBeNull();
    expect(store.getMonthlyUsage(ids.orgId).scans).toBe(0);

    store.importState(snapshot);
    expect(store.hasUnsavedChanges()).toBe(true);
    expect(store.lookupTenantApiKey(ids.plaintextKey)?.id).toBe(ids.apiKeyId);

    const invalid = new TenantStore();
    invalid.reset();
    invalid.importState({ ...snapshot, version: 2 as unknown as 1 });
    expect(invalid.hasUnsavedChanges()).toBe(true);
  });

  it("keeps dirty when state mutates while a flush is in flight", async () => {
    const { snapshot, ids } = seedState();
    const { store, db } = await hydratedStore(snapshot);
    const gate = deferred();
    db.pauseBeforeUpdate = gate.promise;

    store.updateOrganizationPlan(ids.orgId, "pro");
    const firstFlush = store.flush();
    while (!db.paused) await new Promise((resolve) => setTimeout(resolve, 0));

    store.recordUsage(ids.orgId, "scans", 1);
    expect(store.hasUnsavedChanges()).toBe(true);
    gate.resolve();
    await firstFlush;

    expect(db.row?.version).toBe(2);
    const persistedAfterFirst = db.row?.state as TenantStoreSnapshot;
    expect(persistedAfterFirst.usageRecords[0].quantity).toBe(2);
    expect(store.hasUnsavedChanges()).toBe(true);

    await store.flush();
    expect(db.row?.version).toBe(3);
    const persistedAfterSecond = db.row?.state as TenantStoreSnapshot;
    expect(persistedAfterSecond.usageRecords[0].quantity).toBe(3);
    expect(store.hasUnsavedChanges()).toBe(false);
    expect(store.persistenceMetrics().durableWrites).toBe(2);
  });

  it("restores dirty when a persistence flush fails", async () => {
    const { snapshot, ids } = seedState();
    const { store, db } = await hydratedStore(snapshot);
    store.updateOrganizationPlan(ids.orgId, "pro");
    db.failNextUpdate = true;
    await expect(store.flush()).rejects.toThrow("simulated persistence failure");
    expect(store.hasUnsavedChanges()).toBe(true);
    expect(db.row?.version).toBe(1);

    await store.flush();
    expect(db.row?.version).toBe(2);
    expect(store.hasUnsavedChanges()).toBe(false);
    expect(db.releases).toBe(db.connectCalls);
  });

  it("looks up tenant API keys by digest without scanning the key map", () => {
    const { snapshot: baseSnapshot } = seedState();
    const rawKeys = Array.from({ length: 500 }, (_, i) =>
      ["qt48", "key", String(i)].join("-"),
    );
    const baseKey = baseSnapshot.apiKeys[0]!;
    const snapshot: TenantStoreSnapshot = {
      ...baseSnapshot,
      apiKeys: rawKeys.map((raw, i) => ({
        ...baseKey,
        id: `api-key-${i}`,
        name: `key-${i}`,
        keyPrefix: "qt_ent_",
        keyHash: testApiKeyDigest(raw),
      })),
    };
    const store = new TenantStore();
    store.importState(snapshot);
    const orgId = baseSnapshot.orgs[0]!.id;
    const keys = rawKeys.map((raw, i) => ({ raw, id: `api-key-${i}` }));
    const target = keys[250];

    // If lookup ever falls back to scanning apiKeys.values(), this throws.
    const internals = store as unknown as { apiKeys: Map<string, unknown> };
    const originalValues = internals.apiKeys.values;
    let scanned = 0;
    internals.apiKeys.values = function () {
      scanned += 1;
      throw new Error("lookup must not scan all keys");
    } as typeof originalValues;

    let foundId: string | null;
    try {
      foundId = store.lookupTenantApiKey(target.raw)?.id ?? null;
    } finally {
      internals.apiKeys.values = originalValues;
    }
    expect(foundId).toBe(target.id);
    expect(scanned).toBe(0);
    expect(store.lookupTenantApiKey("qt_ent_unknown")).toBeNull();

    expect(store.revokeTenantApiKey(orgId, target.id)).toBe(true);
    expect(store.lookupTenantApiKey(target.raw)?.revokedAt).toBeTruthy();

    const restored = new TenantStore();
    restored.importState(JSON.parse(JSON.stringify(store.exportState())));
    expect(restored.lookupTenantApiKey(target.raw)?.id).toBe(target.id);
    expect(restored.lookupTenantApiKey(keys[251].raw)?.id).toBe(keys[251].id);

    // Legacy snapshots with uppercase hex digests still match (old lookup
    // compared decoded bytes, not the textual digest).
    const upper = JSON.parse(JSON.stringify(store.exportState())) as TenantStoreSnapshot;
    const upperKey = upper.apiKeys.find((k) => k.id === target.id)!;
    upperKey.keyHash = upperKey.keyHash.toUpperCase();
    const upperStore = new TenantStore();
    upperStore.importState(upper);
    expect(upperStore.lookupTenantApiKey(target.raw)?.id).toBe(target.id);

    restored.reset();
    expect(restored.lookupTenantApiKey(target.raw)).toBeNull();
  });

  it("coalesces metered calls into per-org/period counters and isolates tenants", () => {
    const store = new TenantStore();
    const orgA = store.createOrganization("A");
    const orgB = store.createOrganization("B");
    const period = currentPeriodKey();
    for (let i = 0; i < 1000; i++) store.recordUsage(orgA.id, "scans", 1, period);
    store.recordUsage(orgA.id, "scans", 5, period);
    store.recordUsage(orgA.id, "reports", 2, period);
    store.recordUsage(orgB.id, "scans", 7, period);

    expect(store.exportState().usageRecords).toHaveLength(3);
    expect(store.getMonthlyUsage(orgA.id, period)).toEqual({
      scans: 1005,
      ai_queries: 0,
      reports: 2,
      kms_signs: 0,
    });
    expect(store.getMonthlyUsage(orgB.id, period)).toEqual({
      scans: 7,
      ai_queries: 0,
      reports: 0,
      kms_signs: 0,
    });
    expect(store.getMonthlyUsage(orgA.id, "1999-01").scans).toBe(0);

    const totals = store.getMonthlyUsage(orgA.id, period);
    totals.scans = 999_999;
    expect(store.getMonthlyUsage(orgA.id, period).scans).toBe(1005);
  });

  it("reads monthly usage from the per-period index without scanning usage rows", () => {
    const store = new TenantStore();
    const period = currentPeriodKey();
    store.recordUsage("org-1", "scans", 7, period);
    const internals = store as unknown as { usageRecords: UsageRecord[] };
    const original = internals.usageRecords;
    let scanned = 0;
    internals.usageRecords = new Proxy(original, {
      get(target, prop, receiver) {
        if (prop === "length" || prop === Symbol.iterator || prop === "values") {
          scanned += 1;
          throw new Error("monthly usage must not scan all usage rows");
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    try {
      expect(store.getMonthlyUsage("org-1", period).scans).toBe(7);
      expect(store.getMonthlyUsage("org-2", period).scans).toBe(0);
    } finally {
      internals.usageRecords = original;
    }
    expect(scanned).toBe(0);
  });

  it("coalesces legacy per-call usage rows on import without changing snapshot format", () => {
    const period = currentPeriodKey();
    const now = new Date().toISOString();
    const snapshot = emptySnapshot([
      { id: "u1", orgId: "org-1", metric: "scans", quantity: 2, periodKey: period, recordedAt: now },
      { id: "u2", orgId: "org-1", metric: "scans", quantity: 3, periodKey: period, recordedAt: now },
      { id: "u3", orgId: "org-1", metric: "scans", quantity: 4, periodKey: period, recordedAt: now },
      { id: "u4", orgId: "org-2", metric: "scans", quantity: 1, periodKey: period, recordedAt: now },
    ]);
    const store = new TenantStore();
    store.importState(snapshot);

    const exported = store.exportState();
    expect(exported.version).toBe(1);
    expect(exported.usageRecords).toHaveLength(2);
    expect(exported.usageRecords.find((r) => r.orgId === "org-1")).toMatchObject({
      id: "u1",
      metric: "scans",
      periodKey: period,
      quantity: 9,
    });
    expect(store.getMonthlyUsage("org-1", period).scans).toBe(9);
    expect(store.getMonthlyUsage("org-2", period).scans).toBe(1);

    store.recordUsage("org-1", "scans", 1, period);
    expect(store.getMonthlyUsage("org-1", period).scans).toBe(10);
    expect(store.exportState().usageRecords).toHaveLength(2);
  });

  it("prunes usage rows outside the retention window while keeping indexed totals", () => {
    const now = new Date("2026-12-15T00:00:00.000Z");
    const snapshot = emptySnapshot([
      usageRow("old-2024", "2024-01", 1),
      usageRow("old-2025-01", "2025-01", 1),
      usageRow("old-2025-11", "2025-11", 1),
      usageRow("boundary-2025-12", "2025-12", 2),
      usageRow("keep-2026-01", "2026-01", 3),
      usageRow("current-2026-12", "2026-12", 4),
      usageRow("other-org", "2024-01", 5, "org-2"),
      usageRow("malformed", "n/a", 6),
    ]);
    const store = new TenantStore();
    store.importState(snapshot);

    expect(store.pruneUsageRecords(now)).toBe(4);
    const retained = store.exportState().usageRecords.map((r) => r.id).sort();
    expect(retained).toEqual([
      "boundary-2025-12",
      "current-2026-12",
      "keep-2026-01",
      "malformed",
    ]);
    expect(store.getMonthlyUsage("org-1", "2026-12").scans).toBe(4);
    expect(store.getMonthlyUsage("org-1", "2025-11").scans).toBe(0);
    expect(store.getMonthlyUsage("org-2", "2024-01").scans).toBe(0);
    expect(store.getMonthlyUsage("org-1", "2025-12").scans).toBe(2);
    expect(store.pruneUsageRecords(now)).toBe(0);
  });

  it("honours QTRUST_USAGE_RETENTION_MONTHS bounds", () => {
    expect(usageRetentionMonths({} as NodeJS.ProcessEnv)).toBe(13);
    expect(usageRetentionMonths({ QTRUST_USAGE_RETENTION_MONTHS: "2" } as NodeJS.ProcessEnv)).toBe(2);
    expect(usageRetentionMonths({ QTRUST_USAGE_RETENTION_MONTHS: "0" } as NodeJS.ProcessEnv)).toBe(13);
    expect(usageRetentionMonths({ QTRUST_USAGE_RETENTION_MONTHS: "999" } as NodeJS.ProcessEnv)).toBe(120);

    process.env.QTRUST_USAGE_RETENTION_MONTHS = "2";
    const now = new Date("2026-12-15T00:00:00.000Z");
    const store = new TenantStore();
    store.importState(
      emptySnapshot([
        usageRow("2025-12", "2025-12", 1),
        usageRow("2026-10", "2026-10", 1),
        usageRow("2026-11", "2026-11", 1),
        usageRow("2026-12", "2026-12", 1),
      ]),
    );
    expect(store.pruneUsageRecords(now)).toBe(2);
    expect(store.exportState().usageRecords.map((r) => r.periodKey).sort()).toEqual([
      "2026-11",
      "2026-12",
    ]);
  });

  it("applies retention cleanup on metered/token write paths and persists it", async () => {
    const current = currentPeriodKey();
    const carrier = new TenantStore();
    carrier.importState(
      emptySnapshot([
        usageRow("old", "2020-01", 9, "org-old"),
        usageRow("current", current, 2, "org-old"),
      ]),
    );
    const snapshot = carrier.exportState();
    snapshot.refreshTokens = [
      {
        id: "rt-old",
        userId: "u",
        orgId: "o",
        tokenHash: "expired-hash",
        familyId: "fam",
        expiresAt: "2020-01-01T00:00:00.000Z",
        revokedAt: null,
        replacedBy: null,
        createdAt: "2020-01-01T00:00:00.000Z",
      },
    ];
    const { store, db } = await hydratedStore(snapshot);
    const before = store.persistenceMetrics();

    // A clean read (flush) stays O(1): no pruning, serialization, or write.
    await store.flush();
    expect(db.row?.version).toBe(1);
    expect(store.hasUnsavedChanges()).toBe(false);
    expect(store.persistenceMetrics().stateSerializations - before.stateSerializations).toBe(0);
    expect(store.exportState().usageRecords.map((r) => r.id)).toContain("old");

    // Metered usage and a new refresh token trigger throttled retention cleanup
    // on their write paths; the next flush persists the bounded state.
    store.recordUsage("org-old", "scans", 1, current);
    store.createRefreshToken({
      userId: "u-new",
      orgId: "o-new",
      tokenHash: "fresh-hash",
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(store.hasUnsavedChanges()).toBe(true);
    await store.flush();
    expect(db.row?.version).toBe(2);
    expect(store.persistenceMetrics().durableWrites - before.durableWrites).toBe(1);
    const persisted = db.row?.state as TenantStoreSnapshot;
    expect(persisted.usageRecords.map((r) => r.id)).toEqual(["current"]);
    expect(store.getMonthlyUsage("org-old", current).scans).toBe(3);
    expect(persisted.refreshTokens?.map((t) => t.tokenHash)).toEqual(["fresh-hash"]);

    await store.flush();
    expect(db.row?.version).toBe(2);
  });

  it("prunes only expired refresh tokens and keeps hash/family/user indexes consistent", () => {
    const store = new TenantStore();
    const future = new Date(Date.now() + 3_600_000).toISOString();
    const past = new Date(Date.now() - 3_600_000).toISOString();
    const expired = store.createRefreshToken({
      userId: "u1",
      orgId: "o1",
      tokenHash: "expired-hash",
      familyId: "fam-expired",
      expiresAt: past,
    });
    const active = store.createRefreshToken({
      userId: "u3",
      orgId: "o1",
      tokenHash: "active-hash",
      familyId: "fam-active",
      expiresAt: future,
    });
    const revoked = store.createRefreshToken({
      userId: "u2",
      orgId: "o2",
      tokenHash: "revoked-hash",
      familyId: "fam-revoked",
      expiresAt: future,
    });
    store.revokeRefreshToken(revoked.id);

    expect(store.getRefreshTokenByHash("expired-hash")?.id).toBe(expired.id);
    expect(store.pruneExpiredRefreshTokens(Date.now())).toBe(1);
    expect(store.getRefreshTokenByHash("expired-hash")).toBeNull();
    expect(store.getRefreshTokenById(expired.id)).toBeNull();
    expect(store.getRefreshTokenByHash("active-hash")?.id).toBe(active.id);
    expect(store.getRefreshTokenByHash("revoked-hash")?.id).toBe(revoked.id);
    expect(store.exportState().refreshTokens?.map((t) => t.id).sort()).toEqual(
      [active.id, revoked.id].sort(),
    );
    expect(store.revokeRefreshTokenFamily("fam-expired")).toBe(0);
    expect(store.revokeRefreshTokenFamily("fam-active")).toBe(1);
    expect(store.getRefreshTokenByHash("active-hash")?.revokedAt).toBeTruthy();

    const restored = new TenantStore();
    restored.importState(JSON.parse(JSON.stringify(store.exportState())));
    expect(restored.getRefreshTokenByHash("active-hash")?.id).toBe(active.id);
    expect(restored.revokeAllRefreshTokensForUser("u2")).toBe(0);

    const fresh = restored.createRefreshToken({
      userId: "u3",
      orgId: "o1",
      tokenHash: "fresh-hash",
      expiresAt: future,
    });
    const fresh2 = restored.createRefreshToken({
      userId: "u3",
      orgId: "o1",
      tokenHash: "fresh-hash-2",
      expiresAt: future,
    });
    expect(restored.getRefreshTokenByHash("fresh-hash")?.id).toBe(fresh.id);
    expect(restored.revokeAllRefreshTokensForUser("u3")).toBe(2);
    expect(restored.getRefreshTokenByHash("fresh-hash-2")?.id).toBe(fresh2.id);
  });

  it("verifies only newly appended audit entries and detects snapshot tampering on import", () => {
    const store = new TenantStore();
    const org = store.createOrganization("Audit Org");
    for (let i = 0; i < 50; i++) {
      store.appendAuditLog({
        orgId: org.id,
        actorUserId: null,
        actorEmail: "audit@example.test",
        action: `test.${i}`,
        resourceType: "test",
        resourceId: String(i),
      });
    }

    const first = store.getAuditLogs(org.id, 10);
    expect(first.chainVerified).toBe(true);
    expect(first.totalEntries).toBe(50);
    expect(first.entries).toHaveLength(10);
    expect(store.auditVerificationMetrics().entriesVerified).toBe(50);

    const before = store.auditVerificationMetrics().entriesVerified;
    store.getAuditLogs(org.id, 10);
    store.getAuditLogs(org.id, 5);
    expect(store.auditVerificationMetrics().entriesVerified).toBe(before);

    const appended = store.appendAuditLog({
      orgId: org.id,
      actorUserId: null,
      actorEmail: "audit@example.test",
      action: "test.extra",
      resourceType: "test",
      resourceId: "extra",
    });
    const afterAppend = store.getAuditLogs(org.id, 10);
    expect(afterAppend.chainVerified).toBe(true);
    expect(store.auditVerificationMetrics().entriesVerified).toBe(before + 1);
    appended.entryHash = "tampered";
    expect(store.getAuditLogs(org.id, 5).chainVerified).toBe(true);

    // Returned entries are copies; mutating them must not corrupt the chain.
    afterAppend.entries[0].entryHash = "00";
    expect(store.getAuditLogs(org.id, 5).chainVerified).toBe(true);

    // Exported snapshots are also copies.
    const exported = store.exportState();
    exported.auditLogsByOrg[org.id][0].entryHash = "f".repeat(64);
    expect(store.getAuditLogs(org.id, 1).chainVerified).toBe(true);

    // A truly tampered snapshot is still detected after import.
    const tampered = JSON.parse(JSON.stringify(store.exportState())) as TenantStoreSnapshot;
    tampered.auditLogsByOrg[org.id][0].entryHash = "0".repeat(64);
    const restored = new TenantStore();
    restored.importState(tampered);
    expect(restored.getAuditLogs(org.id).chainVerified).toBe(false);
  });
});
