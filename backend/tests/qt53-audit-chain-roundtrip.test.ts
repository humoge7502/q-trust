import { describe, expect, it } from "vitest";
import { TenantStore, type TenantStoreSnapshot } from "../src/services/tenant-store.js";

/**
 * QT-53 (High) — the audit hash chain must survive a Postgres round trip.
 *
 * `hashAuditEntry` feeds `metadata` through plain `JSON.stringify`. The chain
 * is persisted as `JSONB`, and JSONB **does not preserve object key order** —
 * it normalises to the storage format and returns keys in its own order. So an
 * entry written as `{ severity: "info", category: "kms_rotation" }` comes back
 * as `{ category: "kms_rotation", severity: "info" }`, stringifies differently,
 * hashes differently, and `getAuditLogs().chainVerified` flips to `false`.
 *
 * The failure is permanent and affects every organisation with audit history:
 * the monitoring endpoint reports `integrity_alert` forever, so a real tamper
 * would be indistinguishable from the false positive.
 *
 * This test simulates the round trip by recursively sorting object keys, which
 * is exactly the transformation JSONB applies to key order.
 */

/** Rebuild a value with object keys in sorted order — what JSONB returns. */
function jsonbNormalize<T>(value: T): T {
  if (Array.isArray(value)) return value.map(jsonbNormalize) as unknown as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = jsonbNormalize((value as Record<string, unknown>)[key]);
    }
    return out as unknown as T;
  }
  return value;
}

describe("QT-53 — audit chain survives key reordering in JSONB", () => {
  it("still verifies after metadata keys come back in a different order", () => {
    const store = new TenantStore();
    const org = store.createOrganization("QT53 Audit Corp");

    // Deliberately inserted with keys in non-alphabetical order.
    store.appendAuditLog({
      orgId: org.id,
      actorUserId: null,
      actorEmail: "owner@qt53.example",
      action: "kms.key_rotated",
      resourceType: "kms_key",
      resourceId: "key-1",
      metadata: {
        severity: "info",
        category: "kms_rotation",
        message: "KMS master key rotated",
      },
    });

    const before = store.getAuditLogs(org.id);
    expect(before.chainVerified).toBe(true);
    expect(before.totalEntries).toBe(1);

    // Simulate the Postgres round trip: export, normalise key order the way
    // JSONB does, then rehydrate into a fresh store.
    const snapshot = JSON.parse(JSON.stringify(store.exportState()));
    const rehydratedStore = new TenantStore();
    rehydratedStore.importState(jsonbNormalize(snapshot) as TenantStoreSnapshot);

    const after = rehydratedStore.getAuditLogs(org.id);
    expect(after.totalEntries).toBe(1);
    // The defect: this is false on unmodified main.
    expect(after.chainVerified).toBe(true);
  });

  it("still detects a genuine tamper after the round trip", () => {
    const store = new TenantStore();
    const org = store.createOrganization("QT53 Tamper Corp");

    for (const action of ["project.created", "member.added", "kms.key_rotated"]) {
      store.appendAuditLog({
        orgId: org.id,
        actorUserId: null,
        actorEmail: "owner@qt53.example",
        action,
        resourceType: "project",
        resourceId: `res-${action}`,
        metadata: { severity: "info", category: "lifecycle", note: action },
      });
    }

    const snapshot = JSON.parse(JSON.stringify(store.exportState()));
    const tampered = jsonbNormalize(snapshot) as {
      auditLogsByOrg: Record<string, Array<{ action: string }>>;
    };
    // Mutate a field the hash covers.
    tampered.auditLogsByOrg[org.id]![1]!.action = "member.removed";

    const rehydratedStore = new TenantStore();
    rehydratedStore.importState(tampered as unknown as TenantStoreSnapshot);

    expect(rehydratedStore.getAuditLogs(org.id).chainVerified).toBe(false);
  });
});
