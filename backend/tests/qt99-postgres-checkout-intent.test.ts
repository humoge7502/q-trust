import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "pg";

import {
  BillingCheckoutPersistenceError,
  TenantStore,
  type BillingCheckoutIntentRecord,
  type TenantPersistencePool,
} from "../src/services/tenant-store.js";

const TEST_URL = process.env.QTRUST_TEST_POSTGRES_URL?.trim();
const describePostgres = TEST_URL ? describe : describe.skip;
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

describePostgres("QT-99 checkout intent persistence on real PostgreSQL", () => {
  let pool: Pool;
  let dbPool: TenantPersistencePool;
  const orgIds: string[] = [];

  beforeAll(async () => {
    pool = new Pool({ connectionString: TEST_URL });
    dbPool = pool as unknown as TenantPersistencePool;
    await pool.query("CREATE TABLE IF NOT EXISTS organizations (id TEXT PRIMARY KEY)");
    await pool.query("CREATE TABLE IF NOT EXISTS subscriptions (org_id TEXT PRIMARY KEY)");
    const migration = readFileSync(
      path.join(process.cwd(), "src", "db", "migrations", "005_billing_checkout_intents.sql"),
      "utf8",
    );
    await pool.query(migration);
  });

  afterEach(async () => {
    for (const orgId of orgIds.splice(0)) {
      await pool.query("DELETE FROM organizations WHERE id = $1", [orgId]);
    }
  });

  afterAll(async () => {
    await pool?.end();
  });

  function newOrg(): string {
    const orgId = `qt99-pg-${randomUUID()}`;
    orgIds.push(orgId);
    return orgId;
  }

  async function seedOrg(orgId: string): Promise<void> {
    await pool.query("INSERT INTO organizations (id) VALUES ($1)", [orgId]);
  }

  it("serializes concurrent replica claims to one durable per-org intent", async () => {
    const orgId = newOrg();
    await seedOrg(orgId);
    const replicaA = new TenantStore({ pool: dbPool });
    const replicaB = new TenantStore({ pool: dbPool });

    const [claimedA, claimedB] = await Promise.all([
      replicaA.claimBillingCheckoutIntent(
        makeIntent(orgId, "cs_pg_replica_a"),
        REUSE_AFTER,
      ),
      replicaB.claimBillingCheckoutIntent(
        makeIntent(orgId, "cs_pg_replica_b"),
        REUSE_AFTER,
      ),
    ]);

    expect(claimedA.checkoutSessionId).toBe(claimedB.checkoutSessionId);
    const rows = await pool.query(
      "SELECT checkout_session_id FROM billing_checkout_intents WHERE org_id = $1",
      [orgId],
    );
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].checkout_session_id).toBe(claimedA.checkoutSessionId);
  });

  it("replaces intents on plan/cycle change and fences stale session and completion writes", async () => {
    const orgId = newOrg();
    await seedOrg(orgId);
    const replicaA = new TenantStore({ pool: dbPool });
    const replicaB = new TenantStore({ pool: dbPool });

    await replicaA.claimBillingCheckoutIntent(
      makeIntent(orgId, "cs_pg_pro"),
      REUSE_AFTER,
    );
    const enterprise = await replicaB.claimBillingCheckoutIntent(
      makeIntent(orgId, "cs_pg_enterprise", {
        targetPlan: "enterprise",
        billingCycle: "annual",
        amountUsd: 2990,
      }),
      REUSE_AFTER,
    );
    expect(enterprise).toMatchObject({
      checkoutSessionId: "cs_pg_enterprise",
      targetPlan: "enterprise",
      billingCycle: "annual",
    });

    const staleWrite = await replicaA.recordBillingCheckoutProviderSession(
      orgId,
      "cs_pg_pro",
      {
        provider: "stripe",
        providerSessionId: "cs_provider_stale",
        checkoutUrl: "https://checkout.stripe.test/cs_provider_stale",
      },
    );
    expect(staleWrite).toBeNull();
    let rows = await pool.query(
      "SELECT checkout_session_id, target_plan, provider_session_id, checkout_url " +
        "FROM billing_checkout_intents WHERE org_id = $1",
      [orgId],
    );
    expect(rows.rows[0]).toMatchObject({
      checkout_session_id: "cs_pg_enterprise",
      target_plan: "enterprise",
      provider_session_id: null,
      checkout_url: null,
    });

    const recorded = await replicaB.recordBillingCheckoutProviderSession(
      orgId,
      "cs_pg_enterprise",
      {
        provider: "stripe",
        providerSessionId: "cs_provider_pg",
        checkoutUrl: "https://checkout.stripe.test/cs_provider_pg",
      },
    );
    expect(recorded?.providerSessionId).toBe("cs_provider_pg");

    expect(
      await replicaB.completeBillingCheckoutIntent(orgId, {
        expectedCheckoutSessionId: "cs_provider_wrong",
      }),
    ).toBe(false);
    rows = await pool.query(
      "SELECT provider_session_id FROM billing_checkout_intents WHERE org_id = $1",
      [orgId],
    );
    expect(rows.rowCount).toBe(1);
    expect(rows.rows[0].provider_session_id).toBe("cs_provider_pg");

    expect(
      await replicaB.completeBillingCheckoutIntent(orgId, {
        expectedCheckoutSessionId: "cs_provider_pg",
      }),
    ).toBe(true);
    rows = await pool.query(
      "SELECT 1 FROM billing_checkout_intents WHERE org_id = $1",
      [orgId],
    );
    expect(rows.rowCount).toBe(0);
  });

  it("fails closed on real PostgreSQL when migration 005 is absent", async () => {
    const databaseName = `qt99_missing_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const adminUrl = new URL(TEST_URL!);
    adminUrl.pathname = "/postgres";
    const admin = new Pool({ connectionString: adminUrl.toString() });
    const childUrl = new URL(TEST_URL!);
    childUrl.pathname = `/${databaseName}`;
    try {
      await admin.query(`CREATE DATABASE "${databaseName}"`);
      const childPool = new Pool({ connectionString: childUrl.toString() });
      try {
        const replica = new TenantStore({
          pool: childPool as unknown as TenantPersistencePool,
        });
        await expect(
          replica.claimBillingCheckoutIntent(
            makeIntent(newOrg(), "cs_pg_missing_migration"),
            REUSE_AFTER,
          ),
        ).rejects.toBeInstanceOf(BillingCheckoutPersistenceError);
        expect(replica.getBillingCheckoutIntent(orgIds[orgIds.length - 1])).toBeNull();
      } finally {
        await childPool.end();
      }
    } finally {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
      await admin.end();
    }
  });
});
