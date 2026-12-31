import { describe, expect, it } from "vitest";

import {
  BillingCheckoutPersistenceError,
  TenantStore,
  type BillingCheckoutIntentRecord,
  type TenantPersistencePool,
  type TenantPersistenceResult,
} from "../src/services/tenant-store.js";

function result(rows: Array<Record<string, unknown>> = []): TenantPersistenceResult {
  return { rows, rowCount: rows.length };
}

/** A tiny shared Postgres-like store for the per-org intent claim. */
class SharedIntentDatabase {
  readonly intents = new Map<string, Record<string, unknown>>();
  lockCalls = 0;
  hasIntentTable = true;
  private tail: Promise<void> = Promise.resolve();

  async acquireLock(): Promise<() => void> {
    this.lockCalls += 1;
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const previous = this.tail;
    this.tail = next;
    await previous;
    return release;
  }

  async query(): Promise<TenantPersistenceResult> {
    return result();
  }

  async connect(): Promise<IntentClient> {
    return new IntentClient(this);
  }
}

class IntentClient {
  private releaseLock: (() => void) | null = null;

  constructor(private readonly db: SharedIntentDatabase) {}

  async query(sql: string, params: unknown[] = []): Promise<TenantPersistenceResult> {
    if (sql === "BEGIN") return result();
    if (sql.includes("SELECT to_regclass")) {
      return result([
        { reg: this.db.hasIntentTable ? "billing_checkout_intents" : null },
      ]);
    }
    if (sql.includes("pg_advisory_xact_lock")) {
      this.releaseLock = await this.db.acquireLock();
      return result();
    }
    if (sql.includes("set_config")) return result();
    if (/^SELECT .*FROM billing_checkout_intents WHERE org_id/i.test(sql)) {
      const row = this.db.intents.get(String(params[0]));
      return result(row ? [row] : []);
    }
    if (/^INSERT INTO billing_checkout_intents/i.test(sql)) {
      const [
        orgId,
        checkoutSessionId,
        targetPlan,
        billingCycle,
        amountUsd,
        provider,
        providerSessionId,
        checkoutUrl,
        createdAt,
        updatedAt,
      ] = params;
      const row = {
        org_id: orgId,
        checkout_session_id: checkoutSessionId,
        target_plan: targetPlan,
        billing_cycle: billingCycle,
        amount_usd: amountUsd,
        provider,
        provider_session_id: providerSessionId,
        checkout_url: checkoutUrl,
        created_at: createdAt,
        updated_at: updatedAt,
      };
      this.db.intents.set(String(orgId), row);
      return result([row]);
    }
    if (/^UPDATE billing_checkout_intents/i.test(sql)) {
      const [
        orgId,
        checkoutSessionId,
        provider,
        providerSessionId,
        checkoutUrl,
        updatedAt,
      ] = params;
      const row = this.db.intents.get(String(orgId));
      if (!row || row.checkout_session_id !== checkoutSessionId) return result();
      const updated = {
        ...row,
        provider,
        provider_session_id: providerSessionId,
        checkout_url: checkoutUrl,
        updated_at: updatedAt,
      };
      this.db.intents.set(String(orgId), updated);
      return result([updated]);
    }
    if (/^DELETE FROM billing_checkout_intents/i.test(sql)) {
      const orgId = String(params[0]);
      const row = this.db.intents.get(orgId);
      if (!row) return result();
      let matches: boolean;
      if (sql.includes("checkout_session_id = $2 OR provider_session_id = $2")) {
        const expected = String(params[1]);
        matches =
          row.checkout_session_id === expected || row.provider_session_id === expected;
      } else if (sql.includes("updated_at <= $2")) {
        matches = String(row.updated_at) <= String(params[1]);
      } else {
        matches = true;
      }
      if (!matches) return result();
      this.db.intents.delete(orgId);
      return result([row]);
    }
    if (sql === "COMMIT" || sql === "ROLLBACK") {
      this.releaseLock?.();
      this.releaseLock = null;
      return result();
    }
    throw new Error(`unexpected SQL in claim test fake: ${sql}`);
  }

  release(): void {
    // no-op fake
  }
}

const NOW = new Date("2026-12-28T18:00:00.000Z");
const REUSE_AFTER = new Date(NOW.getTime() - 24 * 60 * 60 * 1000).toISOString();

function makeIntent(
  orgId: string,
  checkoutSessionId: string,
  overrides: Partial<BillingCheckoutIntentRecord> = {},
): BillingCheckoutIntentRecord {
  return {
    orgId,
    checkoutSessionId,
    targetPlan: "pro",
    billingCycle: "monthly",
    amountUsd: 299,
    provider: "stripe",
    providerSessionId: null,
    checkoutUrl: null,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    ...overrides,
  };
}

function intentRow(intent: BillingCheckoutIntentRecord): Record<string, unknown> {
  return {
    org_id: intent.orgId,
    checkout_session_id: intent.checkoutSessionId,
    target_plan: intent.targetPlan,
    billing_cycle: intent.billingCycle,
    amount_usd: intent.amountUsd,
    provider: intent.provider,
    provider_session_id: intent.providerSessionId,
    checkout_url: intent.checkoutUrl,
    created_at: intent.createdAt,
    updated_at: intent.updatedAt,
  };
}

describe("QT-99 normalized checkout intent claim", () => {
  it("serializes concurrent replica claims to one durable per-org intent", async () => {
    const db = new SharedIntentDatabase();
    const sharedPool = db as unknown as TenantPersistencePool;
    const replicaA = new TenantStore({ pool: sharedPool });
    const replicaB = new TenantStore({ pool: sharedPool });
    const now = new Date("2026-12-28T18:00:00.000Z");
    const reuseAfter = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString();
    const base: Omit<BillingCheckoutIntentRecord, "checkoutSessionId"> = {
      orgId: "org-replica",
      targetPlan: "pro",
      billingCycle: "monthly",
      amountUsd: 299,
      provider: "stripe",
      providerSessionId: null,
      checkoutUrl: null,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
    };

    const [claimedA, claimedB] = await Promise.all([
      replicaA.claimBillingCheckoutIntent(
        { ...base, checkoutSessionId: "cs_replica_a" },
        reuseAfter,
      ),
      replicaB.claimBillingCheckoutIntent(
        { ...base, checkoutSessionId: "cs_replica_b" },
        reuseAfter,
      ),
    ]);

    expect(claimedA.checkoutSessionId).toBe(claimedB.checkoutSessionId);
    expect(["cs_replica_a", "cs_replica_b"]).toContain(claimedA.checkoutSessionId);
    expect(db.intents.size).toBe(1);
    expect(db.lockCalls).toBe(2);
    expect(replicaA.getBillingCheckoutIntent("org-replica")?.checkoutSessionId).toBe(
      claimedA.checkoutSessionId,
    );
    expect(replicaB.getBillingCheckoutIntent("org-replica")?.checkoutSessionId).toBe(
      claimedA.checkoutSessionId,
    );
  });

  it("consults the shared database instead of reusing a stale local intent", async () => {
    const db = new SharedIntentDatabase();
    const replica = new TenantStore({
      pool: db as unknown as TenantPersistencePool,
    });
    const canonical = makeIntent("org-stale", "cs_database_canonical");
    db.intents.set(canonical.orgId, intentRow(canonical));
    replica.saveBillingCheckoutIntent(makeIntent("org-stale", "cs_stale_local"));

    const claimed = await replica.claimBillingCheckoutIntent(
      makeIntent("org-stale", "cs_candidate"),
      REUSE_AFTER,
    );

    expect(claimed.checkoutSessionId).toBe("cs_database_canonical");
    expect(replica.getBillingCheckoutIntent("org-stale")?.checkoutSessionId).toBe(
      "cs_database_canonical",
    );
    expect(db.lockCalls).toBe(1);
  });

  it("fails closed when migration 013 checkout table is missing", async () => {
    const db = new SharedIntentDatabase();
    db.hasIntentTable = false;
    const replica = new TenantStore({
      pool: db as unknown as TenantPersistencePool,
    });

    await expect(
      replica.claimBillingCheckoutIntent(makeIntent("org-missing", "cs_missing"), REUSE_AFTER),
    ).rejects.toBeInstanceOf(BillingCheckoutPersistenceError);
    expect(
      replica.getBillingCheckoutIntent("org-missing"),
    ).toBeNull();
    expect(db.intents.size).toBe(0);
    expect(db.lockCalls).toBe(0);
  });

  it("serializes different plan/cycle races and records the final winner", async () => {
    const db = new SharedIntentDatabase();
    const replica = new TenantStore({
      pool: db as unknown as TenantPersistencePool,
    });
    const current = makeIntent("org-plan-race", "cs_current");
    db.intents.set(current.orgId, intentRow(current));

    const [proClaim, enterpriseClaim] = await Promise.all([
      replica.claimBillingCheckoutIntent(
        makeIntent("org-plan-race", "cs_pro_race"),
        REUSE_AFTER,
      ),
      replica.claimBillingCheckoutIntent(
        makeIntent("org-plan-race", "cs_enterprise_race", {
          targetPlan: "enterprise",
          billingCycle: "annual",
          amountUsd: 2990,
        }),
        REUSE_AFTER,
      ),
    ]);

    expect(proClaim.targetPlan).toBe("pro");
    expect(enterpriseClaim.targetPlan).toBe("enterprise");
    expect(db.lockCalls).toBe(2);
    const final = db.intents.get("org-plan-race");
    expect(final).toBeDefined();
    const winner = [proClaim, enterpriseClaim].find(
      (claim) => claim.checkoutSessionId === final?.checkout_session_id,
    );
    expect(winner).toBeDefined();
    expect(final?.target_plan).toBe(winner?.targetPlan);
    expect(final?.billing_cycle).toBe(winner?.billingCycle);
  });

  it("conditions provider-session writes on the claimed checkout id", async () => {
    const db = new SharedIntentDatabase();
    const sharedPool = db as unknown as TenantPersistencePool;
    const replicaA = new TenantStore({ pool: sharedPool });
    const replicaB = new TenantStore({ pool: sharedPool });
    await replicaA.claimBillingCheckoutIntent(
      makeIntent("org-fence", "cs_fence_a"),
      REUSE_AFTER,
    );
    const claimedB = await replicaB.claimBillingCheckoutIntent(
      makeIntent("org-fence", "cs_fence_b", {
        targetPlan: "enterprise",
        billingCycle: "annual",
        amountUsd: 2990,
      }),
      REUSE_AFTER,
    );
    expect(claimedB.checkoutSessionId).toBe("cs_fence_b");

    const staleWrite = await replicaA.recordBillingCheckoutProviderSession(
      "org-fence",
      "cs_fence_a",
      {
        provider: "stripe",
        providerSessionId: "cs_provider_a",
        checkoutUrl: "https://checkout.stripe.test/cs_provider_a",
      },
    );
    expect(staleWrite).toBeNull();
    expect(db.intents.get("org-fence")).toMatchObject({
      checkout_session_id: "cs_fence_b",
      provider_session_id: null,
      checkout_url: null,
    });

    const recorded = await replicaB.recordBillingCheckoutProviderSession(
      "org-fence",
      "cs_fence_b",
      {
        provider: "stripe",
        providerSessionId: "cs_provider_b",
        checkoutUrl: "https://checkout.stripe.test/cs_provider_b",
      },
    );
    expect(recorded?.providerSessionId).toBe("cs_provider_b");
    expect(db.intents.get("org-fence")).toMatchObject({
      checkout_session_id: "cs_fence_b",
      provider_session_id: "cs_provider_b",
      checkout_url: "https://checkout.stripe.test/cs_provider_b",
    });
  });

  it("fences completion so a stale replica cannot delete a newer claim", async () => {
    const db = new SharedIntentDatabase();
    const replica = new TenantStore({
      pool: db as unknown as TenantPersistencePool,
    });
    const live = makeIntent("org-complete", "cs_live", {
      providerSessionId: "cs_provider_live",
    });
    db.intents.set(live.orgId, intentRow(live));
    replica.saveBillingCheckoutIntent(live);

    expect(
      await replica.completeBillingCheckoutIntent("org-complete", {
        expectedCheckoutSessionId: "cs_stale",
      }),
    ).toBe(false);
    expect(db.intents.has("org-complete")).toBe(true);
    expect(replica.getBillingCheckoutIntent("org-complete")).not.toBeNull();

    expect(
      await replica.completeBillingCheckoutIntent("org-complete", {
        expectedCheckoutSessionId: "cs_provider_live",
      }),
    ).toBe(true);
    expect(db.intents.has("org-complete")).toBe(false);
    expect(replica.getBillingCheckoutIntent("org-complete")).toBeNull();

    const newer = makeIntent("org-complete-time", "cs_newer", {
      updatedAt: "2026-12-28T19:00:00.000Z",
      createdAt: "2026-12-28T19:00:00.000Z",
    });
    db.intents.set(newer.orgId, intentRow(newer));
    replica.saveBillingCheckoutIntent(newer);
    expect(
      await replica.completeBillingCheckoutIntent("org-complete-time", {
        notAfter: "2026-12-28T18:30:00.000Z",
      }),
    ).toBe(false);
    expect(db.intents.has("org-complete-time")).toBe(true);
    expect(
      await replica.completeBillingCheckoutIntent("org-complete-time", {
        notAfter: "2026-12-28T19:30:00.000Z",
      }),
    ).toBe(true);
    expect(db.intents.has("org-complete-time")).toBe(false);
  });

  it("fails closed in production when no durable checkout store is configured", async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const replica = new TenantStore();
      replica.saveBillingCheckoutIntent(makeIntent("org-prod-local", "cs_local_cached"));
      await expect(
        replica.claimBillingCheckoutIntent(
          makeIntent("org-prod-local", "cs_production_claim"),
          REUSE_AFTER,
        ),
      ).rejects.toBeInstanceOf(BillingCheckoutPersistenceError);
      expect(replica.getBillingCheckoutIntent("org-prod-local")?.checkoutSessionId).toBe(
        "cs_local_cached",
      );
    } finally {
      process.env.NODE_ENV = previous;
    }
  });

  it("defers checkout completion and restores the intent when its webhook transition rolls back", () => {
    const replica = new TenantStore({
      pool: new SharedIntentDatabase() as unknown as TenantPersistencePool,
    });
    const live = makeIntent("org-deferred", "cs_deferred", {
      providerSessionId: "cs_deferred_provider",
    });
    replica.saveBillingCheckoutIntent(live);

    const completion = replica.beginBillingCheckoutIntentCompletion("org-deferred", {
      expectedCheckoutSessionId: "cs_deferred_provider",
    });
    expect(replica.getBillingCheckoutIntent("org-deferred")).toBeNull();
    expect(completion.previousIntent?.checkoutSessionId).toBe("cs_deferred");

    replica.rollbackBillingTransition({
      orgId: "org-deferred",
      previousSubscription: null,
      previousOrgPlan: null,
      auditEntryId: null,
      checkoutIntentCompletion: completion,
    });
    expect(replica.getBillingCheckoutIntent("org-deferred")).toEqual(live);
  });

  it("does not remove a local intent whose id does not match the completion fence", () => {
    const replica = new TenantStore({
      pool: new SharedIntentDatabase() as unknown as TenantPersistencePool,
    });
    const live = makeIntent("org-stale-fence", "cs_still_current");
    replica.saveBillingCheckoutIntent(live);

    const completion = replica.beginBillingCheckoutIntentCompletion("org-stale-fence", {
      expectedCheckoutSessionId: "cs_old_provider",
    });
    expect(completion.previousIntent).toBeNull();
    expect(replica.getBillingCheckoutIntent("org-stale-fence")).toEqual(live);
  });
});
