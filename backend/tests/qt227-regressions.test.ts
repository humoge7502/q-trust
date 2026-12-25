import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { createHash } from "node:crypto";
import { TenantStore, tenantStore } from "../src/services/tenant-store.js";

process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";

const PASS = "Test" + "-" + "Passw0rd!";

describe("QT-53 — audit hash chain survives a JSONB round trip", () => {
  it("verifies after metadata keys come back in a different order", () => {
    const store = new TenantStore();
    const org = store.createOrganization("Canon Co", "free");

    // Multi-key metadata whose insertion order differs from sorted order —
    // exactly what JSONB reorders on the way back out.
    store.appendAuditLog({
      orgId: org.id,
      actorUserId: null,
      actorEmail: "owner@canon.example",
      action: "org.member_added",
      resourceType: "membership",
      resourceId: "m-1",
      metadata: { role: "admin", memberEmail: "invitee@canon.example" },
    });
    store.appendAuditLog({
      orgId: org.id,
      actorUserId: null,
      actorEmail: "owner@canon.example",
      action: "project.created",
      resourceType: "project",
      resourceId: "p-1",
      metadata: { name: "Core", environment: "production", crqcHorizonYears: 8 },
    });

    expect(store.getAuditLogs(org.id).chainVerified).toBe(true);

    // Reorder every metadata object the way JSONB does (shortest key first,
    // then byte order) to simulate the Postgres round trip.
    const snapshot = JSON.parse(JSON.stringify(store.exportState()));
    const reorder = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(reorder);
      if (value && typeof value === "object") {
        const source = value as Record<string, unknown>;
        const keys = Object.keys(source).sort((a, b) =>
          a.length !== b.length ? a.length - b.length : a < b ? -1 : a > b ? 1 : 0,
        );
        const out: Record<string, unknown> = {};
        for (const k of keys) out[k] = reorder(source[k]);
        return out;
      }
      return value;
    };
    for (const orgId of Object.keys(snapshot.auditLogsByOrg)) {
      snapshot.auditLogsByOrg[orgId] = reorder(snapshot.auditLogsByOrg[orgId]);
    }

    const revived = new TenantStore();
    revived.importState(snapshot);
    expect(revived.getAuditLogs(org.id).chainVerified).toBe(true);
  });

  it("still detects genuine tampering after the round trip", () => {
    const store = new TenantStore();
    const org = store.createOrganization("Tamper Co", "free");
    store.appendAuditLog({
      orgId: org.id,
      actorUserId: null,
      actorEmail: "owner@tamper.example",
      action: "org.member_added",
      resourceType: "membership",
      resourceId: "m-1",
      metadata: { role: "admin", memberEmail: "a@tamper.example" },
    });
    const snapshot = JSON.parse(JSON.stringify(store.exportState()));
    snapshot.auditLogsByOrg[org.id][0].metadata.role = "owner";

    const revived = new TenantStore();
    revived.importState(snapshot);
    expect(revived.getAuditLogs(org.id).chainVerified).toBe(false);
  });

  it("accepts the pre-canonical digest so upgrades raise no false alarm", () => {
    const store = new TenantStore();
    const org = store.createOrganization("Legacy Co", "free");
    store.appendAuditLog({
      orgId: org.id,
      actorUserId: null,
      actorEmail: "owner@legacy.example",
      action: "org.member_added",
      resourceType: "membership",
      resourceId: "m-1",
      // Insertion order (role first) differs from sorted order, so the legacy
      // insertion-order digest is genuinely different from the canonical one.
      metadata: { role: "admin", memberEmail: "a@legacy.example" },
    });

    const snapshot = JSON.parse(JSON.stringify(store.exportState()));
    const chain = snapshot.auditLogsByOrg[org.id];

    // Rebuild the chain the way the pre-QT-53 code hashed it.
    let prevHash = "GENESIS";
    for (const e of chain) {
      const legacy = createHash("sha256")
        .update(
          JSON.stringify({
            orgId: e.orgId,
            actorEmail: e.actorEmail,
            action: e.action,
            resourceType: e.resourceType,
            resourceId: e.resourceId,
            metadata: e.metadata,
            prevHash,
            createdAt: e.createdAt,
          }),
        )
        .digest("hex");
      e.prevHash = prevHash;
      e.entryHash = legacy;
      prevHash = legacy;
    }

    const revived = new TenantStore();
    revived.importState(snapshot);
    expect(revived.getAuditLogs(org.id).chainVerified).toBe(true);
  });
});

describe("QT-49/QT-51 — enterprise tenant isolation over HTTP", () => {
  let server: FastifyInstance;

  beforeAll(async () => {
    const { buildServer } = await import("../src/server.js");
    server = await buildServer();
    await server.ready();
  });

  afterAll(async () => {
    await server.close();
  });

  const register = async (name: string, email: string) => {
    const res = await server.inject({
      method: "POST",
      url: "/v1/enterprise/auth/register",
      payload: { organizationName: name, email, fullName: "Owner", password: PASS },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json() as { accessToken: string; organization: { id: string } };
    // Seat/project quotas are not what these tests are about; lift them so a
    // 402 can never mask the authorisation behaviour under test.
    tenantStore.upsertSubscription(body.organization.id, { planTier: "enterprise" });
    return { accessToken: body.accessToken, orgId: body.organization.id };
  };

  it("QT-51: a client-supplied orgId cannot move a project into another tenant", async () => {
    const victim = await register("Victim Co", "owner@victim.example");
    const attacker = await register("Attacker Co", "owner@attacker.example");

    const res = await server.inject({
      method: "POST",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${attacker.accessToken}` },
      payload: { name: "Planted", orgId: victim.orgId, description: "planted" },
    });
    expect(res.statusCode).toBe(201);
    const created = res.json().project as { orgId: string };
    expect(created.orgId).toBe(attacker.orgId);
    expect(created.orgId).not.toBe(victim.orgId);

    const victimList = await server.inject({
      method: "GET",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${victim.accessToken}` },
    });
    expect(victimList.statusCode).toBe(200);
    const names = (victimList.json().projects as Array<{ name: string }>).map((p) => p.name);
    expect(names).not.toContain("Planted");
  });

  it("QT-49: adding an existing member does not silently overwrite their role", async () => {
    const owner = await register("Member Co", "owner@member.example");

    const first = await server.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers: { authorization: `Bearer ${owner.accessToken}` },
      payload: {
        email: "analyst@member.example",
        fullName: "Analyst",
        password: PASS,
        role: "analyst",
      },
    });
    expect(first.statusCode).toBe(201);
    const membershipId = first.json().membership.id as string;

    const second = await server.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers: { authorization: `Bearer ${owner.accessToken}` },
      payload: {
        email: "analyst@member.example",
        fullName: "Analyst",
        password: PASS,
        role: "owner",
      },
    });
    expect(second.statusCode).toBe(409);
    expect(second.json().code).toBe("membership_exists");

    const listed = await server.inject({
      method: "GET",
      url: "/v1/enterprise/org/members",
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    const members = listed.json().members as Array<{ membershipId: string; role: string }>;
    expect(members.find((m) => m.membershipId === membershipId)?.role).toBe("analyst");
  });

  it("QT-49: the last owner cannot be demoted through the member-add path", async () => {
    const owner = await register("Last Owner Co", "owner@lastowner.example");
    const created = await server.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers: { authorization: `Bearer ${owner.accessToken}` },
      payload: {
        email: "second@lastowner.example",
        fullName: "Second",
        password: PASS,
        role: "admin",
      },
    });
    expect(created.statusCode).toBe(201);

    // Re-adding the sole owner's own email must not rewrite their role.
    const res = await server.inject({
      method: "POST",
      url: "/v1/enterprise/org/members",
      headers: { authorization: `Bearer ${owner.accessToken}` },
      payload: {
        email: "owner@lastowner.example",
        fullName: "Owner",
        password: PASS,
        role: "viewer",
      },
    });
    expect(res.statusCode).toBe(409);

    const members = (
      await server.inject({
        method: "GET",
        url: "/v1/enterprise/org/members",
        headers: { authorization: `Bearer ${owner.accessToken}` },
      })
    ).json().members as Array<{ email: string; role: string }>;
    expect(members.find((m) => m.email === "owner@lastowner.example")?.role).toBe("owner");
  });
});

describe("QT-50 — a session dies when its issuing key is rotated out", () => {
  let server: FastifyInstance;
  const KEY_A = "key-" + "A".repeat(40);
  const KEY_B = "key-" + "B".repeat(40);

  beforeAll(async () => {
    process.env.QTRUST_API_KEYS = KEY_A;
    const { buildServer } = await import("../src/server.js");
    server = await buildServer();
    await server.ready();
  });

  afterAll(async () => {
    delete process.env.QTRUST_API_KEYS;
    await server.close();
  });

  it("rejects a minted session once its key is no longer configured", async () => {
    const minted = await server.inject({
      method: "POST",
      url: "/v1/auth/session",
      headers: { "x-api-key": KEY_A },
    });
    expect(minted.statusCode).toBe(200);
    const token = minted.json().sessionToken as string;
    expect(token).toBeTruthy();

    // The session is honoured while its issuing key is still configured.
    // /v1/auth/session/revoke is gated by requireApiKey (session tokens are
    // accepted there); revoke-all is gated by requireStaticApiKey and would
    // refuse a session by design.
    const before = await server.inject({
      method: "POST",
      url: "/v1/auth/session/revoke",
      headers: { "x-api-key": token },
    });
    expect(before.statusCode).toBe(200);

    // Rotate the key out. The session must die immediately rather than
    // surviving to the 24 h absolute cap via an org-existence fallback.
    process.env.QTRUST_API_KEYS = KEY_B;
    const after = await server.inject({
      method: "POST",
      url: "/v1/auth/session/revoke",
      headers: { "x-api-key": token },
    });
    expect(after.statusCode).toBe(401);
  });
});
