import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from "vitest";
import {
  BillingWebhookCapacityError,
  BillingWebhookDuplicateError,
  MAX_PENDING_BILLING_WEBHOOKS,
  PENDING_BILLING_WEBHOOK_TTL_MS,
  TenantPersistenceConflictError,
  TenantRecoveryConflictError,
  TenantStore,
  mergeTenantSnapshots,
  type BillingTransitionRollback,
  type BillingWebhookInboxRecord,
  type TenantPersistenceClient,
  type TenantPersistencePool,
  type TenantPersistenceResult,
  type TenantStoreSnapshot,
} from "../src/services/tenant-store.js";

type SubscriptionPatch = NonNullable<
  Parameters<TenantStore["upsertSubscription"]>[1]
>;

const PG_TEST_URL = process.env.QTRUST_TEST_PG_URL ?? "";
const MIGRATION_DIR = fileURLToPath(new URL("../src/db/migrations/", import.meta.url));

class FakeBillingDb implements TenantPersistencePool {
  row: { state: TenantStoreSnapshot; version: number } | null = null;
  readonly events = new Map<string, BillingWebhookInboxRecord>();
  queries: Array<{ text: string; params?: unknown[] }> = [];
  releases = 0;
  failSnapshotUpdate = false;
  failAfterCommit = false;
  failConnect = false;
  missingInboxSchema = false;
  private backup: {
    row: { state: TenantStoreSnapshot; version: number } | null;
    events: Map<string, BillingWebhookInboxRecord>;
  } | null = null;

  private run(text: string, params: unknown[] = []): TenantPersistenceResult {
    this.queries.push({ text, params });
    const upper = text.toUpperCase();
    if (text.includes("to_regclass")) {
      if (text.includes("billing_webhook_events")) {
        return {
          rows: [{ reg: this.missingInboxSchema ? null : "public.billing_webhook_events" }],
          rowCount: 1,
        };
      }
      // The normalized per-table schema is absent in this fake; persistence
      // exercises only the versioned JSON snapshot + billing inbox.
      return { rows: [{ reg: null }], rowCount: 1 };
    }
    if (upper === "BEGIN") {
      this.backup = {
        row: this.row
          ? { state: structuredClone(this.row.state), version: this.row.version }
          : null,
        events: new Map(
          [...this.events.entries()].map(([key, value]) => [key, { ...value }]),
        ),
      };
      return { rows: [], rowCount: 0 };
    }
    if (upper === "COMMIT") {
      this.backup = null;
      if (this.failAfterCommit) {
        this.failAfterCommit = false;
        throw new Error("simulated connection loss during COMMIT");
      }
      return { rows: [], rowCount: 0 };
    }
    if (upper === "ROLLBACK") {
      if (this.backup) {
        this.row = this.backup.row;
        this.events.clear();
        for (const [key, value] of this.backup.events) this.events.set(key, value);
        this.backup = null;
      }
      return { rows: [], rowCount: 0 };
    }
    if (text.includes("pg_advisory_xact_lock")) return { rows: [], rowCount: 0 };
    if (upper.startsWith("CREATE TABLE") || upper.startsWith("ALTER TABLE")) {
      return { rows: [], rowCount: 0 };
    }
    if (text.includes("SELECT state, version")) {
      return this.row
        ? {
            rows: [{ state: structuredClone(this.row.state), version: String(this.row.version) }],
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
      if (this.failSnapshotUpdate) throw new Error("simulated snapshot write failure");
      if (!this.row) return { rows: [], rowCount: 0 };
      this.row = { state: JSON.parse(String(params[0])), version: this.row.version + 1 };
      return { rows: [{ version: String(this.row.version) }], rowCount: 1 };
    }
    if (text.includes("INSERT INTO tenant_state_snapshots")) {
      if (this.row) throw new Error("duplicate key value violates unique constraint");
      this.row = { state: JSON.parse(String(params[0])), version: 1 };
      return { rows: [{ version: "1" }], rowCount: 1 };
    }
    if (text.includes("INSERT INTO billing_webhook_events")) {
      if (this.missingInboxSchema) {
        throw new Error(
          'relation "billing_webhook_events" does not exist; apply migration 011_billing_webhook_inbox.sql',
        );
      }
      const eventKey = String(params[0]);
      if (this.events.has(eventKey)) return { rows: [], rowCount: 0 };
      this.events.set(eventKey, {
        eventKey,
        provider: params[1] === "stripe" ? "stripe" : "internal",
        eventType: String(params[2]),
        orgId: typeof params[3] === "string" ? params[3] : null,
        processedAt: String(params[4]),
      });
      return { rows: [{ event_key: eventKey }], rowCount: 1 };
    }
    if (text.includes("DELETE FROM billing_webhook_events")) {
      return { rows: [], rowCount: 0 };
    }
    if (
      text.includes("SELECT event_key, provider, event_type, org_id, processed_at") &&
      text.includes("FROM billing_webhook_events")
    ) {
      const event = this.events.get(String(params[0]));
      return event
        ? {
            rows: [
              {
                event_key: event.eventKey,
                provider: event.provider,
                event_type: event.eventType,
                org_id: event.orgId,
                processed_at: event.processedAt,
              },
            ],
            rowCount: 1,
          }
        : { rows: [], rowCount: 0 };
    }
    throw new Error(`Unexpected SQL: ${text}`);
  }

  async query(text: string, params?: unknown[]): Promise<TenantPersistenceResult> {
    return this.run(text, params);
  }

  async connect(): Promise<TenantPersistenceClient> {
    if (this.failConnect) throw new Error("simulated database connection failure");
    return {
      query: async (text, params) => this.run(text, params),
      release: () => {
        this.releases += 1;
      },
    };
  }
}

function inboxEvent(eventKey: string, orgId: string): BillingWebhookInboxRecord {
  return {
    eventKey,
    provider: "internal",
    eventType: "subscription.updated",
    orgId,
    processedAt: new Date().toISOString(),
  };
}

function applyBillingTransition(
  store: TenantStore,
  orgId: string,
  patch: SubscriptionPatch,
  action = "billing.subscription.updated",
): BillingTransitionRollback {
  const previous = store.getSubscription(orgId);
  const previousSubscription = previous ? structuredClone(previous) : null;
  const previousOrgPlan = store.getOrganization(orgId)?.planTier ?? null;
  const updated = store.upsertSubscription(orgId, patch);
  if (!updated) throw new Error(`Missing subscription for ${orgId}`);
  const audit = store.appendAuditLog({
    orgId,
    actorUserId: null,
    actorEmail: "billing-webhook@system",
    action,
    resourceType: "subscription",
    resourceId: updated.id,
    metadata: { planTier: updated.planTier, status: updated.status },
  });
  return {
    orgId,
    previousSubscription,
    previousOrgPlan,
    auditEntryId: audit.id,
  };
}

async function setup() {
  const db = new FakeBillingDb();
  const seed = new TenantStore();
  const org = seed.createOrganization("QT100 Seed");
  db.row = { state: seed.exportState(), version: 1 };
  const store = new TenantStore({ pool: db });
  expect(await store.hydrateFromPostgres()).toBe(true);
  return { db, store, orgId: org.id };
}

describe("QT-100 billing event inbox atomicity", () => {
  it("rolls back both the snapshot transition and inbox row when commit fails before success", async () => {
    const { db, store, orgId } = await setup();
    const before = JSON.stringify(db.row?.state);
    const auditBefore = store.getAuditLogs(orgId, 500).totalEntries;
    const keptProject = store.createProject({
      orgId,
      name: "Unrelated local work",
      createdBy: "test",
    });
    const transition = applyBillingTransition(store, orgId, {
      planTier: "pro",
      status: "active",
    });
    store.queueBillingWebhookEvent(inboxEvent("id:evt_before_commit", orgId), transition);
    db.failSnapshotUpdate = true;

    await expect(store.flush()).rejects.toThrow("simulated snapshot write failure");

    expect(db.events.has("id:evt_before_commit")).toBe(false);
    expect(db.row?.version).toBe(1);
    expect(JSON.stringify(db.row?.state)).toBe(before);
    expect(store.getPendingBillingWebhookEvent("id:evt_before_commit")).toBeNull();
    expect(store.pendingBillingWebhookCount()).toBe(0);
    expect(store.getSubscription(orgId)?.planTier).toBe("free");
    expect(store.getAuditLogs(orgId, 500).totalEntries).toBe(auditBefore);
    expect(store.listProjects(orgId).some((p) => p.id === keptProject.id)).toBe(true);
    expect(db.queries.some((q) => q.text === "ROLLBACK")).toBe(true);

    // Provider redelivery re-applies the transition after the failed commit.
    db.failSnapshotUpdate = false;
    const retryTransition = applyBillingTransition(store, orgId, {
      planTier: "pro",
      status: "active",
    });
    store.queueBillingWebhookEvent(inboxEvent("id:evt_before_commit", orgId), retryTransition);
    db.queries = [];
    await store.flush();
    expect(db.events.has("id:evt_before_commit")).toBe(true);
    expect(db.row?.version).toBe(2);
    expect(
      (db.row?.state as TenantStoreSnapshot).subscriptionsByOrg[orgId]?.planTier,
    ).toBe("pro");
    expect(store.getPendingBillingWebhookEvent("id:evt_before_commit")).toBeNull();
    expect(store.listProjects(orgId).some((p) => p.id === keptProject.id)).toBe(true);

    const texts = db.queries.map((q) => q.text);
    const begin = texts.indexOf("BEGIN");
    const eventInsert = texts.findIndex((t) =>
      t.includes("INSERT INTO billing_webhook_events"),
    );
    const snapshotUpdate = texts.findIndex((t) =>
      t.includes("UPDATE tenant_state_snapshots SET state"),
    );
    const commit = texts.indexOf("COMMIT");
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(eventInsert).toBeGreaterThan(begin);
    expect(snapshotUpdate).toBeGreaterThan(eventInsert);
    expect(commit).toBeGreaterThan(snapshotUpdate);
  });

  it("rolls back an uncommitted transition and pending entry when connecting to PostgreSQL fails", async () => {
    const { db, store, orgId } = await setup();
    const keptProject = store.createProject({
      orgId,
      name: "Kept on connect failure",
      createdBy: "test",
    });
    const transition = applyBillingTransition(store, orgId, {
      planTier: "pro",
      status: "active",
    });
    store.queueBillingWebhookEvent(inboxEvent("id:evt_connect_failure", orgId), transition);
    db.failConnect = true;

    await expect(store.flush()).rejects.toThrow(
      "simulated database connection failure",
    );

    expect(store.getSubscription(orgId)?.planTier).toBe("free");
    expect(store.getPendingBillingWebhookEvent("id:evt_connect_failure")).toBeNull();
    expect(store.pendingBillingWebhookCount()).toBe(0);
    expect(store.listProjects(orgId).some((p) => p.id === keptProject.id)).toBe(true);
    expect(db.events.has("id:evt_connect_failure")).toBe(false);
    expect(db.row?.version).toBe(1);
  });

  it("rolls back multiple distinct pending events together and commits them atomically on retry", async () => {
    const { db, store, orgId } = await setup();
    const orgA = store.createOrganization("QT100 Multi A");
    const orgB = store.createOrganization("QT100 Multi B");
    const keptProject = store.createProject({
      orgId: orgA.id,
      name: "Kept for multi-event retry",
      createdBy: "test",
    });
    await store.flush();
    const versionBefore = db.row?.version;

    const transitionA = applyBillingTransition(store, orgA.id, {
      planTier: "pro",
      status: "active",
    });
    const transitionB = applyBillingTransition(store, orgB.id, {
      planTier: "enterprise",
      status: "active",
    });
    store.queueBillingWebhookEvent(inboxEvent("id:evt_multi_a", orgA.id), transitionA);
    store.queueBillingWebhookEvent(inboxEvent("id:evt_multi_b", orgB.id), transitionB);
    db.failSnapshotUpdate = true;

    await expect(store.flush()).rejects.toThrow("simulated snapshot write failure");

    expect(store.getSubscription(orgA.id)?.planTier).toBe("free");
    expect(store.getSubscription(orgB.id)?.planTier).toBe("free");
    expect(store.getAuditLogs(orgA.id, 500).totalEntries).toBe(0);
    expect(store.getAuditLogs(orgB.id, 500).totalEntries).toBe(0);
    expect(store.pendingBillingWebhookCount()).toBe(0);
    expect(db.events.size).toBe(0);
    expect(db.row?.version).toBe(versionBefore);
    expect(store.listProjects(orgA.id).some((p) => p.id === keptProject.id)).toBe(true);
    // Re-queueing both events after rollback must still fit the pending map.
    const retryA = applyBillingTransition(store, orgA.id, {
      planTier: "pro",
      status: "active",
    });
    const retryB = applyBillingTransition(store, orgB.id, {
      planTier: "enterprise",
      status: "active",
    });
    store.queueBillingWebhookEvent(inboxEvent("id:evt_multi_a", orgA.id), retryA);
    store.queueBillingWebhookEvent(inboxEvent("id:evt_multi_b", orgB.id), retryB);
    expect(store.pendingBillingWebhookCount()).toBe(2);
    db.failSnapshotUpdate = false;

    await store.flush();
    const state = db.row?.state as TenantStoreSnapshot;
    expect(state.subscriptionsByOrg[orgA.id]?.planTier).toBe("pro");
    expect(state.subscriptionsByOrg[orgB.id]?.planTier).toBe("enterprise");
    expect(state.projects.some((p) => p.id === keptProject.id)).toBe(true);
    expect(db.events.has("id:evt_multi_a")).toBe(true);
    expect(db.events.has("id:evt_multi_b")).toBe(true);
    expect(store.pendingBillingWebhookCount()).toBe(0);
    expect(db.row?.version).toBe((versionBefore ?? 0) + 1);
  });

  it("treats a duplicate inbox row as already committed and rolls back the new transition", async () => {
    const { db, store, orgId } = await setup();
    const event = inboxEvent("id:evt_already_committed", orgId);
    db.events.set(event.eventKey, event);
    const before = JSON.stringify(db.row?.state);
    const version = db.row?.version;
    const auditBefore = store.getAuditLogs(orgId, 500).totalEntries;
    const transition = applyBillingTransition(store, orgId, {
      planTier: "enterprise",
      status: "active",
    });
    store.queueBillingWebhookEvent(event, transition);

    await expect(store.flush()).rejects.toBeInstanceOf(BillingWebhookDuplicateError);

    expect(db.row?.version).toBe(version);
    expect(JSON.stringify(db.row?.state)).toBe(before);
    expect(db.events.get(event.eventKey)).toEqual(event);
    expect(store.getPendingBillingWebhookEvent(event.eventKey)).toBeNull();
    expect(store.getSubscription(orgId)?.planTier).toBe("free");
    expect(store.getAuditLogs(orgId, 500).totalEntries).toBe(auditBefore);
  });

  it("recognises a committed event when the COMMIT acknowledgement is lost and recovers remote state", async () => {
    const { db, store, orgId } = await setup();
    const event = inboxEvent("id:evt_commit_ack_lost", orgId);
    const transition = applyBillingTransition(store, orgId, {
      planTier: "pro",
      status: "active",
    });
    store.queueBillingWebhookEvent(event, transition);
    db.failAfterCommit = true;

    await expect(store.flush()).rejects.toThrow("simulated connection loss during COMMIT");

    // The in-memory transition was rolled back because the commit result was
    // ambiguous; the database row proves the event committed and recovery
    // reconciles the local snapshot from the durable state.
    expect(db.events.has(event.eventKey)).toBe(true);
    expect(store.getPendingBillingWebhookEvent(event.eventKey)).toBeNull();
    expect(store.getSubscription(orgId)?.planTier).toBe("free");
    const durable = await store.findProcessedBillingWebhookEvent(event.eventKey);
    expect(durable?.eventKey).toBe(event.eventKey);
    expect(await store.findProcessedBillingWebhookEvent("id:evt_not_committed")).toBeNull();
    await store.recoverFromPersistenceConflict();
    expect(store.getSubscription(orgId)?.planTier).toBe("pro");
    expect(store.isBillingWebhookProcessedInCache(event.eventKey)).toBe(true);
    expect(store.pendingBillingWebhookCount()).toBe(0);
  });

  it("bounds pending work by entry count and TTL and rolls back expired transitions", async () => {
    const { store, orgId } = await setup();
    const auditBefore = store.getAuditLogs(orgId, 500).totalEntries;
    const keptProject = store.createProject({
      orgId,
      name: "Unrelated work kept after TTL expiry",
      createdBy: "test",
    });
    const transition = applyBillingTransition(store, orgId, {
      planTier: "pro",
      status: "active",
    });
    store.queueBillingWebhookEvent(inboxEvent("id:evt_ttl_target", orgId), transition);
    for (let i = 1; i < MAX_PENDING_BILLING_WEBHOOKS; i += 1) {
      store.queueBillingWebhookEvent({
        eventKey: `capacity-${i}`,
        provider: "internal",
        eventType: "subscription.updated",
        orgId: null,
        processedAt: new Date().toISOString(),
      });
    }
    expect(store.pendingBillingWebhookCount()).toBe(MAX_PENDING_BILLING_WEBHOOKS);
    expect(() =>
      store.queueBillingWebhookEvent({
        eventKey: "capacity-overflow",
        provider: "internal",
        eventType: "subscription.updated",
        orgId: null,
        processedAt: new Date().toISOString(),
      }),
    ).toThrow(BillingWebhookCapacityError);
    expect(store.hasPendingBillingWebhookCapacity("capacity-overflow")).toBe(false);
    expect(() =>
      store.queueBillingWebhookEvent({
        eventKey: "capacity-overflow",
        provider: "internal",
        eventType: "subscription.updated",
        orgId: null,
        processedAt: new Date().toISOString(),
      }),
    ).toThrow(/Too many uncommitted billing webhook events/);

    store.pruneExpiredPendingBillingWebhookEvents(
      Date.now() + PENDING_BILLING_WEBHOOK_TTL_MS + 1,
    );

    expect(store.pendingBillingWebhookCount()).toBe(0);
    expect(store.getPendingBillingWebhookEvent("id:evt_ttl_target")).toBeNull();
    expect(store.getSubscription(orgId)?.planTier).toBe("free");
    expect(store.getAuditLogs(orgId, 500).totalEntries).toBe(auditBefore);
    expect(store.listProjects(orgId).some((p) => p.id === keptProject.id)).toBe(true);
    expect(store.hasPendingBillingWebhookCapacity("capacity-overflow")).toBe(true);
    expect(() =>
      store.queueBillingWebhookEvent(inboxEvent("id:evt_after_ttl", orgId)),
    ).not.toThrow();
  });

  it("preserves pending billing work and the processed cache while merging unrelated concurrent writes", async () => {
    const db = new FakeBillingDb();
    const seed = new TenantStore();
    const orgA = seed.createOrganization("QT100 Recovery A");
    const orgB = seed.createOrganization("QT100 Recovery B");
    db.row = { state: seed.exportState(), version: 1 };
    const replicaA = new TenantStore({ pool: db });
    const replicaB = new TenantStore({ pool: db });
    expect(await replicaA.hydrateFromPostgres()).toBe(true);
    expect(await replicaB.hydrateFromPostgres()).toBe(true);

    const pendingTransition = applyBillingTransition(replicaB, orgB.id, {
      planTier: "pro",
      status: "active",
    });
    replicaB.queueBillingWebhookEvent(
      inboxEvent("id:evt_pending_b", orgB.id),
      pendingTransition,
    );
    const keptProject = replicaB.createProject({
      orgId: orgB.id,
      name: "Concurrent project write",
      createdBy: "test",
    });

    const transitionA = applyBillingTransition(replicaA, orgA.id, {
      planTier: "enterprise",
      status: "active",
    });
    replicaA.queueBillingWebhookEvent(
      inboxEvent("id:evt_committed_a", orgA.id),
      transitionA,
    );
    await replicaA.flush();

    await replicaB.recoverFromPersistenceConflict();
    expect(replicaB.getSubscription(orgA.id)?.planTier).toBe("enterprise");
    expect(replicaB.getSubscription(orgB.id)?.planTier).toBe("pro");
    expect(
      replicaB.getPendingBillingWebhookEvent("id:evt_pending_b")?.eventKey,
    ).toBe("id:evt_pending_b");
    expect(replicaB.pendingBillingWebhookCount()).toBe(1);
    expect(
      replicaB.listProjects(orgB.id).some((p) => p.id === keptProject.id),
    ).toBe(true);

    await replicaB.flush();
    const persisted = db.row!.state;
    expect(persisted.subscriptionsByOrg[orgA.id]?.planTier).toBe("enterprise");
    expect(persisted.subscriptionsByOrg[orgB.id]?.planTier).toBe("pro");
    expect(persisted.projects.some((p) => p.id === keptProject.id)).toBe(true);
    expect(db.events.has("id:evt_committed_a")).toBe(true);
    expect(db.events.has("id:evt_pending_b")).toBe(true);
    expect(replicaB.isBillingWebhookProcessedInCache("id:evt_pending_b")).toBe(true);

    // A later remote change must not clear the processed cache during recovery.
    const replicaC = new TenantStore({ pool: db });
    expect(await replicaC.hydrateFromPostgres()).toBe(true);
    const transitionC = applyBillingTransition(replicaC, orgA.id, {
      planTier: "pro",
      status: "active",
    });
    replicaC.queueBillingWebhookEvent(inboxEvent("id:evt_committed_c", orgA.id), transitionC);
    await replicaC.flush();

    await replicaB.recoverFromPersistenceConflict();
    expect(replicaB.getSubscription(orgA.id)?.planTier).toBe("pro");
    expect(replicaB.isBillingWebhookProcessedInCache("id:evt_pending_b")).toBe(true);
    expect(
      replicaB.listProjects(orgB.id).some((p) => p.id === keptProject.id),
    ).toBe(true);
  });

  it("fails closed when local and remote changed the same entity", () => {
    const baseStore = new TenantStore();
    baseStore.createOrganization("QT100 Merge Conflict");
    const base = baseStore.exportState();
    const local = structuredClone(base);
    local.orgs[0]!.name = "local edit";
    const remote = structuredClone(base);
    remote.orgs[0]!.name = "remote edit";
    expect(() => mergeTenantSnapshots(base, local, remote)).toThrow(
      TenantRecoveryConflictError,
    );
  });

  it("fails closed when the durable billing inbox schema is missing", async () => {
    const { db, store, orgId } = await setup();
    db.missingInboxSchema = true;
    await expect(store.assertBillingWebhookInboxSchema()).rejects.toThrow(
      /011_billing_webhook_inbox/,
    );
    const transition = applyBillingTransition(store, orgId, {
      planTier: "pro",
      status: "active",
    });
    store.queueBillingWebhookEvent(inboxEvent("id:evt_missing_schema", orgId), transition);
    db.failSnapshotUpdate = false;
    await expect(store.flush()).rejects.toThrow(/011_billing_webhook_inbox/);
    expect(store.getPendingBillingWebhookEvent("id:evt_missing_schema")).toBeNull();
    expect(store.getSubscription(orgId)?.planTier).toBe("free");
    expect(db.events.has("id:evt_missing_schema")).toBe(false);
  });
});

describe.skipIf(!PG_TEST_URL)("QT-100 billing event inbox atomicity (PostgreSQL)", () => {
  let adminPool: Pool;
  let adminDbPool: Pool;
  let pool: Pool;
  let databaseName = "";
  // QT-98: normalized persistence refuses superuser/BYPASSRLS roles, so the
  // TenantStore pool connects as a restricted application role while DDL and
  // trigger setup stay on the superuser connection.
  const appRole = `qt100_app_${process.pid}_${Date.now()}`;
  const appPassword = ["qt100", "app", "password"].join("-");

  beforeAll(async () => {
    const pg = await import("pg");
    const adminUrl = new URL(PG_TEST_URL);
    adminUrl.pathname = "/postgres";
    adminPool = new pg.default.Pool({ connectionString: adminUrl.toString() });
    adminPool.on("error", () => undefined);
    await adminPool.query(
      `CREATE ROLE ${appRole} LOGIN PASSWORD '${appPassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`,
    );
  });

  function appUrlFor(dbName: string): string {
    const url = new URL(PG_TEST_URL);
    url.pathname = `/${dbName}`;
    url.username = appRole;
    url.password = appPassword;
    return url.toString();
  }

  async function grantAppRole(owner: Pool): Promise<void> {
    await owner.query(`GRANT USAGE ON SCHEMA public TO ${appRole}`);
    await owner.query(
      `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${appRole}`,
    );
    await owner.query(
      `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${appRole}`,
    );
  }

  beforeEach(async () => {
    const pg = await import("pg");
    databaseName = `qt100_${process.pid}_${Date.now()}_${randomUUID().replace(/-/g, "").slice(0, 8)}`;
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    const adminDbUrl = new URL(PG_TEST_URL);
    adminDbUrl.pathname = `/${databaseName}`;
    adminDbPool = new pg.default.Pool({ connectionString: adminDbUrl.toString() });
    adminDbPool.on("error", () => undefined);
    const migrations = readdirSync(MIGRATION_DIR)
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort();
    for (const migration of migrations) {
      await adminDbPool.query(readFileSync(path.join(MIGRATION_DIR, migration), "utf8"));
    }
    await grantAppRole(adminDbPool);
    pool = new pg.default.Pool({ connectionString: appUrlFor(databaseName) });
    pool.on("error", () => undefined);
  });

  afterEach(async () => {
    await pool?.end();
    await adminDbPool?.end();
    if (databaseName) {
      await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}"`);
      databaseName = "";
    }
  });

  afterAll(async () => {
    await adminPool?.end();
  });

  async function createAbortTrigger(
    functionName: string,
    planTierValue: string,
  ): Promise<void> {
    await adminDbPool.query(
      `CREATE OR REPLACE FUNCTION ${functionName}() RETURNS trigger AS $$ ` +
        "BEGIN " +
        "IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.state->'orgs') o " +
        `WHERE o->>'planTier' = '${planTierValue}') THEN ` +
        `RAISE EXCEPTION '${functionName} simulated failure'; ` +
        "END IF; " +
        "RETURN NEW; " +
        "END; $$ LANGUAGE plpgsql",
    );
    await adminDbPool.query(
      `DROP TRIGGER IF EXISTS ${functionName} ON tenant_state_snapshots`,
    );
    await adminDbPool.query(
      `CREATE TRIGGER ${functionName} BEFORE UPDATE ON tenant_state_snapshots ` +
        `FOR EACH ROW EXECUTE FUNCTION ${functionName}()`,
    );
  }

  async function dropAbortTrigger(functionName: string): Promise<void> {
    await adminDbPool.query(`DROP TRIGGER IF EXISTS ${functionName} ON tenant_state_snapshots`);
    await adminDbPool.query(`DROP FUNCTION IF EXISTS ${functionName}()`);
  }

  it("rolls back the inbox and subscription state on a failed commit, then retries once", async () => {
    const store = new TenantStore({
      pool: pool as unknown as TenantPersistencePool,
    });
    expect(await store.hydrateFromPostgres()).toBe(false);
    const org = store.createOrganization("QT100 Postgres Org");
    await store.flush();

    const readPlan = async () => {
      const snapshot = await adminDbPool.query(
        "SELECT state->'subscriptionsByOrg'->$1->>'planTier' AS plan " +
          "FROM tenant_state_snapshots WHERE scope = 'singleton'",
        [org.id],
      );
      const normalized = await adminDbPool.query(
        "SELECT plan_id FROM subscriptions WHERE org_id = $1",
        [org.id],
      );
      return {
        snapshot: snapshot.rows[0]?.plan as string | undefined,
        normalized: normalized.rows[0]?.plan_id as string | undefined,
      };
    };
    expect(await readPlan()).toEqual({ snapshot: "free", normalized: "free" });

    const beforeCommitKey = "id:pg_evt_before_commit";
    await createAbortTrigger("qt100_abort_enterprise", "enterprise");
    try {
      const transition = applyBillingTransition(store, org.id, {
        planTier: "enterprise",
        status: "active",
      });
      store.queueBillingWebhookEvent(inboxEvent(beforeCommitKey, org.id), transition);
      await expect(store.flush()).rejects.toThrow("qt100_abort_enterprise simulated failure");

      const rolledBackEvents = await adminDbPool.query(
        "SELECT 1 FROM billing_webhook_events WHERE event_key = $1",
        [beforeCommitKey],
      );
      expect(rolledBackEvents.rowCount).toBe(0);
      expect(await readPlan()).toEqual({ snapshot: "free", normalized: "free" });
      expect(store.getPendingBillingWebhookEvent(beforeCommitKey)).toBeNull();
      expect(store.getSubscription(org.id)?.planTier).toBe("free");
    } finally {
      await dropAbortTrigger("qt100_abort_enterprise");
    }

    const retryTransition = applyBillingTransition(store, org.id, {
      planTier: "enterprise",
      status: "active",
    });
    store.queueBillingWebhookEvent(inboxEvent(beforeCommitKey, org.id), retryTransition);
    await store.flush();

    const committedEvents = await adminDbPool.query(
      "SELECT event_key FROM billing_webhook_events WHERE event_key = $1",
      [beforeCommitKey],
    );
    expect(committedEvents.rowCount).toBe(1);
    expect(await readPlan()).toEqual({ snapshot: "enterprise", normalized: "enterprise" });
    expect(store.getPendingBillingWebhookEvent(beforeCommitKey)).toBeNull();
    expect((await store.findProcessedBillingWebhookEvent(beforeCommitKey))?.eventKey).toBe(
      beforeCommitKey,
    );

    const duplicateKey = "id:pg_evt_duplicate";
    await adminDbPool.query(
      "INSERT INTO billing_webhook_events (event_key, provider, event_type, org_id) " +
        "VALUES ($1, 'internal', 'subscription.updated', $2)",
      [duplicateKey, org.id],
    );
    const duplicateTransition = applyBillingTransition(store, org.id, {
      planTier: "pro",
      status: "active",
    });
    store.queueBillingWebhookEvent(
      inboxEvent(duplicateKey, org.id),
      duplicateTransition,
    );
    await expect(store.flush()).rejects.toBeInstanceOf(BillingWebhookDuplicateError);
    expect(await readPlan()).toEqual({ snapshot: "enterprise", normalized: "enterprise" });
    expect(store.getPendingBillingWebhookEvent(duplicateKey)).toBeNull();
    expect(
      (await store.findProcessedBillingWebhookEvent(duplicateKey))?.eventKey,
    ).toBe(duplicateKey);
  });

  it("commits multiple distinct events atomically and rolls all of them back on a failed commit", async () => {
    const setup = new TenantStore({
      pool: pool as unknown as TenantPersistencePool,
    });
    await setup.hydrateFromPostgres();
    const orgA = setup.createOrganization("QT100 Multi Event A");
    const orgB = setup.createOrganization("QT100 Multi Event B");
    await setup.flush();

    const store = new TenantStore({
      pool: pool as unknown as TenantPersistencePool,
    });
    await store.hydrateFromPostgres();
    const kept = store.createProject({
      orgId: orgA.id,
      name: "Kept during multi-event failure",
      createdBy: "test",
    });
    const eventA = "id:pg_multi_event_a";
    const eventB = "id:pg_multi_event_b";

    await createAbortTrigger("qt100_abort_enterprise_multi", "enterprise");
    try {
      const transitionA = applyBillingTransition(store, orgA.id, {
        planTier: "pro",
        status: "active",
      });
      const transitionB = applyBillingTransition(store, orgB.id, {
        planTier: "enterprise",
        status: "active",
      });
      store.queueBillingWebhookEvent(inboxEvent(eventA, orgA.id), transitionA);
      store.queueBillingWebhookEvent(inboxEvent(eventB, orgB.id), transitionB);
      await expect(store.flush()).rejects.toThrow(
        "qt100_abort_enterprise_multi simulated failure",
      );

      expect(store.getSubscription(orgA.id)?.planTier).toBe("free");
      expect(store.getSubscription(orgB.id)?.planTier).toBe("free");
      expect(store.pendingBillingWebhookCount()).toBe(0);
      expect(store.listProjects(orgA.id).some((p) => p.id === kept.id)).toBe(true);
      const rows = await adminDbPool.query(
        "SELECT event_key FROM billing_webhook_events WHERE event_key = ANY($1::text[])",
        [[eventA, eventB]],
      );
      expect(rows.rowCount).toBe(0);
      const plans = await adminDbPool.query(
        "SELECT state->'subscriptionsByOrg'->$1->>'planTier' AS a, " +
          "state->'subscriptionsByOrg'->$2->>'planTier' AS b " +
          "FROM tenant_state_snapshots WHERE scope = 'singleton'",
        [orgA.id, orgB.id],
      );
      expect(plans.rows[0]).toMatchObject({ a: "free", b: "free" });
    } finally {
      await dropAbortTrigger("qt100_abort_enterprise_multi");
    }

    const retryA = applyBillingTransition(store, orgA.id, {
      planTier: "pro",
      status: "active",
    });
    const retryB = applyBillingTransition(store, orgB.id, {
      planTier: "enterprise",
      status: "active",
    });
    store.queueBillingWebhookEvent(inboxEvent(eventA, orgA.id), retryA);
    store.queueBillingWebhookEvent(inboxEvent(eventB, orgB.id), retryB);
    await store.flush();

    const persisted = await adminDbPool.query(
      "SELECT state FROM tenant_state_snapshots WHERE scope = 'singleton'",
    );
    const finalState = persisted.rows[0].state as TenantStoreSnapshot;
    expect(finalState.subscriptionsByOrg[orgA.id]?.planTier).toBe("pro");
    expect(finalState.subscriptionsByOrg[orgB.id]?.planTier).toBe("enterprise");
    expect(finalState.projects.some((p) => p.id === kept.id)).toBe(true);
    const inbox = await adminDbPool.query(
      "SELECT event_key FROM billing_webhook_events WHERE event_key = ANY($1::text[]) ORDER BY event_key",
      [[eventA, eventB]],
    );
    expect(inbox.rows.map((row) => row.event_key)).toEqual([eventA, eventB]);
    const normalized = await adminDbPool.query(
      "SELECT org_id, plan_id FROM subscriptions WHERE org_id = ANY($1::text[])",
      [[orgA.id, orgB.id]],
    );
    expect(normalized.rows.map((row) => row.plan_id).sort()).toEqual([
      "enterprise",
      "pro",
    ]);
  });

  it("merges distinct concurrent replica events and preserves unrelated local writes", async () => {
    const setup = new TenantStore({
      pool: pool as unknown as TenantPersistencePool,
    });
    await setup.hydrateFromPostgres();
    const orgA = setup.createOrganization("QT100 Replica A");
    const orgB = setup.createOrganization("QT100 Replica B");
    await setup.flush();

    const replicaA = new TenantStore({ pool: pool as unknown as TenantPersistencePool });
    const replicaB = new TenantStore({ pool: pool as unknown as TenantPersistencePool });
    await replicaA.hydrateFromPostgres();
    await replicaB.hydrateFromPostgres();

    const transitionA = applyBillingTransition(replicaA, orgA.id, {
      planTier: "pro",
      status: "active",
    });
    replicaA.queueBillingWebhookEvent(inboxEvent("id:pg_multi_a", orgA.id), transitionA);
    await replicaA.flush();
    const snapshotPlanA = await adminDbPool.query(
      "SELECT state->'subscriptionsByOrg'->$1->>'planTier' AS plan " +
        "FROM tenant_state_snapshots WHERE scope = 'singleton'",
      [orgA.id],
    );
    expect(snapshotPlanA.rows[0]?.plan).toBe("pro");
    const normalizedPlanA = await adminDbPool.query(
      "SELECT plan_id FROM subscriptions WHERE org_id = $1",
      [orgA.id],
    );
    expect(normalizedPlanA.rows[0]?.plan_id).toBe("pro");

    const transitionB = applyBillingTransition(replicaB, orgB.id, {
      planTier: "pro",
      status: "active",
    });
    replicaB.queueBillingWebhookEvent(inboxEvent("id:pg_multi_b", orgB.id), transitionB);
    replicaB.createProject({
      orgId: orgB.id,
      name: "Kept local project",
      createdBy: "test",
    });
    await expect(replicaB.flush()).rejects.toBeInstanceOf(TenantPersistenceConflictError);
    // The failed flush rolled back only its billing transition and pending
    // inbox entry; unrelated local work is still in memory.
    expect(replicaB.getSubscription(orgB.id)?.planTier).toBe("free");
    expect(replicaB.getPendingBillingWebhookEvent("id:pg_multi_b")).toBeNull();
    expect(replicaB.listProjects(orgB.id).some((p) => p.name === "Kept local project")).toBe(true);

    await replicaB.recoverFromPersistenceConflict();
    expect(replicaB.getSubscription(orgA.id)?.planTier).toBe("pro");
    expect(replicaB.getSubscription(orgB.id)?.planTier).toBe("free");
    expect(replicaB.listProjects(orgB.id).some((p) => p.name === "Kept local project")).toBe(true);

    const retryB = applyBillingTransition(replicaB, orgB.id, {
      planTier: "pro",
      status: "active",
    });
    replicaB.queueBillingWebhookEvent(inboxEvent("id:pg_multi_b", orgB.id), retryB);
    await replicaB.flush();

    const persisted = await adminDbPool.query(
      "SELECT state FROM tenant_state_snapshots WHERE scope = 'singleton'",
    );
    const finalState = persisted.rows[0].state as TenantStoreSnapshot;
    expect(finalState.subscriptionsByOrg[orgA.id]?.planTier).toBe("pro");
    expect(finalState.subscriptionsByOrg[orgB.id]?.planTier).toBe("pro");
    expect(
      finalState.projects.some(
        (p) => p.orgId === orgB.id && p.name === "Kept local project",
      ),
    ).toBe(true);
    const inbox = await adminDbPool.query(
      "SELECT event_key FROM billing_webhook_events WHERE event_key = ANY($1::text[]) ORDER BY event_key",
      [["id:pg_multi_a", "id:pg_multi_b"]],
    );
    expect(inbox.rows.map((row) => row.event_key)).toEqual([
      "id:pg_multi_a",
      "id:pg_multi_b",
    ]);
    const normalized = await adminDbPool.query(
      "SELECT org_id, plan_id FROM subscriptions WHERE org_id = ANY($1::text[])",
      [[orgA.id, orgB.id]],
    );
    expect(normalized.rows.map((row) => row.plan_id).sort()).toEqual(["pro", "pro"]);
    expect(
      finalState.auditLogsByOrg[orgB.id]?.filter(
        (entry) => entry.action === "billing.subscription.updated",
      ),
    ).toHaveLength(1);
  });

  it("recovers from a hard database failure and a concurrent replica write without losing pending work", async () => {
    const setup = new TenantStore({
      pool: pool as unknown as TenantPersistencePool,
    });
    await setup.hydrateFromPostgres();
    const orgA = setup.createOrganization("QT100 Hard Failure A");
    const orgB = setup.createOrganization("QT100 Hard Failure B");
    await setup.flush();

    const replicaA = new TenantStore({ pool: pool as unknown as TenantPersistencePool });
    const replicaB = new TenantStore({ pool: pool as unknown as TenantPersistencePool });
    await replicaA.hydrateFromPostgres();
    await replicaB.hydrateFromPostgres();

    const eventA = "id:pg_hard_a";
    const eventB = "id:pg_hard_b";

    await createAbortTrigger("qt100_abort_pro_hard", "pro");
    try {
      const transitionB1 = applyBillingTransition(replicaB, orgB.id, {
        planTier: "pro",
        status: "active",
      });
      replicaB.queueBillingWebhookEvent(inboxEvent(eventB, orgB.id), transitionB1);
      await expect(replicaB.flush()).rejects.toThrow(
        "qt100_abort_pro_hard simulated failure",
      );
      expect(replicaB.getSubscription(orgB.id)?.planTier).toBe("free");
      expect(replicaB.getPendingBillingWebhookEvent(eventB)).toBeNull();
      const failedEvent = await adminDbPool.query(
        "SELECT 1 FROM billing_webhook_events WHERE event_key = $1",
        [eventB],
      );
      expect(failedEvent.rowCount).toBe(0);
    } finally {
      await dropAbortTrigger("qt100_abort_pro_hard");
    }

    const transitionB2 = applyBillingTransition(replicaB, orgB.id, {
      planTier: "pro",
      status: "active",
    });
    replicaB.queueBillingWebhookEvent(inboxEvent(eventB, orgB.id), transitionB2);
    await replicaB.flush();

    const keptProject = replicaA.createProject({
      orgId: orgA.id,
      name: "Kept across replica conflict",
      createdBy: "test",
    });
    const transitionA1 = applyBillingTransition(replicaA, orgA.id, {
      planTier: "enterprise",
      status: "active",
    });
    replicaA.queueBillingWebhookEvent(inboxEvent(eventA, orgA.id), transitionA1);
    await expect(replicaA.flush()).rejects.toBeInstanceOf(TenantPersistenceConflictError);
    expect(replicaA.getSubscription(orgA.id)?.planTier).toBe("free");
    expect(replicaA.getPendingBillingWebhookEvent(eventA)).toBeNull();
    expect(replicaA.listProjects(orgA.id).some((p) => p.id === keptProject.id)).toBe(true);

    await replicaA.recoverFromPersistenceConflict();
    expect(replicaA.getSubscription(orgB.id)?.planTier).toBe("pro");
    expect(replicaA.getSubscription(orgA.id)?.planTier).toBe("free");
    expect(replicaA.listProjects(orgA.id).some((p) => p.id === keptProject.id)).toBe(true);

    const transitionA2 = applyBillingTransition(replicaA, orgA.id, {
      planTier: "enterprise",
      status: "active",
    });
    replicaA.queueBillingWebhookEvent(inboxEvent(eventA, orgA.id), transitionA2);
    await replicaA.flush();

    const persisted = await adminDbPool.query(
      "SELECT state FROM tenant_state_snapshots WHERE scope = 'singleton'",
    );
    const finalState = persisted.rows[0].state as TenantStoreSnapshot;
    expect(finalState.subscriptionsByOrg[orgA.id]?.planTier).toBe("enterprise");
    expect(finalState.subscriptionsByOrg[orgB.id]?.planTier).toBe("pro");
    expect(finalState.projects.some((p) => p.id === keptProject.id)).toBe(true);
    const inbox = await adminDbPool.query(
      "SELECT event_key FROM billing_webhook_events WHERE event_key = ANY($1::text[]) ORDER BY event_key",
      [[eventA, eventB]],
    );
    expect(inbox.rows.map((row) => row.event_key)).toEqual([eventA, eventB]);
    const normalized = await adminDbPool.query(
      "SELECT org_id, plan_id FROM subscriptions WHERE org_id = ANY($1::text[])",
      [[orgA.id, orgB.id]],
    );
    expect(normalized.rows.map((row) => row.plan_id).sort()).toEqual([
      "enterprise",
      "pro",
    ]);
  });

  it("fails closed on real PostgreSQL when the billing inbox schema is missing", async () => {
    const missingDatabase = `qt100_missing_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    await adminPool.query(`CREATE DATABASE "${missingDatabase}"`);
    const childUrl = new URL(PG_TEST_URL);
    childUrl.pathname = `/${missingDatabase}`;
    const { Pool: ChildPool } = await import("pg");
    const childPool = new ChildPool({ connectionString: childUrl.toString() });
    let childAppPool: InstanceType<typeof ChildPool> | undefined;
    try {
      const migrations = readdirSync(MIGRATION_DIR)
        .filter((name) => /^\d+.*\.sql$/.test(name) && !name.startsWith("011_"))
        .sort();
      for (const migration of migrations) {
        await childPool.query(readFileSync(path.join(MIGRATION_DIR, migration), "utf8"));
      }
      await grantAppRole(childPool);
      childAppPool = new ChildPool({ connectionString: appUrlFor(missingDatabase) });
      childAppPool.on("error", () => undefined);
      const store = new TenantStore({
        pool: childAppPool as unknown as TenantPersistencePool,
      });
      await store.hydrateFromPostgres();
      const org = store.createOrganization("QT100 Missing Schema");
      await store.flush();

      await expect(store.assertBillingWebhookInboxSchema()).rejects.toThrow(
        /011_billing_webhook_inbox/,
      );
      const event = inboxEvent("id:pg_missing_schema", org.id);
      const transition = applyBillingTransition(store, org.id, {
        planTier: "pro",
        status: "active",
      });
      store.queueBillingWebhookEvent(event, transition);
      await expect(store.flush()).rejects.toThrow(/billing_webhook_events/);

      expect(store.getPendingBillingWebhookEvent(event.eventKey)).toBeNull();
      expect(store.getSubscription(org.id)?.planTier).toBe("free");
      const snapshot = await childPool.query(
        "SELECT state->'subscriptionsByOrg'->$1->>'planTier' AS plan " +
          "FROM tenant_state_snapshots WHERE scope = 'singleton'",
        [org.id],
      );
      expect(snapshot.rows[0]?.plan).toBe("free");
    } finally {
      await childAppPool?.end();
      await childPool.end();
      await adminPool.query(`DROP DATABASE IF EXISTS "${missingDatabase}"`);
    }
  });
});
