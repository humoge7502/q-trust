import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Pool } from "pg";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  TenantPersistenceConflictError,
  TenantStore,
  type BillingCheckoutIntentRecord,
  type BillingTransitionRollback,
  type TenantPersistencePool,
} from "../src/services/tenant-store.js";

const PG_TEST_URL = process.env.QTRUST_TEST_PG_URL ?? "";
const MIGRATION_DIR = fileURLToPath(new URL("../src/db/migrations/", import.meta.url));
const REUSE_AFTER = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

function makeIntent(
  orgId: string,
  checkoutSessionId: string,
  overrides: Partial<BillingCheckoutIntentRecord> = {},
): BillingCheckoutIntentRecord {
  const now = new Date().toISOString();
  return {
    orgId,
    checkoutSessionId,
    targetPlan: "pro",
    billingCycle: "monthly",
    amountUsd: 299,
    provider: "stripe",
    providerSessionId: null,
    checkoutUrl: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe.skipIf(!PG_TEST_URL)(
  "QT-99 checkout intent snapshot conflicts and QT-100 pending-inbox compatibility on real PostgreSQL",
  () => {
    let adminPool: Pool;
    let adminDbPool: Pool;
    let pool: Pool;
    let dbPool: TenantPersistencePool;
    let databaseName = "";
    // QT-98: normalized persistence refuses superuser/BYPASSRLS roles, so the
    // TenantStore pool connects as a restricted application role while DDL and
    // trigger setup stay on the superuser connection.
    const appRole = `qt99_app_${process.pid}_${Date.now()}`;
    const appPassword = ["qt99", "app", "password"].join("-");

    beforeAll(async () => {
      const adminUrl = new URL(PG_TEST_URL);
      adminUrl.pathname = "/postgres";
      adminPool = new Pool({ connectionString: adminUrl.toString() });
      adminPool.on("error", () => undefined);
      await adminPool.query(
        `CREATE ROLE ${appRole} LOGIN PASSWORD '${appPassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`,
      );
    });

    beforeEach(async () => {
      databaseName = `qt99_snapshot_${process.pid}_${Date.now()}_${randomUUID().replace(/-/g, "").slice(0, 8)}`;
      await adminPool.query(`CREATE DATABASE "${databaseName}"`);
      const adminDbUrl = new URL(PG_TEST_URL);
      adminDbUrl.pathname = `/${databaseName}`;
      adminDbPool = new Pool({ connectionString: adminDbUrl.toString() });
      adminDbPool.on("error", () => undefined);
      const migrations = readdirSync(MIGRATION_DIR)
        .filter((name) => /^\d+.*\.sql$/.test(name))
        .sort();
      for (const migration of migrations) {
        await adminDbPool.query(readFileSync(path.join(MIGRATION_DIR, migration), "utf8"));
      }
      await adminDbPool.query(`GRANT USAGE ON SCHEMA public TO ${appRole}`);
      await adminDbPool.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${appRole}`,
      );
      await adminDbPool.query(
        `GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO ${appRole}`,
      );
      const testUrl = new URL(PG_TEST_URL);
      testUrl.pathname = `/${databaseName}`;
      testUrl.username = appRole;
      testUrl.password = appPassword;
      pool = new Pool({ connectionString: testUrl.toString() });
      pool.on("error", () => undefined);
      dbPool = pool as unknown as TenantPersistencePool;
    });

    afterEach(async () => {
      await pool?.end();
      await adminDbPool?.end();
      if (databaseName) {
        await adminPool.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
        databaseName = "";
      }
    });

    afterAll(async () => {
      await adminPool?.end();
    });

    async function seedOrg(name: string) {
      const setup = new TenantStore({ pool: dbPool });
      expect(await setup.hydrateFromPostgres()).toBe(false);
      const org = setup.createOrganization(name);
      await setup.flush();
      return org;
    }

    async function createAbortTrigger(functionName: string, planTier: string): Promise<void> {
      await adminDbPool.query(
        `CREATE OR REPLACE FUNCTION ${functionName}() RETURNS trigger AS $$ ` +
          "BEGIN " +
          "IF EXISTS (SELECT 1 FROM jsonb_array_elements(NEW.state->'orgs') o " +
          `WHERE o->>'planTier' = '${planTier}') THEN ` +
          `RAISE EXCEPTION '${functionName} simulated failure'; ` +
          "END IF; " +
          "RETURN NEW; " +
          "END; $$ LANGUAGE plpgsql",
      );
      await adminDbPool.query(`DROP TRIGGER IF EXISTS ${functionName} ON tenant_state_snapshots`);
      await adminDbPool.query(
        `CREATE TRIGGER ${functionName} BEFORE UPDATE ON tenant_state_snapshots ` +
          `FOR EACH ROW EXECUTE FUNCTION ${functionName}()`,
      );
    }

    async function dropAbortTrigger(functionName: string): Promise<void> {
      await adminDbPool.query(`DROP TRIGGER IF EXISTS ${functionName} ON tenant_state_snapshots`);
      await adminDbPool.query(`DROP FUNCTION IF EXISTS ${functionName}()`);
    }

    it("preserves canonical checkout intents and unrelated tenant writes across snapshot flush conflicts", async () => {
      const setup = new TenantStore({ pool: dbPool });
      await setup.hydrateFromPostgres();
      const org = setup.createOrganization("QT99 Snapshot Conflict Org");
      await setup.flush();

      const replicaA = new TenantStore({ pool: dbPool });
      const replicaB = new TenantStore({ pool: dbPool });
      expect(await replicaA.hydrateFromPostgres()).toBe(true);
      expect(await replicaB.hydrateFromPostgres()).toBe(true);

      const claimed = await replicaA.claimBillingCheckoutIntent(
        makeIntent(org.id, "cs_pg_snapshot_canonical"),
        REUSE_AFTER,
      );
      expect(claimed.checkoutSessionId).toBe("cs_pg_snapshot_canonical");
      replicaA.createProject({
        orgId: org.id,
        name: "Replica A unrelated project",
        createdBy: "test",
      });
      replicaB.createProject({
        orgId: org.id,
        name: "Replica B unrelated project",
        createdBy: "test",
      });

      // A stale replica flushing only unrelated tenant state must not rewrite
      // or delete the canonical checkout-intent row.
      await replicaB.flush();
      let rows = await adminDbPool.query(
        "SELECT checkout_session_id, target_plan, billing_cycle " +
          "FROM billing_checkout_intents WHERE org_id = $1",
        [org.id],
      );
      expect(rows.rows).toEqual([
        {
          checkout_session_id: "cs_pg_snapshot_canonical",
          target_plan: "pro",
          billing_cycle: "monthly",
        },
      ]);

      await expect(replicaA.flush()).rejects.toBeInstanceOf(TenantPersistenceConflictError);
      expect(replicaA.getBillingCheckoutIntent(org.id)?.checkoutSessionId).toBe(
        "cs_pg_snapshot_canonical",
      );

      await replicaA.recoverFromPersistenceConflict();
      expect(
        replicaA
          .listProjects(org.id)
          .map((project) => project.name)
          .sort(),
      ).toEqual(["Replica A unrelated project", "Replica B unrelated project"]);
      expect(replicaA.getBillingCheckoutIntent(org.id)?.checkoutSessionId).toBe(
        "cs_pg_snapshot_canonical",
      );
      await replicaA.flush();

      rows = await adminDbPool.query(
        "SELECT checkout_session_id, target_plan, billing_cycle " +
          "FROM billing_checkout_intents WHERE org_id = $1",
        [org.id],
      );
      expect(rows.rows).toEqual([
        {
          checkout_session_id: "cs_pg_snapshot_canonical",
          target_plan: "pro",
          billing_cycle: "monthly",
        },
      ]);
      const snapshot = await adminDbPool.query(
        "SELECT state->'billingCheckoutIntentsByOrg'->$1->>'checkoutSessionId' AS cs " +
          "FROM tenant_state_snapshots WHERE scope = 'singleton'",
        [org.id],
      );
      expect(snapshot.rows[0]?.cs).toBe("cs_pg_snapshot_canonical");
      const projects = await adminDbPool.query(
        "SELECT name FROM projects WHERE org_id = $1 ORDER BY name",
        [org.id],
      );
      expect(projects.rows.map((row) => String(row.name))).toEqual([
        "Replica A unrelated project",
        "Replica B unrelated project",
      ]);
    });

    it("reconciles divergent replica intent snapshots to the canonical checkout row while preserving unrelated writes", async () => {
      const org = await seedOrg("QT99 Divergent Snapshot Org");
      const replicaA = new TenantStore({ pool: dbPool });
      const replicaB = new TenantStore({ pool: dbPool });
      expect(await replicaA.hydrateFromPostgres()).toBe(true);
      expect(await replicaB.hydrateFromPostgres()).toBe(true);

      await replicaA.claimBillingCheckoutIntent(
        makeIntent(org.id, "cs_pg_divergent_old"),
        REUSE_AFTER,
      );
      const replacement = await replicaB.claimBillingCheckoutIntent(
        makeIntent(org.id, "cs_pg_divergent_new", {
          targetPlan: "enterprise",
          billingCycle: "annual",
          amountUsd: 2990,
        }),
        REUSE_AFTER,
      );
      expect(replacement.checkoutSessionId).toBe("cs_pg_divergent_new");
      replicaA.createProject({
        orgId: org.id,
        name: "Divergent replica A project",
        createdBy: "test",
      });
      replicaB.createProject({
        orgId: org.id,
        name: "Divergent replica B project",
        createdBy: "test",
      });

      await replicaB.flush();
      await expect(replicaA.flush()).rejects.toBeInstanceOf(TenantPersistenceConflictError);
      expect(replicaA.getBillingCheckoutIntent(org.id)?.checkoutSessionId).toBe(
        "cs_pg_divergent_old",
      );

      await replicaA.recoverFromPersistenceConflict();
      expect(replicaA.getBillingCheckoutIntent(org.id)).toMatchObject({
        checkoutSessionId: "cs_pg_divergent_new",
        targetPlan: "enterprise",
        billingCycle: "annual",
      });
      expect(
        replicaA
          .listProjects(org.id)
          .map((project) => project.name)
          .sort(),
      ).toEqual(["Divergent replica A project", "Divergent replica B project"]);
      await replicaA.flush();

      const canonical = await adminDbPool.query(
        "SELECT checkout_session_id, target_plan, billing_cycle " +
          "FROM billing_checkout_intents WHERE org_id = $1",
        [org.id],
      );
      expect(canonical.rows[0]).toEqual({
        checkout_session_id: "cs_pg_divergent_new",
        target_plan: "enterprise",
        billing_cycle: "annual",
      });
      const snapshot = await adminDbPool.query(
        "SELECT state->'billingCheckoutIntentsByOrg'->$1->>'checkoutSessionId' AS cs " +
          "FROM tenant_state_snapshots WHERE scope = 'singleton'",
        [org.id],
      );
      expect(snapshot.rows[0]?.cs).toBe("cs_pg_divergent_new");
      const projects = await adminDbPool.query(
        "SELECT name FROM projects WHERE org_id = $1 ORDER BY name",
        [org.id],
      );
      expect(projects.rows.map((row) => String(row.name))).toEqual([
        "Divergent replica A project",
        "Divergent replica B project",
      ]);
    });

    it("commits checkout completion atomically with a pending QT-100 inbox row and rolls it back on failure", async () => {
      const org = await seedOrg("QT99 Pending Inbox Org");
      const store = new TenantStore({ pool: dbPool });
      expect(await store.hydrateFromPostgres()).toBe(true);
      await store.claimBillingCheckoutIntent(
        makeIntent(org.id, "cs_pg_inbox_atomic", {
          providerSessionId: "cs_pg_inbox_provider",
        }),
        REUSE_AFTER,
      );
      const keptProject = store.createProject({
        orgId: org.id,
        name: "Kept while checkout completion rolls back",
        createdBy: "test",
      });

      const eventKey = "id:qt99_pg_inbox_atomic";
      const triggerName = "qt99_abort_checkout_inbox";
      await createAbortTrigger(triggerName, "pro");
      try {
        const previousSubscription = structuredClone(store.getSubscription(org.id)!);
        const previousOrgPlan = store.getOrganization(org.id)?.planTier ?? null;
        const completion = store.beginBillingCheckoutIntentCompletion(org.id, {
          expectedCheckoutSessionId: "cs_pg_inbox_provider",
        });
        store.upsertSubscription(org.id, { planTier: "pro", status: "active" });
        const transition: BillingTransitionRollback = {
          orgId: org.id,
          previousSubscription,
          previousOrgPlan,
          auditEntryId: null,
          checkoutIntentCompletion: completion,
        };
        store.queueBillingWebhookEvent(
          {
            eventKey,
            provider: "stripe",
            eventType: "subscription.updated",
            orgId: org.id,
            processedAt: new Date().toISOString(),
          },
          transition,
        );

        await expect(store.flush()).rejects.toThrow(
          "qt99_abort_checkout_inbox simulated failure",
        );
        expect(store.getSubscription(org.id)?.planTier).toBe("free");
        expect(store.getPendingBillingWebhookEvent(eventKey)).toBeNull();
        expect(store.getBillingCheckoutIntent(org.id)?.checkoutSessionId).toBe(
          "cs_pg_inbox_atomic",
        );
        expect(store.listProjects(org.id).some((project) => project.id === keptProject.id)).toBe(
          true,
        );
        const rolledBackInbox = await adminDbPool.query(
          "SELECT 1 FROM billing_webhook_events WHERE event_key = $1",
          [eventKey],
        );
        expect(rolledBackInbox.rowCount).toBe(0);
        const rolledBackIntent = await adminDbPool.query(
          "SELECT checkout_session_id FROM billing_checkout_intents WHERE org_id = $1",
          [org.id],
        );
        expect(rolledBackIntent.rows[0]?.checkout_session_id).toBe("cs_pg_inbox_atomic");
      } finally {
        await dropAbortTrigger(triggerName);
      }

      const retryPreviousSubscription = structuredClone(store.getSubscription(org.id)!);
      const retryPreviousOrgPlan = store.getOrganization(org.id)?.planTier ?? null;
      const retryCompletion = store.beginBillingCheckoutIntentCompletion(org.id, {
        expectedCheckoutSessionId: "cs_pg_inbox_provider",
      });
      store.upsertSubscription(org.id, { planTier: "pro", status: "active" });
      store.queueBillingWebhookEvent(
        {
          eventKey,
          provider: "stripe",
          eventType: "subscription.updated",
          orgId: org.id,
          processedAt: new Date().toISOString(),
        },
        {
          orgId: org.id,
          previousSubscription: retryPreviousSubscription,
          previousOrgPlan: retryPreviousOrgPlan,
          auditEntryId: null,
          checkoutIntentCompletion: retryCompletion,
        },
      );
      await store.flush();

      expect(store.getSubscription(org.id)?.planTier).toBe("pro");
      expect(store.getBillingCheckoutIntent(org.id)).toBeNull();
      expect(store.getPendingBillingWebhookEvent(eventKey)).toBeNull();
      const committedInbox = await adminDbPool.query(
        "SELECT 1 FROM billing_webhook_events WHERE event_key = $1",
        [eventKey],
      );
      expect(committedInbox.rowCount).toBe(1);
      const committedIntent = await adminDbPool.query(
        "SELECT 1 FROM billing_checkout_intents WHERE org_id = $1",
        [org.id],
      );
      expect(committedIntent.rowCount).toBe(0);
      expect(store.listProjects(org.id).some((project) => project.id === keptProject.id)).toBe(
        true,
      );
    });

    it("keeps a replaced canonical checkout intent when a pending webhook completion uses a stale fence", async () => {
      const org = await seedOrg("QT99 Pending Stale Fence Org");
      const store = new TenantStore({ pool: dbPool });
      expect(await store.hydrateFromPostgres()).toBe(true);
      await store.claimBillingCheckoutIntent(
        makeIntent(org.id, "cs_pg_old_intent", {
          providerSessionId: "cs_pg_old_provider",
        }),
        REUSE_AFTER,
      );
      // Simulate another replica replacing the canonical intent after this
      // replica queued a webhook completion for the old provider session.
      const replacement = await adminDbPool.query(
        "INSERT INTO billing_checkout_intents " +
          "(org_id, checkout_session_id, target_plan, billing_cycle, amount_usd, provider, " +
          "provider_session_id, checkout_url, created_at, updated_at) " +
          "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) " +
          "ON CONFLICT (org_id) DO UPDATE SET checkout_session_id = EXCLUDED.checkout_session_id, " +
          "target_plan = EXCLUDED.target_plan, billing_cycle = EXCLUDED.billing_cycle, " +
          "amount_usd = EXCLUDED.amount_usd, provider = EXCLUDED.provider, " +
          "provider_session_id = EXCLUDED.provider_session_id, checkout_url = EXCLUDED.checkout_url, " +
          "updated_at = EXCLUDED.updated_at RETURNING checkout_session_id",
        [
          org.id,
          "cs_pg_new_intent",
          "enterprise",
          "annual",
          2990,
          "stripe",
          null,
          null,
          new Date().toISOString(),
          new Date().toISOString(),
        ],
      );
      expect(replacement.rows[0]?.checkout_session_id).toBe("cs_pg_new_intent");

      const previousSubscription = structuredClone(store.getSubscription(org.id)!);
      const previousOrgPlan = store.getOrganization(org.id)?.planTier ?? null;
      const completion = store.beginBillingCheckoutIntentCompletion(org.id, {
        expectedCheckoutSessionId: "cs_pg_old_provider",
      });
      store.upsertSubscription(org.id, { planTier: "pro", status: "active" });
      const eventKey = "id:qt99_pg_stale_fence";
      store.queueBillingWebhookEvent(
        {
          eventKey,
          provider: "stripe",
          eventType: "subscription.updated",
          orgId: org.id,
          processedAt: new Date().toISOString(),
        },
        {
          orgId: org.id,
          previousSubscription,
          previousOrgPlan,
          auditEntryId: null,
          checkoutIntentCompletion: completion,
        },
      );
      await store.flush();

      const canonical = await adminDbPool.query(
        "SELECT checkout_session_id, target_plan, billing_cycle " +
          "FROM billing_checkout_intents WHERE org_id = $1",
        [org.id],
      );
      expect(canonical.rows[0]).toEqual({
        checkout_session_id: "cs_pg_new_intent",
        target_plan: "enterprise",
        billing_cycle: "annual",
      });
      const inbox = await adminDbPool.query(
        "SELECT 1 FROM billing_webhook_events WHERE event_key = $1",
        [eventKey],
      );
      expect(inbox.rowCount).toBe(1);
      expect(store.getSubscription(org.id)?.planTier).toBe("pro");
    });
  },
);
