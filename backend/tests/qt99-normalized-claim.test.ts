import { describe, expect, it } from "vitest";

import {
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
      return result([{ reg: "billing_checkout_intents" }]);
    }
    if (sql.includes("pg_advisory_xact_lock")) {
      this.releaseLock = await this.db.acquireLock();
      return result();
    }
    if (sql.includes("set_config")) return result();
    if (/FROM billing_checkout_intents WHERE org_id/i.test(sql)) {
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
});
