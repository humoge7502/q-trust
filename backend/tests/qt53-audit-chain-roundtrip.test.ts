import { describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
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

  it("keeps verifying a chain written before hash versioning existed", () => {
    // A pre-fix entry was hashed with insertion-ordered metadata and has no
    // `hashVersion`. Re-canonicalizing it would change its digest and silently
    // invalidate history, so verification must select the original algorithm.
    const store = new TenantStore();
    const org = store.createOrganization("QT53 Legacy Corp");

    store.appendAuditLog({
      orgId: org.id,
      actorUserId: null,
      actorEmail: "owner@qt53.example",
      action: "project.created",
      resourceType: "project",
      resourceId: "proj-legacy",
      metadata: { severity: "info", category: "lifecycle" },
    });

    // Rewrite the persisted entry the way pre-versioning code stored it: no
    // hashVersion, and a digest computed over insertion order.
    const snapshot = JSON.parse(JSON.stringify(store.exportState())) as {
      auditLogsByOrg: Record<string, Array<Record<string, unknown>>>;
    };
    const legacyEntry = snapshot.auditLogsByOrg[org.id]![0]!;
    delete legacyEntry.hashVersion;
    // Audit-chain content digest (not a password hash); SHA-256 is required for chain compatibility.
    const legacyHash = createHash("sha256")
      .update(
        JSON.stringify({ // lgtm[js/insufficient-password-hash]
          orgId: legacyEntry.orgId,
          actorEmail: legacyEntry.actorEmail,
          action: legacyEntry.action,
          resourceType: legacyEntry.resourceType,
          resourceId: legacyEntry.resourceId,
          metadata: legacyEntry.metadata,
          prevHash: legacyEntry.prevHash,
          createdAt: legacyEntry.createdAt,
        }),
      )
      .digest("hex");
    legacyEntry.entryHash = legacyHash;

    const rehydrated = new TenantStore();
    rehydrated.importState(snapshot as unknown as TenantStoreSnapshot);

    expect(rehydrated.getAuditLogs(org.id).chainVerified).toBe(true);
  });

  it("verifies a mixed chain of legacy and versioned entries", () => {
    const store = new TenantStore();
    const org = store.createOrganization("QT53 Mixed Corp");

    // Entry 0: written by the current code (version 2).
    store.appendAuditLog({
      orgId: org.id,
      actorUserId: null,
      actorEmail: "owner@qt53.example",
      action: "project.created",
      resourceType: "project",
      resourceId: "proj-1",
      metadata: { severity: "info", category: "lifecycle" },
    });
    // Entry 1: written by the current code (version 2).
    store.appendAuditLog({
      orgId: org.id,
      actorUserId: null,
      actorEmail: "owner@qt53.example",
      action: "member.added",
      resourceType: "member",
      resourceId: "mem-1",
      metadata: { severity: "info", category: "lifecycle" },
    });

    // Downgrade entry 1 to a legacy entry, exactly as an un-upgraded row would
    // appear after the first post-deploy append.
    const snapshot = JSON.parse(JSON.stringify(store.exportState())) as {
      auditLogsByOrg: Record<string, Array<Record<string, unknown>>>;
    };
    const chain = snapshot.auditLogsByOrg[org.id]!;
    const legacy = chain[1]!;
    delete legacy.hashVersion;
    // Audit-chain content digest (not a password hash).
    legacy.entryHash = createHash("sha256")
      .update(
        JSON.stringify({ // lgtm[js/insufficient-password-hash]
          orgId: legacy.orgId,
          actorEmail: legacy.actorEmail,
          action: legacy.action,
          resourceType: legacy.resourceType,
          resourceId: legacy.resourceId,
          metadata: legacy.metadata,
          prevHash: legacy.prevHash,
          createdAt: legacy.createdAt,
        }),
      )
      .digest("hex");

    const rehydrated = new TenantStore();
    rehydrated.importState(snapshot as unknown as TenantStoreSnapshot);

    // Both algorithms coexist: the versioned head and the legacy tail verify.
    expect(rehydrated.getAuditLogs(org.id).chainVerified).toBe(true);
  });

  it("rejects an unknown hash version instead of treating every version >= 2 as v2", () => {
    const store = new TenantStore();
    const org = store.createOrganization("QT53 Unknown Version Corp");
    store.appendAuditLog({
      orgId: org.id,
      actorUserId: null,
      actorEmail: "owner@qt53.example",
      action: "project.created",
      resourceType: "project",
      resourceId: "proj-v3",
      metadata: { severity: "info", category: "lifecycle" },
    });
    const snapshot = JSON.parse(JSON.stringify(store.exportState())) as {
      auditLogsByOrg: Record<string, Array<Record<string, unknown>>>;
    };
    // Keeping the v2 digest but claiming version 3 must not pass as v2.
    snapshot.auditLogsByOrg[org.id]![0]!.hashVersion = 3;

    const rehydrated = new TenantStore();
    rehydrated.importState(snapshot as unknown as TenantStoreSnapshot);
    expect(rehydrated.getAuditLogs(org.id).chainVerified).toBe(false);
  });

  it("does not lose a __proto__ metadata key from the digest", () => {
    // With a plain `{}` accumulator, `out[key] = ...` for the own key
    // "__proto__" invokes the inherited setter instead of storing data, so the
    // field would silently vanish and two different payloads could hash equal.
    const store = new TenantStore();
    const org = store.createOrganization("QT53 Proto Corp");

    const base = {
      orgId: org.id,
      actorUserId: null,
      actorEmail: "owner@qt53.example",
      action: "project.created",
      resourceType: "project",
      resourceId: "proj-proto",
    };
    // Build metadata with "__proto__" as an own enumerable data property.
    const meta = JSON.parse('{"severity":"info","__proto__":"ALPHA"}') as Record<
      string,
      unknown
    >;
    store.appendAuditLog({ ...base, metadata: meta });

    const snapshot = JSON.parse(JSON.stringify(store.exportState())) as {
      auditLogsByOrg: Record<string, Array<Record<string, unknown>>>;
    };
    const entry = snapshot.auditLogsByOrg[org.id]![0]!;
    // Flip only the __proto__ field; the digest must change.
    const changed = JSON.parse(JSON.stringify(entry)) as Record<string, unknown>;
    changed.metadata = JSON.parse('{"severity":"info","__proto__":"BETA"}');
    changed.entryHash = entry.entryHash;

    const rehydrated = new TenantStore();
    rehydrated.importState({
      ...(snapshot as unknown as TenantStoreSnapshot),
    });
    expect(rehydrated.getAuditLogs(org.id).chainVerified).toBe(true);

    const tampered = new TenantStore();
    tampered.importState({
      ...(snapshot as unknown as TenantStoreSnapshot),
      auditLogsByOrg: { [org.id]: [changed] },
    } as unknown as TenantStoreSnapshot);
    expect(tampered.getAuditLogs(org.id).chainVerified).toBe(false);
  });
});
