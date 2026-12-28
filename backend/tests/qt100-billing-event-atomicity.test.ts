import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BillingWebhookDuplicateError,
  TenantPersistenceConflictError,
  TenantRecoveryConflictError,
  TenantStore,
  mergeTenantSnapshots,
  type BillingWebhookInboxRecord,
  type TenantPersistenceClient,
  type TenantPersistencePool,
  type TenantPersistenceResult,
  type TenantStoreSnapshot,
} from "../src/services/tenant-store.js";

const PG_TEST_URL = process.env.QTRUST_TEST_PG_URL ?? "";
const MIGRATION_DIR = fileURLToPath(new URL("../src/db/migrations/", import.meta.url));

class FakeBillingDb implements TenantPersistencePool {
  row: { state: TenantStoreSnapshot; version: number } | null = null;
  readonly events = new Map<string, BillingWebhookInboxRecord>();
  queries: Array<{ text: string; params?: unknown[] }> = [];
  releases = 0;
  failSnapshotUpdate = false;
  failAfterCommit = false;
  private backup: {
    row: { state: TenantStoreSnapshot; version: number } | null;
    events: Map<string, BillingWebhookInboxRecord>;
  } | null = null;

  private run(text: string, params: unknown[] = []): TenantPersistenceResult {
    this.queries.push({ text, params });
    const upper = text.toUpperCase();
    if (text.includes("to_regclass")) {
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
    store.upsertSubscription(orgId, { planTier: "pro", status: "active" });
    store.queueBillingWebhookEvent(inboxEvent("id:evt_before_commit", orgId));
    db.failSnapshotUpdate = true;

    await expect(store.flush()).rejects.toThrow("simulated snapshot write failure");

    expect(db.events.has("id:evt_before_commit")).toBe(false);
    expect(db.row?.version).toBe(1);
    expect(JSON.stringify(db.row?.state)).toBe(before);
    expect(store.getPendingBillingWebhookEvent("id:evt_before_commit")).not.toBeNull();
    expect(db.queries.some((q) => q.text === "ROLLBACK")).toBe(true);

    db.failSnapshotUpdate = false;
    db.queries = [];
    await store.flush();
    expect(db.events.has("id:evt_before_commit")).toBe(true);
    expect(db.row?.version).toBe(2);
    expect(
      (db.row?.state as TenantStoreSnapshot).subscriptionsByOrg[orgId]?.planTier,
    ).toBe("pro");
    expect(store.getPendingBillingWebhookEvent("id:evt_before_commit")).toBeNull();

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

  it("treats a duplicate inbox row as already committed and rolls back the new transition", async () => {
    const { db, store, orgId } = await setup();
    const event = inboxEvent("id:evt_already_committed", orgId);
    db.events.set(event.eventKey, event);
    const before = JSON.stringify(db.row?.state);
    const version = db.row?.version;
    store.upsertSubscription(orgId, { planTier: "enterprise", status: "active" });
    store.queueBillingWebhookEvent(event);

    await expect(store.flush()).rejects.toBeInstanceOf(BillingWebhookDuplicateError);

    expect(db.row?.version).toBe(version);
    expect(JSON.stringify(db.row?.state)).toBe(before);
    expect(db.events.get(event.eventKey)).toEqual(event);
    expect(store.getPendingBillingWebhookEvent(event.eventKey)).toBeNull();
  });

  it("recognises a committed event when the COMMIT acknowledgement is lost", async () => {
    const { db, store, orgId } = await setup();
    const event = inboxEvent("id:evt_commit_ack_lost", orgId);
    store.queueBillingWebhookEvent(event);
    db.failAfterCommit = true;

    await expect(store.flush()).rejects.toThrow("simulated connection loss during COMMIT");

    expect(db.events.has(event.eventKey)).toBe(true);
    expect(store.getPendingBillingWebhookEvent(event.eventKey)).not.toBeNull();
    const durable = await store.findProcessedBillingWebhookEvent(event.eventKey);
    expect(durable?.eventKey).toBe(event.eventKey);
    expect(await store.findProcessedBillingWebhookEvent("id:evt_not_committed")).toBeNull();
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
});

describe.skipIf(!PG_TEST_URL)("QT-100 billing event inbox atomicity (PostgreSQL)", () => {
  const databaseName = `qt100_${process.pid}_${Date.now()}`;
  let adminPool: Pool;
  let pool: Pool;

  beforeAll(async () => {
    const pg = await import("pg");
    const adminUrl = new URL(PG_TEST_URL);
    adminUrl.pathname = "/postgres";
    adminPool = new pg.default.Pool({ connectionString: adminUrl.toString() });
    await adminPool.query(`CREATE DATABASE "${databaseName}"`);
    const testUrl = new URL(PG_TEST_URL);
    testUrl.pathname = `/${databaseName}`;
    pool = new pg.default.Pool({ connectionString: testUrl.toString() });
    const migrations = readdirSync(MIGRATION_DIR)
      .filter((name) => /^\d+.*\.sql$/.test(name))
      .sort();
    for (const migration of migrations) {
      await pool.query(readFileSync(path.join(MIGRATION_DIR, migration), "utf8"));
    }
  });

  afterAll(async () => {
    await pool?.end();
    if (adminPool) {
      await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await adminPool.end();
    }
  });

  it("rolls back the inbox and subscription state on a failed commit, then retries once", async () => {
    const store = new TenantStore({
      pool: pool as unknown as TenantPersistencePool,
    });
    expect(await store.hydrateFromPostgres()).toBe(false);
    const org = store.createOrganization("QT100 Postgres Org");
    await store.flush();

    const readPlan = async () => {
      const snapshot = await pool.query(
        "SELECT state->'subscriptionsByOrg'->$1->>'planTier' AS plan " +
          "FROM tenant_state_snapshots WHERE scope = 'singleton'",
        [org.id],
      );
      const normalized = await pool.query(
        "SELECT plan_id FROM subscriptions WHERE org_id = $1",
        [org.id],
      );
      return {
        snapshot: snapshot.rows[0]?.plan as string | undefined,
        normalized: normalized.rows[0]?.plan_id as string | undefined,
      };
    };
    expect(await readPlan()).toEqual({ snapshot: "free", normalized: "free" });

    await pool.query(
      "CREATE OR REPLACE FUNCTION qt100_abort_enterprise() RETURNS trigger AS $$ " +
        "BEGIN " +
        "IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.state->'orgs') o " +
        "WHERE o->>'planTier' = 'enterprise') THEN " +
        "RAISE EXCEPTION 'qt100 simulated failure'; " +
        "END IF; " +
        "RETURN NEW; " +
        "END; $$ LANGUAGE plpgsql",
    );
    await pool.query(
      "CREATE TRIGGER qt100_abort_enterprise BEFORE UPDATE ON tenant_state_snapshots " +
        "FOR EACH ROW EXECUTE FUNCTION qt100_abort_enterprise()",
    );

    const beforeCommitKey = "id:pg_evt_before_commit";
    store.upsertSubscription(org.id, { planTier: "enterprise", status: "active" });
    store.queueBillingWebhookEvent(inboxEvent(beforeCommitKey, org.id));
    await expect(store.flush()).rejects.toThrow("qt100 simulated failure");

    const rolledBackEvents = await pool.query(
      "SELECT 1 FROM billing_webhook_events WHERE event_key = $1",
      [beforeCommitKey],
    );
    expect(rolledBackEvents.rowCount).toBe(0);
    expect(await readPlan()).toEqual({ snapshot: "free", normalized: "free" });
    expect(store.getPendingBillingWebhookEvent(beforeCommitKey)).not.toBeNull();

    await pool.query("DROP TRIGGER qt100_abort_enterprise ON tenant_state_snapshots");
    await pool.query("DROP FUNCTION qt100_abort_enterprise()");
    await store.flush();

    const committedEvents = await pool.query(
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
    await pool.query(
      "INSERT INTO billing_webhook_events (event_key, provider, event_type, org_id) " +
        "VALUES ($1, 'internal', 'subscription.updated', $2)",
      [duplicateKey, org.id],
    );
    store.upsertSubscription(org.id, { planTier: "pro", status: "active" });
    store.queueBillingWebhookEvent(inboxEvent(duplicateKey, org.id));
    await expect(store.flush()).rejects.toBeInstanceOf(BillingWebhookDuplicateError);
    expect(await readPlan()).toEqual({ snapshot: "enterprise", normalized: "enterprise" });
    expect(
      (await store.findProcessedBillingWebhookEvent(duplicateKey))?.eventKey,
    ).toBe(duplicateKey);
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

    const subscriptionA = replicaA.getSubscription(orgA.id)!;
    replicaA.upsertSubscription(orgA.id, { planTier: "pro", status: "active" });
    replicaA.appendAuditLog({
      orgId: orgA.id,
      actorUserId: null,
      actorEmail: "billing-webhook@system",
      action: "billing.subscription.updated",
      resourceType: "subscription",
      resourceId: subscriptionA.id,
      metadata: { planTier: "pro", status: "active" },
    });
    replicaA.queueBillingWebhookEvent(inboxEvent("id:pg_multi_a", orgA.id));
    await replicaA.flush();
    const snapshotPlanA = await pool.query(
      "SELECT state->'subscriptionsByOrg'->$1->>'planTier' AS plan " +
        "FROM tenant_state_snapshots WHERE scope = 'singleton'",
      [orgA.id],
    );
    expect(snapshotPlanA.rows[0]?.plan).toBe("pro");
    const normalizedPlanA = await pool.query(
      "SELECT plan_id FROM subscriptions WHERE org_id = $1",
      [orgA.id],
    );
    expect(normalizedPlanA.rows[0]?.plan_id).toBe("pro");

    const previousB = structuredClone(replicaB.getSubscription(orgB.id)!);
    const previousPlanB = replicaB.getOrganization(orgB.id)!.planTier;
    replicaB.upsertSubscription(orgB.id, { planTier: "pro", status: "active" });
    const auditB = replicaB.appendAuditLog({
      orgId: orgB.id,
      actorUserId: null,
      actorEmail: "billing-webhook@system",
      action: "billing.subscription.updated",
      resourceType: "subscription",
      resourceId: previousB.id,
      metadata: { planTier: "pro", status: "active" },
    });
    replicaB.queueBillingWebhookEvent(inboxEvent("id:pg_multi_b", orgB.id));
    replicaB.createProject({
      orgId: orgB.id,
      name: "Kept local project",
      createdBy: "test",
    });
    await expect(replicaB.flush()).rejects.toBeInstanceOf(TenantPersistenceConflictError);

    replicaB.rollbackBillingTransition({
      orgId: orgB.id,
      previousSubscription: previousB,
      previousOrgPlan: previousPlanB,
      auditEntryId: auditB.id,
    });
    replicaB.discardPendingBillingWebhookEvent("id:pg_multi_b");
    await replicaB.recoverFromPersistenceConflict();
    expect(replicaB.getSubscription(orgA.id)?.planTier).toBe("pro");
    expect(replicaB.getSubscription(orgB.id)?.planTier).toBe("free");
    expect(replicaB.listProjects(orgB.id).some((p) => p.name === "Kept local project")).toBe(true);

    replicaB.upsertSubscription(orgB.id, { planTier: "pro", status: "active" });
    replicaB.appendAuditLog({
      orgId: orgB.id,
      actorUserId: null,
      actorEmail: "billing-webhook@system",
      action: "billing.subscription.updated",
      resourceType: "subscription",
      resourceId: previousB.id,
      metadata: { planTier: "pro", status: "active" },
    });
    replicaB.queueBillingWebhookEvent(inboxEvent("id:pg_multi_b", orgB.id));
    await replicaB.flush();

    const persisted = await pool.query(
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
    const inbox = await pool.query(
      "SELECT event_key FROM billing_webhook_events WHERE event_key = ANY($1::text[]) ORDER BY event_key",
      [["id:pg_multi_a", "id:pg_multi_b"]],
    );
    expect(inbox.rows.map((row) => row.event_key)).toEqual([
      "id:pg_multi_a",
      "id:pg_multi_b",
    ]);
    const normalized = await pool.query(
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
});
