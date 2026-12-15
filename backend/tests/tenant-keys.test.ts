import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";

/**
 * Tenant-scoped API keys (bare Fastify app + server.inject — no live server,
 * no Redis, no chain).
 *
 * An entry in QTRUST_API_KEYS written as `key=binding` is a tenant key: it
 * may act for its own organisation only. These tests pin that contract at
 * every route that takes an organisation or subject from the request, plus
 * the two ways a tenant key could otherwise widen: session minting and
 * webhook fan-out.
 */

// Capture the delivery resolver the webhook routes register, so fan-out
// scoping can be asserted without any network delivery.
const resolverCapture = vi.hoisted(() => ({
  resolver: null as
    | null
    | ((eventType: string, orgDid?: string) => Promise<Array<{ url: string; secret?: string }>>),
}));

vi.mock("../src/services/webhook.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/services/webhook.js")>();
  return {
    ...actual,
    setSubscriberResolver: (resolver: Parameters<typeof actual.setSubscriberResolver>[0]) => {
      resolverCapture.resolver = resolver;
      actual.setSubscriberResolver(resolver);
    },
  };
});

vi.mock("../src/services/certification.js", () => ({
  CertificationPolicyError: class CertificationPolicyError extends Error {},
  CertificationRefusedError: class CertificationRefusedError extends Error {},
  issueCertification: vi.fn(async (input: { org: string }) => ({ verdict: "CERTIFIED", org: input.org })),
  verifyCertificationBundle: vi.fn(),
  certificationPolicySummary: vi.fn(() => []),
  certificationIssuerIdentity: vi.fn(() => ({})),
}));

import { orgScopeViolation, parseOrgBinding, requireApiKey } from "../src/middleware/auth.js";
import { registerAuthRoutes } from "../src/routes/auth.js";
import { registerCertifyRoutes } from "../src/routes/certify.js";
import { registerWebhookRoutes } from "../src/routes/webhooks.js";
import { registerWriteRoutes } from "../src/routes/write.js";

const OPERATOR_KEY = "tenant-test-operator-key-9c1f4e07";
const TENANT_A_KEY = "tenant-test-a-key-5d2b8a13";
const TENANT_B_KEY = "tenant-test-b-key-7e3c9f24";
const TENANT_D_KEY = "tenant-test-d-key-2a6d1b58";
// Base64-shaped key with trailing padding: must stay a bare operator key.
// Built at runtime so the literal does not look like a credential to scanners.
const PADDED_KEY = Buffer.from("padded-key-for-test").toString("base64");
const ORG_A = "0x1111111111111111111111111111111111111111";
const ORG_B = "0x2222222222222222222222222222222222222222";
const DID_D = "did:web:tenant-d.example";

const KEYS = [
  OPERATOR_KEY,
  `${TENANT_A_KEY}=${ORG_A}`,
  `${TENANT_B_KEY}=${ORG_B}`,
  `${TENANT_D_KEY}=${DID_D}`,
  PADDED_KEY,
].join(", ");

async function appWith(
  register: (app: FastifyInstance) => void | Promise<void>,
  probe = false,
): Promise<FastifyInstance> {
  const { default: Fastify } = await import("fastify");
  const server = Fastify({ logger: false });
  if (probe) {
    // Returns what the gate resolved, so a test can assert the binding.
    server.get("/v1/_probe", { preHandler: requireApiKey }, async (request) => request.operatorAuth ?? null);
  }
  await server.register(register as never);
  await server.ready();
  return server;
}

const as = (key: string) => ({ "x-api-key": key });

async function mintSession(server: FastifyInstance, key: string): Promise<string> {
  const res = await server.inject({ method: "POST", url: "/v1/auth/session", headers: as(key) });
  expect(res.statusCode).toBe(200);
  return (res.json() as { sessionToken: string }).sessionToken;
}

describe("tenant-scoped API keys", () => {
  const originalEnv = process.env;

  beforeAll(() => {
    process.env.QTRUST_API_KEYS = KEYS;
  });

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.NODE_ENV = "test";
    process.env.QTRUST_API_KEYS = KEYS;
    // In-memory stores only: no Redis, no chain.
    delete process.env.QTRUST_REDIS_URL;
    delete process.env.REDIS_URL;
    resolverCapture.resolver = null;
  });

  afterEach(() => {
    process.env = originalEnv;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe("key parsing", () => {
    it("leaves a bare key unbound and reads a 0x or DID binding", async () => {
      const app = await appWith(() => {}, true);

      const operator = await app.inject({ method: "GET", url: "/v1/_probe", headers: as(OPERATOR_KEY) });
      expect(operator.statusCode).toBe(200);
      expect(operator.json()).toMatchObject({ type: "static" });
      expect(operator.json()).not.toHaveProperty("org");

      const tenantA = await app.inject({ method: "GET", url: "/v1/_probe", headers: as(TENANT_A_KEY) });
      expect(tenantA.json()).toMatchObject({ type: "static", org: { kind: "address", address: ORG_A } });

      const tenantD = await app.inject({ method: "GET", url: "/v1/_probe", headers: as(TENANT_D_KEY) });
      expect(tenantD.json()).toMatchObject({ type: "static", org: { kind: "did", did: DID_D } });

      const padded = await app.inject({ method: "GET", url: "/v1/_probe", headers: as(PADDED_KEY) });
      expect(padded.statusCode).toBe(200);
      expect(padded.json()).not.toHaveProperty("org");
    });

    it("refuses a key whose binding is malformed instead of treating it as an operator key", async () => {
      const app = await appWith(() => {}, true);
      process.env.QTRUST_API_KEYS = `${OPERATOR_KEY}, tenant-test-broken-key=oops=notanaddress`;
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      try {
        const broken = await app.inject({ method: "GET", url: "/v1/_probe", headers: as("tenant-test-broken-key=oops") });
        expect(broken.statusCode).toBe(401);
        // The rest of the configuration keeps working.
        const operator = await app.inject({ method: "GET", url: "/v1/_probe", headers: as(OPERATOR_KEY) });
        expect(operator.statusCode).toBe(200);
        // The warning names the count, never key material.
        expect(warn).toHaveBeenCalledWith(expect.stringContaining("1 entry ignored"));
        expect(warn.mock.calls.flat().join(" ")).not.toContain("tenant-test-broken-key");
      } finally {
        warn.mockRestore();
      }
    });

    it("stays open in pure-local dev with no keys configured", async () => {
      const app = await appWith(() => {}, true);
      process.env.QTRUST_API_KEYS = "";
      const res = await app.inject({ method: "GET", url: "/v1/_probe" });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toBeNull();
    });
  });

  describe("scope rules", () => {
    it("parses only 0x addresses and DIDs as bindings", () => {
      expect(parseOrgBinding(ORG_A.toUpperCase().replace("0X", "0x"))).toEqual({ kind: "address", address: ORG_A });
      expect(parseOrgBinding(`  ${DID_D}  `)).toEqual({ kind: "did", did: DID_D });
      expect(parseOrgBinding("0x1234")).toBeNull();
      expect(parseOrgBinding("tenant-d.example")).toBeNull();
      expect(parseOrgBinding("did:web:has space")).toBeNull();
      expect(parseOrgBinding(undefined)).toBeNull();
    });

    it("lets operator credentials through and judges tenant credentials by their binding", () => {
      expect(orgScopeViolation(undefined, { address: ORG_B })).toBeNull();
      expect(orgScopeViolation({}, { did: "did:web:anyone.example" })).toBeNull();

      const boundA = { org: { kind: "address", address: ORG_A } as const };
      expect(orgScopeViolation(boundA, { address: ORG_A.toUpperCase().replace("0X", "0x") })).toBeNull();
      expect(orgScopeViolation(boundA, { did: `did:ethr:84532:${ORG_A}` })).toBeNull();
      expect(orgScopeViolation(boundA, { did: `did:pkh:eip155:84532:${ORG_A}` })).toBeNull();
      expect(orgScopeViolation(boundA, { address: ORG_B })).toEqual(expect.any(String));
      // A DID of another method is not provably this organisation.
      expect(orgScopeViolation(boundA, { did: "did:web:tenant-a.example" })).toEqual(expect.any(String));
      // Nothing to compare: denied, never widened by omission.
      expect(orgScopeViolation(boundA, {})).toEqual(expect.any(String));

      const boundD = { org: { kind: "did", did: DID_D } as const };
      expect(orgScopeViolation(boundD, { did: DID_D })).toBeNull();
      expect(orgScopeViolation(boundD, { did: `${DID_D}:products:1` })).toBeNull();
      // A sibling host that merely shares a prefix is not nested under it.
      expect(orgScopeViolation(boundD, { did: "did:web:tenant-d.example.evil.test" })).toEqual(expect.any(String));
      expect(orgScopeViolation(boundD, { did: "did:web:tenant-e.example" })).toEqual(expect.any(String));

      // A did:ethr binding also covers its address in bare form.
      const boundE = { org: { kind: "did", did: `did:ethr:${ORG_A}` } as const };
      expect(orgScopeViolation(boundE, { address: ORG_A })).toBeNull();
      expect(orgScopeViolation(boundE, { address: ORG_B })).toEqual(expect.any(String));
    });
  });

  describe("sessions", () => {
    it("inherit the issuing key's binding, so a tenant token cannot reach another organisation", async () => {
      const app = await appWith(async (server) => {
        await server.register(registerAuthRoutes);
        await server.register(registerCertifyRoutes);
      }, true);

      const token = await mintSession(app, TENANT_A_KEY);
      const probe = await app.inject({ method: "GET", url: "/v1/_probe", headers: as(token) });
      expect(probe.json()).toMatchObject({ type: "session", org: { kind: "address", address: ORG_A } });

      const other = await app.inject({
        method: "POST",
        url: "/v1/certify",
        headers: as(token),
        payload: { org: ORG_B },
      });
      expect(other.statusCode).toBe(403);
      expect(other.json()).toMatchObject({ code: "org_scope_mismatch" });
    });
  });

  describe("POST /v1/certify", () => {
    it("certifies the key's own organisation and refuses another", async () => {
      const app = await appWith(registerCertifyRoutes);

      const own = await app.inject({ method: "POST", url: "/v1/certify", headers: as(TENANT_A_KEY), payload: { org: ORG_A } });
      expect(own.statusCode).toBe(200);
      expect(own.json()).toMatchObject({ org: ORG_A });

      const other = await app.inject({ method: "POST", url: "/v1/certify", headers: as(TENANT_A_KEY), payload: { org: ORG_B } });
      expect(other.statusCode).toBe(403);
      expect(other.json()).toMatchObject({ code: "org_scope_mismatch" });
      // The refusal carries no certification material.
      expect(other.json()).not.toHaveProperty("verdict");
    });

    it("still lets an operator key certify any organisation", async () => {
      const app = await appWith(registerCertifyRoutes);
      const res = await app.inject({ method: "POST", url: "/v1/certify", headers: as(OPERATOR_KEY), payload: { org: ORG_B } });
      expect(res.statusCode).toBe(200);
    });
  });

  describe("POST /v1/credentials/issue", () => {
    const issue = (app: FastifyInstance, key: string, subject: string) =>
      app.inject({
        method: "POST",
        url: "/v1/credentials/issue",
        headers: as(key),
        payload: { subject_did: subject, claims: { pqc: { ml_kem: true } } },
      });

    it("issues for a subject under the key's organisation only", async () => {
      const app = await appWith(registerWriteRoutes);

      expect((await issue(app, TENANT_A_KEY, `did:ethr:${ORG_A}`)).statusCode).toBe(200);
      expect((await issue(app, TENANT_A_KEY, `did:pkh:eip155:84532:${ORG_A}`)).statusCode).toBe(200);
      expect((await issue(app, TENANT_D_KEY, DID_D)).statusCode).toBe(200);
      expect((await issue(app, TENANT_D_KEY, `${DID_D}:products:1`)).statusCode).toBe(200);

      for (const [key, subject] of [
        [TENANT_A_KEY, `did:ethr:${ORG_B}`],
        [TENANT_A_KEY, "did:web:tenant-a.example"],
        [TENANT_D_KEY, "did:web:tenant-d.example.evil.test"],
        [TENANT_D_KEY, ORG_A],
      ] as const) {
        const res = await issue(app, key, subject);
        expect(res.statusCode, `${key} -> ${subject}`).toBe(403);
        expect(res.json()).toMatchObject({ code: "org_scope_mismatch" });
        expect(res.json()).not.toHaveProperty("credential");
      }
    });

    it("does not restrict an operator key", async () => {
      const app = await appWith(registerWriteRoutes);
      expect((await issue(app, OPERATOR_KEY, `did:ethr:${ORG_B}`)).statusCode).toBe(200);
    });
  });

  describe("relayer write routes", () => {
    it("refuse tenant keys because they act with the operator's own identity", async () => {
      const app = await appWith(registerWriteRoutes);
      for (const [url, payload] of [
        ["/v1/write/assets", {}],
        ["/v1/write/attestations", {}],
        ["/v1/write/migrations", {}],
      ] as const) {
        const tenant = await app.inject({ method: "POST", url, headers: as(TENANT_A_KEY), payload });
        expect(tenant.statusCode, url).toBe(403);
        expect(tenant.json()).toMatchObject({ code: "operator_only" });

        // The operator key clears the guard and reaches body validation.
        const operator = await app.inject({ method: "POST", url, headers: as(OPERATOR_KEY), payload });
        expect(operator.statusCode, url).toBe(400);
      }
    });
  });

  describe("webhooks", () => {
    const URL_A = "https://hooks.tenant-a.example/qtrust";
    const URL_B = "https://hooks.tenant-b.example/qtrust";

    async function subscribeBoth(): Promise<FastifyInstance> {
      const app = await appWith(async (server) => {
        await registerWebhookRoutes(server, null);
      });
      const a = await app.inject({ method: "POST", url: "/v1/webhooks/subscribe", headers: as(OPERATOR_KEY), payload: { address: ORG_A, url: URL_A } });
      expect(a.statusCode).toBe(200);
      const b = await app.inject({ method: "POST", url: "/v1/webhooks/subscribe", headers: as(OPERATOR_KEY), payload: { address: ORG_B, url: URL_B, events: ["asset.registered"] } });
      expect(b.statusCode).toBe(200);
      return app;
    }

    it("only lets a tenant key subscribe and unsubscribe for its own organisation", async () => {
      const app = await subscribeBoth();
      const cross = await app.inject({ method: "POST", url: "/v1/webhooks/subscribe", headers: as(TENANT_A_KEY), payload: { address: ORG_B, url: "https://evil.example/leak" } });
      expect(cross.statusCode).toBe(403);
      expect(cross.json()).toMatchObject({ code: "org_scope_mismatch" });

      const crossUnsub = await app.inject({ method: "POST", url: "/v1/webhooks/unsubscribe", headers: as(TENANT_A_KEY), payload: { address: ORG_B, url: URL_B } });
      expect(crossUnsub.statusCode).toBe(403);

      // The cross-tenant attempts changed nothing.
      const list = await app.inject({ method: "GET", url: "/v1/webhooks/subscribers", headers: as(OPERATOR_KEY) });
      const subscribers = (list.json() as { subscribers: Array<{ url: string }> }).subscribers;
      expect(subscribers.map((s) => s.url)).toEqual([URL_A, URL_B]);
    });

    it("lists only the caller's organisation to a tenant key", async () => {
      const app = await subscribeBoth();
      const a = await app.inject({ method: "GET", url: "/v1/webhooks/subscribers", headers: as(TENANT_A_KEY) });
      expect((a.json() as { subscribers: Array<{ url: string; address: string }> }).subscribers).toEqual([
        expect.objectContaining({ url: URL_A, address: ORG_A, events: ["*"] }),
      ]);
      // A DID binding with no EVM address has no address-form subscriptions.
      const d = await app.inject({ method: "GET", url: "/v1/webhooks/subscribers", headers: as(TENANT_D_KEY) });
      expect((d.json() as { subscribers: unknown[] }).subscribers).toEqual([]);
    });

    it("delivers an organisation's events only to that organisation's endpoints", async () => {
      await subscribeBoth();
      const resolver = resolverCapture.resolver;
      expect(resolver).toBeTypeOf("function");
      const urls = async (orgDid?: string) =>
        (await resolver!("asset.registered", orgDid)).map((s) => s.url).sort();

      expect(await urls(ORG_A)).toEqual([URL_A]);
      expect(await urls(ORG_B)).toEqual([URL_B]);
      // The organisation may arrive as a DID that embeds the address.
      expect(await urls(`did:ethr:84532:${ORG_B}`)).toEqual([URL_B]);
      // Events without an organisation address keep the broadcast behaviour.
      expect(await urls("did:web:platform.example")).toEqual([URL_A, URL_B]);
      expect(await urls(undefined)).toEqual([URL_A, URL_B]);
    });
  });
});
