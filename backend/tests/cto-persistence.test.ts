import { describe, it, expect } from "vitest";
import { TenantStore } from "../src/services/tenant-store.js";

describe("F-06 — TenantStore snapshot export/import round-trip (durability logic)", () => {
  it("preserves org, user, membership, project, asset, audit chain, subscription and usage", () => {
    const a = new TenantStore();
    const org = a.createOrganization("Persistence Co", "free");
    const user = a.createUser({ email: "Owner@Persist.example", fullName: "Owner", passwordHash: "x" });
    a.addMembership(org.id, user.id, "owner");
    const project = a.createProject({
      orgId: org.id,
      name: "Core",
      description: "d",
      environment: "production",
      crqcHorizonYears: 8,
      createdBy: user.id,
    });
    const asset = a.createAsset({
      orgId: org.id,
      projectId: project.id,
      name: "TLS key",
      algorithm: "RSA-2048",
      keySize: 2048,
      criticality: "High",
      location: "edge",
      internetFacing: true,
      dataShelfLifeYears: 10,
      notes: "",
    });
    a.appendAuditLog({
      orgId: org.id,
      actorUserId: user.id,
      actorEmail: user.email,
      action: "test.action",
      resourceType: "asset",
      resourceId: asset.id,
      metadata: { n: 1 },
    });
    a.upsertSubscription(org.id, { planTier: "free", status: "active", billingCycle: "monthly" });
    a.recordUsage(org.id, "scans", 2);

    // Simulate process restart: serialize to JSON and load into a fresh store.
    const snapshot = JSON.parse(JSON.stringify(a.exportState()));
    const b = new TenantStore();
    b.importState(snapshot);

    expect(b.getOrganization(org.id)?.name).toBe("Persistence Co");
    expect(b.getUserByEmail("owner@persist.example")?.id).toBe(user.id);
    expect(b.getMembershipForUser(user.id)?.role).toBe("owner");
    expect(b.getProject(org.id, project.id)?.name).toBe("Core");
    expect(b.listAssets(org.id, project.id)).toHaveLength(1);
    expect(b.getSubscription(org.id)?.planTier).toBe("free");
    expect(b.getMonthlyUsage(org.id).scans).toBe(2);
    const logs = b.getAuditLogs(org.id);
    expect(logs.entries).toHaveLength(1);
    expect(logs.chainVerified).toBe(true);
  });

  it("refuses Postgres persistence under the test runner (D-01 isolation)", async () => {
    const store = new TenantStore();
    const prev = process.env.QTRUST_TENANT_PERSISTENCE;
    process.env.QTRUST_TENANT_PERSISTENCE = "1";
    try {
      const internal = store as unknown as { persistenceEnabled(): boolean };
      expect(internal.persistenceEnabled()).toBe(false);
      await expect(store.hydrateFromPostgres()).resolves.toBe(false);
      await expect(store.flush()).resolves.toBeUndefined();
    } finally {
      if (prev === undefined) delete process.env.QTRUST_TENANT_PERSISTENCE;
      else process.env.QTRUST_TENANT_PERSISTENCE = prev;
    }
  });
});
