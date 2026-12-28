import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";

const PASS = ["Strong", "Passw0rd", "!"].join("");
const ENV_KEYS = [
  "NODE_ENV",
  "QTRUST_SERVERLESS",
  "QTRUST_STANDALONE",
  "QTRUST_RATE_LIMIT_MAX",
  "QTRUST_REDIS_URL",
  "REDIS_URL",
  "QTRUST_MAX_TENANT_API_KEYS",
] as const;
const original = new Map<string, string | undefined>(ENV_KEYS.map((key) => [key, process.env[key]]));

process.env.NODE_ENV = "test";
process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";
delete process.env.QTRUST_REDIS_URL;
delete process.env.REDIS_URL;
delete process.env.QTRUST_MAX_TENANT_API_KEYS;

const { buildServer } = await import("../src/server.js");
const { tenantStore } = await import("../src/services/tenant-store.js");

describe("QT-72 tenant API-key scopes, expiry and quotas", () => {
  let server: FastifyInstance;
  let seq = 0;

  beforeAll(async () => {
    server = await buildServer();
    await server.ready();
  });

  afterAll(async () => {
    await server.close();
    tenantStore.reset();
    for (const key of ENV_KEYS) {
      const value = original.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  beforeEach(() => {
    tenantStore.reset();
  });

  afterEach(() => {
    const value = original.get("QTRUST_MAX_TENANT_API_KEYS");
    if (value === undefined) delete process.env.QTRUST_MAX_TENANT_API_KEYS;
    else process.env.QTRUST_MAX_TENANT_API_KEYS = value;
  });

  async function onboard() {
    seq += 1;
    const res = await server.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: `QT72 Co ${seq}`,
        ownerEmail: `qt72-owner-${seq}@keys.example`,
        ownerName: "QT72 Owner",
        password: PASS,
      },
    });
    expect(res.statusCode).toBe(201);
    return res.json() as {
      accessToken: string;
      organization: { id: string };
    };
  }

  async function createKey(ownerToken: string, payload: Record<string, unknown>) {
    return server.inject({
      method: "POST",
      url: "/v1/enterprise/api-keys",
      headers: { authorization: `Bearer ${ownerToken}` },
      payload,
    });
  }

  async function scanSnippet(key: string) {
    return server.inject({
      method: "POST",
      url: "/v1/scan/snippet",
      headers: { "x-api-key": key },
      payload: { code: "const key = crypto.generateKeyPairSync('rsa');" },
    });
  }

  it("validates the scope allowlist and expiry at creation, with consistent defaults", async () => {
    const owner = await onboard();

    const invalid = await createKey(owner.accessToken, {
      name: "bad scope",
      scopes: ["totally:unknown"],
    });
    expect(invalid.statusCode).toBe(400);
    expect(invalid.json()).toMatchObject({ code: "invalid_scope" });

    const past = await createKey(owner.accessToken, {
      name: "past expiry",
      scopes: ["scan:write"],
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    expect(past.statusCode).toBe(400);
    expect(past.json()).toMatchObject({ code: "invalid_expires_at" });

    const created = await createKey(owner.accessToken, { name: "default key" });
    expect(created.statusCode).toBe(201);
    expect(created.json().apiKey.scopes).toEqual(["scan:write", "projects:read"]);
    expect(created.json().apiKey.expiresAt).toBeNull();
    expect(created.json().apiKey.lastUsedAt).toBeNull();
  });

  it("enforces scan:write for tenant keys and leaves scoped-out keys refused", async () => {
    const owner = await onboard();
    const readKey = await createKey(owner.accessToken, {
      name: "read only",
      scopes: ["projects:read"],
    });
    expect(readKey.statusCode).toBe(201);
    const readPlaintext = readKey.json().plaintextKey as string;

    const denied = await scanSnippet(readPlaintext);
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toMatchObject({
      code: "insufficient_scope",
      required_scope: "scan:write",
    });
    expect(tenantStore.getMonthlyUsage(owner.organization.id).scans).toBe(0);

    const writeKey = await createKey(owner.accessToken, {
      name: "scan key",
      scopes: ["scan:write"],
    });
    expect(writeKey.statusCode).toBe(201);
    const allowed = await scanSnippet(writeKey.json().plaintextKey as string);
    expect(allowed.statusCode).toBe(200);
    expect(tenantStore.getMonthlyUsage(owner.organization.id).scans).toBe(1);
  });

  it("rejects expired keys and records lastUsedAt on successful use", async () => {
    const owner = await onboard();
    const created = await createKey(owner.accessToken, {
      name: "used key",
      scopes: ["scan:write"],
    });
    expect(created.statusCode).toBe(201);
    const keyId = created.json().apiKey.id as string;
    const plaintext = created.json().plaintextKey as string;
    expect((await scanSnippet(plaintext)).statusCode).toBe(200);

    const list = await server.inject({
      method: "GET",
      url: "/v1/enterprise/api-keys",
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    expect(list.statusCode).toBe(200);
    const listed = (list.json().apiKeys as Array<{ id: string; lastUsedAt: string | null }>).find(
      (k) => k.id === keyId,
    );
    expect(listed?.lastUsedAt).toBeTruthy();

    const expired = tenantStore.createTenantApiKey({
      orgId: owner.organization.id,
      name: "expired",
      scopes: ["scan:write"],
      createdBy: "qt72-test",
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    const expiredRes = await scanSnippet(expired.plaintextKey);
    expect(expiredRes.statusCode).toBe(401);
    expect(expiredRes.json()).toMatchObject({ code: "api_key_expired" });

    const future = tenantStore.createTenantApiKey({
      orgId: owner.organization.id,
      name: "future",
      scopes: ["scan:write"],
      createdBy: "qt72-test",
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    expect((await scanSnippet(future.plaintextKey)).statusCode).toBe(200);
  });

  it("enforces the per-org active-key quota without blocking another organisation", async () => {
    process.env.QTRUST_MAX_TENANT_API_KEYS = "2";
    const owner = await onboard();
    const first = await createKey(owner.accessToken, { name: "key 1", scopes: ["scan:write"] });
    const second = await createKey(owner.accessToken, { name: "key 2", scopes: ["scan:write"] });
    expect(first.statusCode).toBe(201);
    expect(second.statusCode).toBe(201);

    const third = await createKey(owner.accessToken, { name: "key 3", scopes: ["scan:write"] });
    expect(third.statusCode).toBe(409);
    expect(third.json()).toMatchObject({ code: "api_key_limit_reached" });

    const revoked = await server.inject({
      method: "DELETE",
      url: `/v1/enterprise/api-keys/${first.json().apiKey.id}`,
      headers: { authorization: `Bearer ${owner.accessToken}` },
    });
    expect(revoked.statusCode).toBe(200);
    const replacement = await createKey(owner.accessToken, { name: "key 3", scopes: ["scan:write"] });
    expect(replacement.statusCode).toBe(201);

    const otherOwner = await onboard();
    const otherKey = await createKey(otherOwner.accessToken, { name: "other", scopes: ["scan:write"] });
    expect(otherKey.statusCode).toBe(201);
  });

  it("keeps legacy keys with default scopes and no expiry/lastUsedAt working", async () => {
    const owner = await onboard();
    const { record, plaintextKey } = tenantStore.createTenantApiKey({
      orgId: owner.organization.id,
      name: "legacy",
      scopes: [],
      createdBy: "legacy",
    });
    expect(record.scopes).toEqual(["scan:write", "projects:read"]);
    delete record.expiresAt;
    delete record.lastUsedAt;
    expect((await scanSnippet(plaintextKey)).statusCode).toBe(200);
  });
});
