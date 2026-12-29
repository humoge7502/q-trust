import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * D-13 — org-scoped programmatic access to the relay/write surface.
 *
 * Unbound operator keys keep passing with no orgDid (legacy behaviour).
 * Org-scoped credentials — env-bound tenant keys, stored tenant API keys,
 * and enterprise JWTs — may use /v1/write/* only when body.orgDid names
 * their own organisation, and /v1/relay/* when a declared orgDid matches.
 * Allow-paths are asserted on bare probe routes carrying the same
 * preHandlers so no chain RPC is touched; denial paths also run against
 * the real write routes (denied before any handler/chain work).
 */

import {
  requireApiKeyOrEnterprise,
  requireOptionalOrgScope,
  requireOrgScopedWrite,
} from "../src/middleware/auth.js";
import { registerWriteRoutes } from "../src/routes/write.js";
import { signAccessToken } from "../src/services/enterprise-auth.js";
import { tenantStore } from "../src/services/tenant-store.js";

const OPERATOR_KEY = "org13-operator-key-1a2b3c4d";
const TENANT_A_KEY = "org13-tenant-a-key-5e6f7a8b";
const ORG_A = "0x1111111111111111111111111111111111111111";
const ORG_B = "0x2222222222222222222222222222222222222222";
const KEYS = [OPERATOR_KEY, `${TENANT_A_KEY}=${ORG_A}`].join(", ");

async function probeApp(): Promise<FastifyInstance> {
  const { default: Fastify } = await import("fastify");
  const server = Fastify({ logger: false });
  server.post(
    "/v1/_write-probe",
    { preHandler: [requireApiKeyOrEnterprise, requireOrgScopedWrite] },
    async (request) => ({ ok: true, operatorAuth: request.operatorAuth ?? null }),
  );
  server.post(
    "/v1/_relay-probe",
    { preHandler: [requireApiKeyOrEnterprise, requireOptionalOrgScope] },
    async (request) => ({ ok: true, operatorAuth: request.operatorAuth ?? null }),
  );
  await server.ready();
  return server;
}

async function writeApp(): Promise<FastifyInstance> {
  const { default: Fastify } = await import("fastify");
  const server = Fastify({ logger: false });
  await server.register(registerWriteRoutes as never);
  await server.ready();
  return server;
}

const asKey = (key: string) => ({ "x-api-key": key });

/** The single user every D-13 JWT in this file belongs to. */
function ensureD13User(): string {
  const existing = tenantStore.getUserByEmail("owner@d13.example");
  if (existing) return existing.id;
  return tenantStore.createUser({
    email: "owner@d13.example",
    fullName: "D13 Owner",
    passwordHash: "not-a-real-hash",
  }).id;
}
const asJwt = (token: string) => ({ authorization: `Bearer ${token}` });

describe("D-13 org-scoped relay/write access", () => {
  const originalEnv = process.env;

  beforeAll(() => {
    process.env.QTRUST_API_KEYS = KEYS;
  });

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.NODE_ENV = "test";
    process.env.QTRUST_API_KEYS = KEYS;
    delete process.env.QTRUST_REDIS_URL;
    delete process.env.REDIS_URL;
    tenantStore.reset();
  });

  afterAll(() => {
    process.env = originalEnv;
    tenantStore.reset();
  });

  function mintJwt(orgId: string): string {
    // QT-52: the mixed gate revalidates membership on every request, so a
    // token is only meaningful for a user the store actually knows about.
    // Give `user-d13` a real organisation + membership instead of minting a
    // token for a phantom user, which is what a real login would produce.
    const userId = ensureD13User();
    if (!tenantStore.getOrganization(orgId)) {
      tenantStore.createOrganization(`D13 ${orgId}`, "free");
    }
    if (!tenantStore.getMembershipForUser(userId, orgId)) {
      tenantStore.addMembership(orgId, userId, "owner");
    }
    return signAccessToken({
      userId,
      email: "owner@d13.example",
      orgId,
      role: "owner",
      credentialVersion: tenantStore.getUserById(userId)?.credentialVersion,
    }).token;
  }

  it("lets an unbound operator key write with no orgDid (legacy behaviour)", async () => {
    const app = await probeApp();
    const res = await app.inject({ method: "POST", url: "/v1/_write-probe", headers: asKey(OPERATOR_KEY), payload: {} });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ ok: true, operatorAuth: { type: "static" } });
    await app.close();
  });

  it("refuses a tenant key that names no organisation", async () => {
    const app = await probeApp();
    const res = await app.inject({ method: "POST", url: "/v1/_write-probe", headers: asKey(TENANT_A_KEY), payload: {} });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: "org_scope_required" });
    await app.close();
  });

  it("lets a tenant key write for its own 0x org, refuses another org", async () => {
    const app = await probeApp();
    const own = await app.inject({
      method: "POST",
      url: "/v1/_write-probe",
      headers: asKey(TENANT_A_KEY),
      payload: { orgDid: ORG_A },
    });
    expect(own.statusCode).toBe(200);

    const other = await app.inject({
      method: "POST",
      url: "/v1/_write-probe",
      headers: asKey(TENANT_A_KEY),
      payload: { orgDid: ORG_B },
    });
    expect(other.statusCode).toBe(403);
    expect(other.json()).toMatchObject({ code: "org_scope_mismatch" });
    await app.close();
  });

  it("lets an enterprise JWT write for did:qtrust:org:<own id> only", async () => {
    const app = await probeApp();
    const token = mintJwt("org-d13-1");

    const own = await app.inject({
      method: "POST",
      url: "/v1/_write-probe",
      headers: asJwt(token),
      payload: { orgDid: "did:qtrust:org:org-d13-1" },
    });
    expect(own.statusCode).toBe(200);
    expect(own.json()).toMatchObject({
      ok: true,
      operatorAuth: { type: "tenant", org: { kind: "did", did: "did:qtrust:org:org-d13-1" } },
    });

    const other = await app.inject({
      method: "POST",
      url: "/v1/_write-probe",
      headers: asJwt(token),
      payload: { orgDid: "did:qtrust:org:org-d13-2" },
    });
    expect(other.statusCode).toBe(403);
    expect(other.json()).toMatchObject({ code: "org_scope_mismatch" });

    const missing = await app.inject({
      method: "POST",
      url: "/v1/_write-probe",
      headers: asJwt(token),
      payload: {},
    });
    expect(missing.statusCode).toBe(403);
    expect(missing.json()).toMatchObject({ code: "org_scope_required" });
    await app.close();
  });

  it("rejects requests with neither API key nor valid JWT", async () => {
    const app = await probeApp();
    const anon = await app.inject({ method: "POST", url: "/v1/_write-probe", payload: {} });
    expect(anon.statusCode).toBe(401);
    const garbage = await app.inject({
      method: "POST",
      url: "/v1/_write-probe",
      headers: asJwt("not-a-jwt"),
      payload: {},
    });
    expect(garbage.statusCode).toBe(401);
    await app.close();
  });

  it("relay probe: tenant JWT passes with no orgDid, declared other-org is refused", async () => {
    const app = await probeApp();
    const token = mintJwt("org-d13-9");

    const bare = await app.inject({ method: "POST", url: "/v1/_relay-probe", headers: asJwt(token), payload: {} });
    expect(bare.statusCode).toBe(200);

    const own = await app.inject({
      method: "POST",
      url: "/v1/_relay-probe",
      headers: asJwt(token),
      payload: { orgDid: "did:qtrust:org:org-d13-9" },
    });
    expect(own.statusCode).toBe(200);

    const other = await app.inject({
      method: "POST",
      url: "/v1/_relay-probe",
      headers: asJwt(token),
      payload: { orgDid: "did:qtrust:org:org-other" },
    });
    expect(other.statusCode).toBe(403);
    expect(other.json()).toMatchObject({ code: "org_scope_mismatch" });
    await app.close();
  });

  it("real write routes refuse org-scoped callers before any handler work", async () => {
    const app = await writeApp();
    const token = mintJwt("org-d13-real");

    const tenantNoOrg = await app.inject({
      method: "POST",
      url: "/v1/write/assets",
      headers: asKey(TENANT_A_KEY),
      payload: { cbomHash: `0x${"a".repeat(64)}` },
    });
    expect(tenantNoOrg.statusCode).toBe(403);
    expect(tenantNoOrg.json()).toMatchObject({ code: "org_scope_required" });

    const jwtWrongOrg = await app.inject({
      method: "POST",
      url: "/v1/write/assets",
      headers: asJwt(token),
      payload: { cbomHash: `0x${"a".repeat(64)}`, orgDid: ORG_B },
    });
    expect(jwtWrongOrg.statusCode).toBe(403);
    expect(jwtWrongOrg.json()).toMatchObject({ code: "org_scope_mismatch" });
    await app.close();
  });
});
