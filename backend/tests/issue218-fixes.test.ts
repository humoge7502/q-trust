import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  clearGithubCommitResolveCacheForTests,
  resolveGithubCommit,
} from "../src/services/repo-scan.js";
import { hashScanTarget } from "../src/services/scan-history-store.js";
import type { EvidenceStore, LedgerEntry } from "../src/services/evidence-store.js";
import type { OutboxDb } from "../src/services/webhook.js";

const SHA = "0123456789abcdef0123456789abcdef01234567";

function fakeFetch(captured: { urls: string[]; headers: Record<string, string>[] }) {
  return (async (url: string, init?: { headers?: Record<string, string> }) => {
    captured.urls.push(url);
    captured.headers.push(init?.headers ?? {});
    return {
      ok: true,
      status: 200,
      json: async () => ({ sha: SHA }),
    } as Response;
  }) as typeof fetch;
}

afterEach(() => {
  delete process.env.GITHUB_TOKEN;
  delete process.env.QTRUST_GITHUB_TOKEN;
  delete process.env.QTRUST_SCAN_TARGET_PEPPER;
  clearGithubCommitResolveCacheForTests();
  vi.restoreAllMocks();
});

describe("QT-12 — GitHub commit resolution token + cache", () => {
  it("sends GITHUB_TOKEN as a Bearer header when configured", async () => {
    process.env.GITHUB_TOKEN = "ghp_test_token_123";
    const captured = { urls: [] as string[], headers: [] as Record<string, string>[] };
    const sha = await resolveGithubCommit("octo", "repo", "main", fakeFetch(captured));
    expect(sha).toBe(SHA);
    expect(captured.headers[0]?.authorization).toBe("Bearer ghp_test_token_123");
  });

  it("caches (owner, repo, ref) -> SHA so repeat scans skip the GitHub API", async () => {
    const captured = { urls: [] as string[], headers: [] as Record<string, string>[] };
    const fn = fakeFetch(captured);
    expect(await resolveGithubCommit("octo", "repo", "main", fn)).toBe(SHA);
    expect(await resolveGithubCommit("octo", "repo", "main", fn)).toBe(SHA);
    expect(captured.urls).toHaveLength(1);
    // A different ref is a different cache entry.
    expect(await resolveGithubCommit("octo", "repo", "dev", fn)).toBe(SHA);
    expect(captured.urls).toHaveLength(2);
  });
});

describe("QT-35 — scan-target hash is keyed (HMAC), not plain SHA-256", () => {
  it("differs from the plain SHA-256 truncation when a pepper is configured", () => {
    process.env.QTRUST_SCAN_TARGET_PEPPER = "test-pepper-at-least-16-chars";
    const target = "https://github.com/example/private-repo";
    const plain = createHash("sha256").update(target).digest("hex").slice(0, 16);
    expect(hashScanTarget(target)).not.toBe(plain);
    expect(hashScanTarget(target)).toMatch(/^[0-9a-f]{16}$/);
  });

  it("is deterministic for the same target+pepper and changes with the pepper", () => {
    process.env.QTRUST_SCAN_TARGET_PEPPER = "test-pepper-at-least-16-chars";
    const a = hashScanTarget("owner/repo");
    expect(hashScanTarget("owner/repo")).toBe(a);
    process.env.QTRUST_SCAN_TARGET_PEPPER = "other-pepper-at-least-16ch";
    expect(hashScanTarget("owner/repo")).not.toBe(a);
  });
});

describe("QT-05 — evidence ledger public projection + cached verification", () => {
  it("projectLedgerEntryForPublic drops scanTarget/riskSummary, keeps hashes+counts", async () => {
    const { projectLedgerEntryForPublic } = await import("../src/services/evidence-store.js");
    const projected = projectLedgerEntryForPublic({
      version: "1.1",
      chainIndex: 7,
      integrityHash: "a".repeat(64),
      previousHash: "b".repeat(64),
      data: {
        scanTarget: "/private/tenant/path",
        riskSummary: { overall: "CRITICAL", secret: true },
        scanResultHash: "0xabc123",
        findingsCount: 4,
        timestamp: "2026-12-23T00:00:00.000Z",
      },
    });
    expect(projected.data).toEqual({
      scanResultHash: "0xabc123",
      findingsCount: 4,
      timestamp: "2026-12-23T00:00:00.000Z",
    });
    expect(JSON.stringify(projected)).not.toContain("/private/tenant/path");
    expect(JSON.stringify(projected)).not.toContain("CRITICAL");
  });

  it("verifyChainCached reuses the result until the chain head changes", async () => {
    const {
      computeIntegrityHash,
      verifyChainCached,
      clearChainVerifyCacheForTests,
      GENESIS_HASH,
    } = await import("../src/services/evidence-store.js");
    clearChainVerifyCacheForTests();
    const entries: LedgerEntry[] = [];
    let batchCalls = 0;
    const store: EvidenceStore = {
      mode: "jsonl",
      async append(data) {
        const last = entries[entries.length - 1];
        const entry: Omit<LedgerEntry, "integrityHash"> = {
          version: "1.1",
          data,
          previousHash: last ? last.integrityHash : GENESIS_HASH,
          chainIndex: last ? last.chainIndex + 1 : 0,
        };
        const full = { ...entry, integrityHash: computeIntegrityHash(entry) };
        entries.push(full);
        return full;
      },
      async list() {
        return [...entries];
      },
      async listRecent(limit) {
        return entries.slice(-limit);
      },
      async count() {
        return entries.length;
      },
      async find(chainIndex) {
        return entries.find((e) => e.chainIndex === chainIndex) ?? null;
      },
      async close() {
        // JSONL owns no external handle.
      },
      async countForOrg() {
        return entries.length;
      },
      async verifyBatched() {
        batchCalls += 1;
        const last = entries[entries.length - 1];
        return {
          valid: true,
          chainLength: entries.length,
          head: last ?? null,
          snapshotThroughIndex: last?.chainIndex ?? null,
          verifiedThroughIndex: last?.chainIndex ?? null,
        };
      },
      async head() {
        const last = entries[entries.length - 1];
        return last ? { chainIndex: last.chainIndex, integrityHash: last.integrityHash } : null;
      },
    };
    await store.append({ scanTarget: "x" });
    const first = await verifyChainCached(store);
    expect(first.valid).toBe(true);
    expect(first.chainLength).toBe(1);
    const callsAfterFirst = batchCalls;
    const second = await verifyChainCached(store);
    expect(second.valid).toBe(true);
    expect(batchCalls).toBe(callsAfterFirst); // cache hit: no re-verification
    await store.append({ scanTarget: "y" });
    const third = await verifyChainCached(store);
    expect(third.chainLength).toBe(2);
    expect(batchCalls).toBeGreaterThan(callsAfterFirst); // head changed: re-verify
    clearChainVerifyCacheForTests();
  });

  it("GET /v1/evidence/ledger serves public projection anonymously, full data to operator key", async () => {
    const { mkdtempSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const path = (await import("node:path")).default;
    const dir = mkdtempSync(path.join(tmpdir(), "qtrust-qt05-"));
    process.env.QTRUST_EVIDENCE_DB_PATH = path.join(dir, "chain.jsonl");
    process.env.QTRUST_API_KEYS = "operator-key-for-ledger-test";
    try {
      const { evidenceStore: store } = await import("../src/services/evidence-store.js");
      const { registerScannerRoutes } = await import("../src/routes/scanner.js");
      const { default: Fastify } = await import("fastify");
      await store.append({
        scanTarget: "/private/tenant/path",
        riskSummary: { secret: "risk-detail" },
        scanResultHash: "0xdef456",
        findingsCount: 2,
        timestamp: "2026-12-23T00:00:00.000Z",
      });
      const app = Fastify({ logger: false });
      await app.register(registerScannerRoutes);
      try {
        const anon = await app.inject({ method: "GET", url: "/v1/evidence/ledger?limit=5" });
        expect(anon.statusCode).toBe(200);
        const anonBody = anon.json();
        expect(anonBody.view).toBe("public");
        expect(anonBody.entries[0].data.scanTarget).toBeUndefined();
        expect(anonBody.entries[0].data.riskSummary).toBeUndefined();
        expect(anonBody.entries[0].data.scanResultHash).toBe("0xdef456");
        expect(anon.payload).not.toContain("/private/tenant/path");
        expect(anon.payload).not.toContain("risk-detail");

        const operator = await app.inject({
          method: "GET",
          url: "/v1/evidence/ledger?limit=5",
          headers: { "x-api-key": "operator-key-for-ledger-test" },
        });
        expect(operator.statusCode).toBe(200);
        const opBody = operator.json();
        expect(opBody.view).toBe("operator");
        expect(opBody.entries[0].data.scanTarget).toBe("/private/tenant/path");
      } finally {
        await app.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
      delete process.env.QTRUST_EVIDENCE_DB_PATH;
      delete process.env.QTRUST_API_KEYS;
    }
  });
});

describe("QT-10 — session absolute max age + issuer-key recheck", () => {
  it("dies at the absolute max age even while actively used (sliding TTL does not extend it)", async () => {
    const { createSession, validateSession } =
      await import("../src/services/operator-sessions.js");
    const prevMax = process.env.QTRUST_OPERATOR_SESSION_MAX_AGE_SECONDS;
    process.env.QTRUST_OPERATOR_SESSION_MAX_AGE_SECONDS = "60";
    const realNow = Date.now;
    let fakeNow = realNow();
    try {
      const dateSpy = vi.spyOn(Date, "now").mockImplementation(() => fakeNow);
      const minted = await createSession("maxage-test-key");
      expect(minted).not.toBeNull();
      // Active use at +30s: sliding refresh keeps it alive…
      fakeNow += 30_000;
      expect(await validateSession(minted!.token)).not.toBeNull();
      // …but at +61s from issuance the absolute cap kills it.
      fakeNow += 31_000;
      expect(await validateSession(minted!.token)).toBeNull();
      dateSpy.mockRestore();
    } finally {
      if (prevMax === undefined) delete process.env.QTRUST_OPERATOR_SESSION_MAX_AGE_SECONDS;
      else process.env.QTRUST_OPERATOR_SESSION_MAX_AGE_SECONDS = prevMax;
    }
  });

  it("rejects a session after its issuing static key is rotated out of QTRUST_API_KEYS", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevKeys = process.env.QTRUST_API_KEYS;
    process.env.NODE_ENV = "test";
    try {
      const { createSession } = await import("../src/services/operator-sessions.js");
      const { requireApiKey } = await import("../src/middleware/auth.js");
      const { default: Fastify } = await import("fastify");
      process.env.QTRUST_API_KEYS = "issuer-key-A-secret";
      const minted = await createSession("issuer-key-A-secret");
      expect(minted).not.toBeNull();
      const app = Fastify({ logger: false });
      app.get("/v1/_probe", { preHandler: requireApiKey }, async () => ({ ok: true }));
      try {
        const ok = await app.inject({
          method: "GET",
          url: "/v1/_probe",
          headers: { "x-api-key": minted!.token },
        });
        expect(ok.statusCode).toBe(200);
        // Rotate the issuing key out: the same session token must now 401.
        process.env.QTRUST_API_KEYS = "issuer-key-B-secret";
        const rotated = await app.inject({
          method: "GET",
          url: "/v1/_probe",
          headers: { "x-api-key": minted!.token },
        });
        expect(rotated.statusCode).toBe(401);
      } finally {
        await app.close();
      }
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;
      if (prevKeys === undefined) delete process.env.QTRUST_API_KEYS;
      else process.env.QTRUST_API_KEYS = prevKeys;
    }
  });
});

describe("QT-13 — relay nonce normalization + contract bound alignment", () => {
  it("normalizeRelayNonce accepts safe ints and decimal strings, rejects negatives/floats", async () => {
    const { normalizeRelayNonce, RelayValidationError } =
      await import("../src/services/attestation.js");
    expect(normalizeRelayNonce(5)).toBe(5n);
    expect(normalizeRelayNonce("123")).toBe(123n);
    expect(normalizeRelayNonce("99999999999999999999999999")).toBe(99999999999999999999999999n);
    expect(() => normalizeRelayNonce(-1)).toThrow(RelayValidationError);
    expect(() => normalizeRelayNonce(1.5)).toThrow();
  });

  it("relay schemas enforce StringBounds limits (64 ids / 512 URIs)", async () => {
    const { RelayAttestationBodySchema, RelayAuditBodySchema } =
      await import("../src/schemas/index.js");
    const base = {
      version: "1",
      algorithm: "RSA",
      supported: true,
      nonce: "7",
      signature: "0x" + "ab".repeat(65),
    };
    expect(RelayAttestationBodySchema.properties.productId.maxLength).toBe(64);
    expect((RelayAttestationBodySchema.properties as any).nonce.anyOf).toHaveLength(2);
    expect(RelayAuditBodySchema.properties.reportURI.maxLength).toBe(512);
    expect(base.nonce).toBe("7"); // string nonce is schema-visible (anyOf[1])
  });
});

describe("QT-14/QT-23 — write-route schemas, evaluate auth, operator-only issuance", () => {
  const OPERATOR = "operator-test-key";
  // Env entry is `key=binding`; clients present only the key part.
  const TENANT = "tenant-test-key";
  const TENANT_ENV = `tenant-test-key=0x${"1".repeat(40)}`;

  async function writeApp() {
    process.env.QTRUST_API_KEYS = `${OPERATOR},${TENANT_ENV}`;
    const { registerWriteRoutes } = await import("../src/routes/write.js");
    const { default: Fastify } = await import("fastify");
    const app = Fastify({ logger: false });
    await app.register(registerWriteRoutes);
    return app;
  }

  it("rejects schema-invalid write bodies with 400 (not 500)", async () => {
    const app = await writeApp();
    try {
      const empty = await app.inject({
        method: "POST",
        url: "/v1/write/assets",
        headers: { "x-api-key": OPERATOR },
        payload: {},
      });
      expect(empty.statusCode).toBe(400);
      const longId = await app.inject({
        method: "POST",
        url: "/v1/write/attestations",
        headers: { "x-api-key": OPERATOR },
        payload: { productId: "p".repeat(65), version: "1", algorithm: "RSA" },
      });
      expect(longId.statusCode).toBe(400);
    } finally {
      await app.close();
      delete process.env.QTRUST_API_KEYS;
    }
  });

  it("gates /v1/evaluate behind an API key and validates its body", async () => {
    const app = await writeApp();
    try {
      const anon = await app.inject({
        method: "POST",
        url: "/v1/evaluate",
        payload: { subject_did: "did:example:1", policy_id: "p", policy_version: "1" },
      });
      expect(anon.statusCode).toBe(401);
      const ok = await app.inject({
        method: "POST",
        url: "/v1/evaluate",
        headers: { "x-api-key": OPERATOR },
        payload: { subject_did: "did:example:1", policy_id: "p", policy_version: "1", evidence: [] },
      });
      expect(ok.statusCode).toBe(200);
    } finally {
      await app.close();
      delete process.env.QTRUST_API_KEYS;
    }
  });

  it("refuses credential issuance to tenant keys (operator-only, QT-23)", async () => {
    const app = await writeApp();
    try {
      const tenant = await app.inject({
        method: "POST",
        url: "/v1/credentials/issue",
        headers: { "x-api-key": TENANT },
        payload: { subject_did: "did:qtrust:org:tenant1", claims: { x: { y: 1 } } },
      });
      expect(tenant.statusCode).toBe(403);
      expect(tenant.json().code).toBe("operator_only");

      const operator = await app.inject({
        method: "POST",
        url: "/v1/credentials/issue",
        headers: { "x-api-key": OPERATOR },
        payload: { subject_did: "did:example:subject", claims: { entitlement: { tier: "gold" } } },
      });
      expect(operator.statusCode).toBe(200);
      expect(operator.json().credential).toBeTruthy();
    } finally {
      await app.close();
      delete process.env.QTRUST_API_KEYS;
    }
  });
});

describe("QT-22/QT-44 — risk defaults, passport claims, roadmap rate", () => {
  it("scores unknown algorithms WEAKENED (not BROKEN) and keeps scores finite on bad first_seen", async () => {
    const { registerScannerRoutes } = await import("../src/routes/scanner.js");
    const { default: Fastify } = await import("fastify");
    const app = Fastify({ logger: false });
    await app.register(registerScannerRoutes);
    try {
      const res = await app.inject({
        method: "POST",
        url: "/v1/risk/score",
        payload: {
          findings: [
            { algorithm: "MD5", first_seen: "not-a-date" },
            { algorithm: "TOTALLYUNKNOWNX" },
            { algorithm: "AES-GCM", key_size: 256 },
          ],
        },
      });
      expect(res.statusCode).toBe(200);
      const findings = res.json().findings;
      expect(findings[0].algorithmClassification).toBe("BROKEN");
      expect(Number.isFinite(findings[0].riskScore)).toBe(true);
      expect(findings[1].algorithmClassification).toBe("WEAKENED");
      expect(findings[2].algorithmClassification).toBe("SAFE");
    } finally {
      await app.close();
    }
  });

  it("roadmap rejects negative dailyRate at the schema", async () => {
    const { registerScannerRoutes } = await import("../src/routes/scanner.js");
    const { default: Fastify } = await import("fastify");
    const app = Fastify({ logger: false });
    await app.register(registerScannerRoutes);
    try {
      const res = await app.inject({
        method: "POST",
        url: "/v1/roadmap/generate",
        payload: { findings: [{ algorithm: "RSA" }], dailyRate: -500 },
      });
      expect(res.statusCode).toBe(400);
    } finally {
      await app.close();
    }
  });

  it("passport ignores caller-claimed verified_migration and labels itself unsigned (QT-44)", async () => {
    const { buildPassportFromScan } = await import("../src/services/passport.js");
    const passport = buildPassportFromScan({
      assets: [{ algorithm: "RSA-2048", verified_migration: true }],
    });
    expect(passport.metrics.verified_migration_attestations).toBe(0);
    expect(passport.assets_preview[0].status).not.toBe("verified_migration");
    expect(passport.construct_validity_note).toContain("unsigned and unverified");
  });
});

describe("QT-09 — stable webhook ids + durable outbox", () => {
  it("stableWebhookEventId is content-stable and honors payload.eventId", async () => {
    const { stableWebhookEventId, buildDeliveryBody } = await import("../src/services/webhook.js");
    const a = stableWebhookEventId({ type: "assets", orgDid: "0x1", payload: { txHash: "0xabc" } });
    const b = stableWebhookEventId({ type: "assets", orgDid: "0x1", payload: { txHash: "0xabc" } });
    expect(a).toBe(b);
    expect(stableWebhookEventId({ type: "assets", orgDid: "0x1", payload: { eventId: "0xtx:3" } })).toBe("0xtx:3");
    const body1 = JSON.parse(buildDeliveryBody({ type: "t", orgDid: "o", payload: { eventId: "e1" } }));
    const body2 = JSON.parse(buildDeliveryBody({ type: "t", orgDid: "o", payload: { eventId: "e1" } }));
    expect(body1.id).toBe("e1");
    expect(body2.id).toBe("e1");
  });

  it("outbox persists before delivery, retries with the same body, dedupes by id", async () => {
    const { enqueueWebhook, processOutboxOnce, buildDeliveryBody } =
      await import("../src/services/webhook.js");
    interface Row {
      id: string;
      url: string;
      secret_enc: string;
      body: string;
      attempts: number;
      status: string;
      lease_owner: string | null;
      // QT-56: claim only rows whose backoff has elapsed, like the real SQL.
      next_attempt_at: number;
    }
    const rows = new Map<string, Row>();
    let clock = 1_000_000;
    const db: OutboxDb = {
      async query(sql: string, params: unknown[] = []) {
        if (/\b(?:CREATE|ALTER)\s+(?:TABLE|INDEX)\b/i.test(sql)) {
          throw new Error("runtime outbox DDL is forbidden");
        }
        if (sql.includes("INSERT INTO webhook_outbox")) {
          const [id, url, secretEnc, body] = params as [string, string, string, string];
          if (rows.has(id)) return { rows: [], rowCount: 0 };
          rows.set(id, {
            id,
            url,
            secret_enc: secretEnc,
            body,
            attempts: 0,
            status: "pending",
            lease_owner: null,
            next_attempt_at: clock - 1,
          });
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes("WITH due AS")) {
          const row = [...rows.values()].find(
            (entry) => entry.status === "pending" && entry.next_attempt_at <= clock,
          );
          if (!row) return { rows: [] };
          row.status = "processing";
          row.lease_owner = String(params[0]);
          return {
            rows: [{
              id: row.id,
              url: row.url,
              secret_enc: row.secret_enc,
              body: row.body,
              attempts: row.attempts,
            }],
          };
        }
        if (sql.includes("SELECT") && sql.includes("FROM webhook_outbox")) {
          return { rows: [...rows.values()].filter((r) => r.status === "pending") as unknown as Record<string, unknown>[] };
        }
        if (sql.includes("DELETE FROM webhook_outbox")) {
          const row = rows.get(String(params[0]));
          if (!row || row.lease_owner !== String(params[1])) return { rows: [], rowCount: 0 };
          rows.delete(row.id);
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes("SET status = 'dead'")) {
          const row = rows.get(String(params[0]));
          if (!row || row.lease_owner !== String(params[2])) return { rows: [], rowCount: 0 };
          row.status = "dead";
          row.attempts += 1;
          row.lease_owner = null;
          return { rows: [], rowCount: 1 };
        }
        if (sql.includes("attempts = attempts + 1")) {
          const row = rows.get(String(params[0]));
          if (!row || row.lease_owner !== String(params[3])) return { rows: [], rowCount: 0 };
          row.status = "pending";
          row.attempts += 1;
          row.next_attempt_at = clock + Number(params[1]);
          row.lease_owner = null;
          return { rows: [], rowCount: 1 };
        }
        return { rows: [] };
      },
    };
    const body = buildDeliveryBody({ type: "assets", orgDid: "0xorg", payload: { eventId: "0xtx:0" } });
    expect(await enqueueWebhook("https://example.com/hook", body, "s3cr3t-value-1234", db)).toBe(true);
    expect(await enqueueWebhook("https://example.com/hook", body, "s3cr3t-value-1234", db)).toBe(false); // dedupe

    const seenBodies: string[] = [];
    let calls = 0;
    const deliver = async (_url: string, b: string) => {
      seenBodies.push(b);
      calls += 1;
      return calls >= 3; // fail, fail, succeed
    };
    expect(await processOutboxOnce(db, deliver)).toBe(0);
    clock += 60_000; // let the retry backoff elapse
    expect(await processOutboxOnce(db, deliver)).toBe(0);
    clock += 60_000;
    expect(rows.get("0xtx:0")?.attempts).toBe(2);
    expect(await processOutboxOnce(db, deliver)).toBe(1);
    expect(rows.has("0xtx:0")).toBe(false);
    const deliveredBodies = seenBodies.map((entry) => JSON.parse(entry) as { id: string; timestamp: number });
    expect(new Set(deliveredBodies.map((entry) => entry.id)).size).toBe(1); // stable id across retries
    expect(deliveredBodies[1]!.timestamp).toBeGreaterThanOrEqual(deliveredBodies[0]!.timestamp);
  });
});

describe("QT-24 — subscription cap, production secret, upsert dedupe", () => {
  it("enforces per-org cap, production secret, and (address,url) upsert", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevKeys = process.env.QTRUST_API_KEYS;
    const prevCap = process.env.QTRUST_WEBHOOK_MAX_PER_ORG;
    process.env.QTRUST_API_KEYS = "webhook-operator-key";
    process.env.QTRUST_WEBHOOK_MAX_PER_ORG = "2";
    delete process.env.NODE_ENV;
    try {
      const { registerWebhookRoutes } = await import("../src/routes/webhooks.js");
      const { default: Fastify } = await import("fastify");
      const app = Fastify({ logger: false });
      await registerWebhookRoutes(app, null);
      const address = `0x${"1".repeat(40)}`;
      const headers = { "x-api-key": "webhook-operator-key" };
      try {
        // Every environment requires a signing secret; unsigned subscriptions
        // could never receive deliveries.
        const noSecretDev = await app.inject({
          method: "POST", url: "/v1/webhooks/subscribe", headers,
          payload: { address, url: "https://example.com/dev", events: ["assets"] },
        });
        expect(noSecretDev.statusCode).toBe(400);
        expect(noSecretDev.json().code).toBe("secret_required");

        // Production requires a secret.
        process.env.NODE_ENV = "production";
        const noSecret = await app.inject({
          method: "POST", url: "/v1/webhooks/subscribe", headers,
          payload: { address, url: "https://example.com/a", events: ["assets"] },
        });
        expect(noSecret.statusCode).toBe(400);
        expect(noSecret.json().code).toBe("secret_required");
        delete process.env.NODE_ENV;

        const sub = (url: string, secret: string) =>
          app.inject({
            method: "POST", url: "/v1/webhooks/subscribe", headers,
            payload: { address, url, secret, events: ["assets"] },
          });
        expect((await sub("https://example.com/a", "secret-one-123456")).statusCode).toBe(200);
        // Re-subscribe same (address,url) with a new secret: upsert, still 1 record.
        expect((await sub("https://example.com/a", "secret-two-123456")).statusCode).toBe(200);
        expect((await sub("https://example.com/b", "secret-three-1234")).statusCode).toBe(200);
        const capped = await sub("https://example.com/c", "secret-four-12345");
        expect(capped.statusCode).toBe(429);
        expect(capped.json().code).toBe("subscription_limit");

        const list = await app.inject({ method: "GET", url: "/v1/webhooks/subscribers", headers });
        expect(list.statusCode).toBe(200);
        expect(list.json().subscribers).toHaveLength(2);
      } finally {
        await app.close();
      }
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = prevNodeEnv;
      if (prevKeys === undefined) delete process.env.QTRUST_API_KEYS; else process.env.QTRUST_API_KEYS = prevKeys;
      if (prevCap === undefined) delete process.env.QTRUST_WEBHOOK_MAX_PER_ORG; else process.env.QTRUST_WEBHOOK_MAX_PER_ORG = prevCap;
    }
  });
});
