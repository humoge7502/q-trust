/**
 * S-1 regression tests (audit E-2): the same-origin API proxy must not
 * forward the admin key to privileged routes for anonymous callers.
 *
 * These tests drive the route handler directly (no network) and assert on the
 * status the proxy itself produces BEFORE any backend call is made.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const fetchMock = vi.fn();

vi.stubGlobal("fetch", fetchMock);

async function call(
  method: string,
  segments: string[],
  headers?: Record<string, string>,
): Promise<Response> {
  const route = await import("./route");
  // The route module exposes Next's HTTP-method exports; GET and POST share
  // the same underlying handler, so either covers the policy check.
  const handler = (route as Record<string, unknown>)[method] ?? route.GET;
  if (typeof handler !== "function") throw new Error(`no handler for ${method}`);
  const request = new Request(`http://localhost:3000/api/${segments.join("/")}`, {
    method,
    ...(headers ? { headers } : {}),
  });
  return (handler as (req: Request, ctx: { params: Promise<{ path: string[] }> }) => Promise<Response>)(
    request,
    { params: Promise.resolve({ path: segments }) },
  );
}

/** Headers the proxy actually sent upstream on the first backend call. */
function upstreamHeaders(): Headers {
  const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
  return new Headers(init?.headers);
}

/** Run `fn` with temporary environment overrides, always restoring after. */
async function withEnv(
  vars: Record<string, string | undefined>,
  fn: () => Promise<void>,
): Promise<void> {
  const previous = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    previous.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    await fn();
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

describe("S-1 proxy route allowlist", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
    process.env.QTRUST_API_KEY = "qtrust-fixture-server-value";
  });

  describe("public reads are proxied", () => {
    it.each([
      ["GET", ["v1", "health"]],
      ["GET", ["v1", "assets", "asset-1"]],
      ["GET", ["v1", "assets", "asset-1", "verify"]],
      // R1: GET /v1/plans/:did retired — intentionally NOT proxied (403).
      ["GET", ["v1", "orgs", "did:web:example", "summary"]],
      ["GET", ["v1", "orgs", "did:web:example", "assets"]],
      ["GET", ["v1", "vendors", "did:web:example", "attestations"]],
      ["GET", ["v1", "relay", "nonce", "did:web:example"]],
      ["GET", ["v1", "certify", "issuer"]],
      ["GET", ["health"]],
    ])("%s %s", async (method, segments) => {
      const res = await call(method, segments as string[]);
      expect(res.status).not.toBe(403);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });

  describe("stateless compute POSTs are proxied", () => {
    it.each([
      ["v1", "risk", "score"],
      ["v1", "risk", "summary"],
      ["v1", "credentials", "verify"],
      ["v1", "evidence", "verify"],
      ["v1", "roadmap", "generate"],
    ])("POST %j", async (...segments: string[]) => {
      const res = await call("POST", segments);
      expect(res.status).not.toBe(403);
    });

    // F1 (2026-12-12) and QT-81: scan/plans/gpu/evidence-create/assurance
    // compute and the AI/advice/compliance compute routes are
    // requireApiKey-gated at the backend, so they are operator routes now.
    // Anonymous callers get the machine-readable operator prompt; with a
    // caller credential the proxy forwards it (never the server key).
    it.each([
      ["POST", ["v1", "scan", "source"]],
      ["POST", ["v1", "scan", "manifests"]],
      ["POST", ["v1", "scan", "full"]],
      ["POST", ["v1", "scan", "repo"]],
      ["POST", ["v1", "scan", "snippet"]],
      ["POST", ["v1", "evidence", "create"]],
      ["POST", ["v1", "plans"]],
      ["POST", ["v1", "plan", "objective"]],
      ["POST", ["v1", "gpu", "side-channel", "analyze"]],
      ["POST", ["v1", "gpu", "rl", "plan"]],
      ["POST", ["v1", "gpu", "anomaly", "score"]],
      ["POST", ["v1", "assurance", "report"]],
      ["GET", ["v1", "gpu", "status"]],
      ["GET", ["v1", "gpu", "quantum", "estimate", "2048"]],
      ["GET", ["v1", "stats"]],
      ["POST", ["v1", "scan", "dependencies"]],
      ["POST", ["v1", "ai", "codebert", "classify"]],
      ["POST", ["v1", "ai", "dependencies", "analyze"]],
      ["POST", ["v1", "ai", "recommendations"]],
      ["POST", ["v1", "ai", "migrate", "assist"]],
      ["POST", ["v1", "advise"]],
      ["POST", ["v1", "compliance", "evaluate"]],
      ["POST", ["v1", "compliance", "full-report"]],
      // QT-14: /v1/evaluate is requireApiKey-gated on the backend now.
      ["POST", ["v1", "evaluate"]],
    ])("%s %j requires the caller's own key (never the server key)", async (method, segments) => {
      const anon = await call(method, segments as string[]);
      expect(anon.status).toBe(403);
      await expect(anon.json()).resolves.toMatchObject({ code: "operator_key_required" });
      expect(fetchMock).not.toHaveBeenCalled();

      const keyed = await call(method, segments as string[], {
        "x-qtrust-api-key": "qtrust-fixture-caller-value",
      });
      expect(keyed.status).not.toBe(403);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const sent = upstreamHeaders();
      expect(sent.get("x-api-key")).toBe("qtrust-fixture-caller-value");
      expect(sent.get("x-api-key")).not.toBe("qtrust-fixture-server-value");
    });
  });

  describe("privileged routes are denied before reaching the backend", () => {
    it.each([
      ["POST", ["v1", "relay", "attestation"]],
      ["POST", ["v1", "relay", "cbom"]],
      ["POST", ["v1", "relay", "audit"]],
      ["POST", ["v1", "relay", "migration"]],
      ["POST", ["v1", "write", "assets"]],
      ["POST", ["v1", "write", "attestations"]],
      ["POST", ["v1", "write", "migrations"]],
      ["POST", ["v1", "webhooks", "subscribe"]],
      ["POST", ["v1", "webhooks", "unsubscribe"]],
      ["POST", ["v1", "credentials", "issue"]],
    ])("%s %s", async (method, segments) => {
      const res = await call(method, segments as string[]);
      expect(res.status).toBe(403);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it.each([
      ["DELETE", ["v1", "assets", "asset-1"]],
      ["PUT", ["v1", "stats"]],
      ["POST", ["v1", "stats"]],
      // R1: retired planner lookup stays default-deny through the proxy.
      ["GET", ["v1", "plans", "did:web:example"]],
      // The session rules are POST-only: session introspection must stay
      // default-deny even if the backend grows a GET variant.
      ["GET", ["v1", "auth", "session"]],
    ])("%s %s (wrong method on allowed path)", async (method, segments) => {
      const res = await call(method, segments as string[]);
      expect(res.status).toBe(403);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe("tenant JWT routes forward Authorization without the server admin key", () => {
    it.each([
      ["GET", ["v1", "enterprise", "projects"]],
      ["POST", ["v1", "enterprise", "projects"]],
      ["POST", ["v1", "billing", "onboard"]],
      ["POST", ["v1", "billing", "checkout"]],
    ])("%s %j never receives the server-side admin key", async (method, segments) => {
      const res = await call(method, segments as string[], {
        authorization: "Bearer tenant-jwt-token",
      });
      expect(res.status).not.toBe(403);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const sent = upstreamHeaders();
      expect(sent.get("authorization")).toBe("Bearer tenant-jwt-token");
      expect(sent.get("x-api-key")).toBeNull();
    });
  });

  describe("non-API paths stay 404", () => {
    it("rejects paths outside /v1", async () => {
      const res = await call("GET", ["internal", "debug"]);
      expect(res.status).toBe(404);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("does not grant access to a path that only shares a prefix", async () => {
      const res = await call("GET", ["v1", "stats-private"]);
      expect(res.status).toBe(403);
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  /**
   * Audit (post-merge adversarial pass): Next percent-decodes catch-all
   * segments before the handler runs, so the tests below pass the DECODED
   * `..`/`.` segments — the exact shape the handler sees in production for a
   * request like `/api/v1/stats/%2e%2e/admin`. Before the dot-segment guard,
   * that path matched the public-read `/v1/stats` prefix (the policy runs on
   * the un-normalized join) while undici normalized the URL to `/v1/admin`
   * before the backend saw it.
   */
  describe("dot-segment traversal is rejected before policy matching", () => {
    it.each([
      ["GET", ["v1", "stats", "..", "admin"]],
      ["GET", ["v1", "assets", "asset-1", "..", "..", "admin"]],
      ["GET", ["v1", "."]],
      ["GET", ["..", "health"]],
      ["POST", ["v1", "scan", "source", "..", "relay", "attestation"]],
      // Encoded-slash variant: `%2e%2e%2fwrite` decodes to ONE segment
      // "../write" — not "..", so the segment-equality guard alone passes,
      // yet fetch URL normalization lands it on /v1/write. A segment must
      // never contain a path separator (found 2026-12-12, F2).
      ["POST", ["v1", "scan", "../write/assets"]],
      ["GET", ["v1", "stats/../webhooks/subscribers"]],
      ["POST", ["v1", "scan", "..\\write\\assets"]],
    ])("%s %j is rejected with 400 and never forwarded", async (method, segments) => {
      const res = await call(method, segments as string[]);
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toMatchObject({ error: expect.any(String) });
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  /**
   * Operator surface: money/state-mutating routes still require the caller's
   * own key, and the server-side admin key is never attached to them.
   */
  describe("operator routes require the caller's own key", () => {
    const operatorRoutes: Array<[string, string[]]> = [
      ["POST", ["v1", "relay", "attestation"]],
      ["POST", ["v1", "webhooks", "subscribe"]],
      ["POST", ["v1", "write", "assets"]],
      ["POST", ["v1", "credentials", "issue"]],
      // Session exchange and revocation are operator-class too: an anonymous
      // exchange attempt gets the same machine-readable 403.
      ["POST", ["v1", "auth", "session"]],
      ["POST", ["v1", "auth", "session", "revoke"]],
      ["POST", ["v1", "auth", "session", "revoke-all"]],
    ];

    it.each(operatorRoutes)(
      "%s %j is denied anonymously with a machine-readable code",
      async (method, segments) => {
        const res = await call(method, segments);
        expect(res.status).toBe(403);
        await expect(res.json()).resolves.toMatchObject({ code: "operator_key_required" });
        expect(fetchMock).not.toHaveBeenCalled();
      },
    );

    // The session-exchange endpoint is itself operator-class: anonymous callers
    // get the same machine-readable 403, with a key it is forwarded.
    it("forwards the exchange endpoint with the presented key", async () => {
      const res = await call("POST", ["v1", "auth", "session"], {
        "x-qtrust-api-key": "qtrust-fixture-caller-value",
      });
      expect(res.status).not.toBe(403);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(upstreamHeaders().get("x-api-key")).toBe("qtrust-fixture-caller-value");
      expect(upstreamHeaders().get("x-api-key")).not.toBe("qtrust-fixture-server-value");
      expect(upstreamHeaders().get("x-qtrust-api-key")).toBeNull();
    });

    it("forwards the revoke endpoints with the presented session token", async () => {
      for (const segments of [
        ["v1", "auth", "session", "revoke"],
        ["v1", "auth", "session", "revoke-all"],
      ]) {
        fetchMock.mockClear();
        const res = await call("POST", segments, { "x-qtrust-session": "qtrust-fixture-session-token" });
        expect(res.status).not.toBe(403);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(upstreamHeaders().get("x-api-key")).toBe("qtrust-fixture-session-token");
      }
    });

    it("forwards a session token as the upstream x-api-key", async () => {
      const res = await call("POST", ["v1", "relay", "attestation"], {
        "x-qtrust-session": "qtrust-fixture-session-token",
      });
      expect(res.status).not.toBe(403);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const sent = upstreamHeaders();
      expect(sent.get("x-api-key")).toBe("qtrust-fixture-session-token");
      expect(sent.get("x-api-key")).not.toBe("qtrust-fixture-server-value");
      // The browser-only header name never reaches the backend.
      expect(sent.get("x-qtrust-session")).toBeNull();
    });

    it("prefers the session token when both caller headers are present", async () => {
      const res = await call("POST", ["v1", "relay", "attestation"], {
        "x-qtrust-session": "qtrust-fixture-session-token",
        "x-qtrust-api-key": "qtrust-fixture-caller-value",
      });
      expect(res.status).not.toBe(403);
      // A caller that exchanged its key must not be downgraded to replaying
      // the static one.
      expect(upstreamHeaders().get("x-api-key")).toBe("qtrust-fixture-session-token");
    });

    it("rejects a malformed session token", async () => {
      const res = await call("POST", ["v1", "relay", "attestation"], {
        "x-qtrust-session": "t".repeat(600),
      });
      expect(res.status).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("treats a whitespace-only session token as absent (403, not 400)", async () => {
      const res = await call("POST", ["v1", "relay", "attestation"], {
        "x-qtrust-session": "   ",
      });
      expect(res.status).toBe(403);
      await expect(res.json()).resolves.toMatchObject({ code: "operator_key_required" });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("never attaches a caller credential to public routes, even when presented", async () => {
      await call("GET", ["v1", "assets", "asset-1"], { "x-qtrust-session": "qtrust-fixture-session-token" });
      expect(upstreamHeaders().get("x-api-key")).toBe("qtrust-fixture-server-value");
      expect(upstreamHeaders().get("x-qtrust-session")).toBeNull();
    });

    it("forwards the caller's key and never the server admin key", async () => {
      const res = await call("POST", ["v1", "relay", "attestation"], {
        "x-qtrust-api-key": "qtrust-fixture-caller-value",
      });
      expect(res.status).not.toBe(403);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const sent = upstreamHeaders();
      expect(sent.get("x-api-key")).toBe("qtrust-fixture-caller-value");
      expect(sent.get("x-api-key")).not.toBe("qtrust-fixture-server-value");
    });

    it("does not leak the caller's header upstream under its own name", async () => {
      await call("POST", ["v1", "relay", "attestation"], { "x-qtrust-api-key": "qtrust-fixture-caller-value" });
      expect(upstreamHeaders().get("x-qtrust-api-key")).toBeNull();
    });

    it("ignores a caller key on public routes and keeps using the server key", async () => {
      await call("GET", ["v1", "assets", "asset-1"], { "x-qtrust-api-key": "qtrust-fixture-caller-value" });
      expect(upstreamHeaders().get("x-api-key")).toBe("qtrust-fixture-server-value");
    });

    it("attaches the server key to public compute routes (roadmap stays usable)", async () => {
      await call("POST", ["v1", "roadmap", "generate"], { "x-qtrust-api-key": "qtrust-fixture-caller-value" });
      expect(upstreamHeaders().get("x-api-key")).toBe("qtrust-fixture-server-value");
      expect(upstreamHeaders().get("x-qtrust-api-key")).toBeNull();
    });

    // NOTE: control characters can never reach this handler — the Headers
    // constructor rejects them first — so `isValidOperatorKeyShape` is
    // defence-in-depth for runtimes that normalise instead of throwing. It is
    // unit-tested directly in `lib/__tests__/api-route-policy.test.ts`.
    it("treats a whitespace-only key as absent rather than forwarding it", async () => {
      const res = await call("POST", ["v1", "relay", "attestation"], {
        "x-qtrust-api-key": "   ",
      });
      expect(res.status).toBe(403);
      await expect(res.json()).resolves.toMatchObject({ code: "operator_key_required" });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("rejects an over-long key", async () => {
      const res = await call("POST", ["v1", "relay", "attestation"], {
        "x-qtrust-api-key": "k".repeat(600),
      });
      expect(res.status).toBe(400);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it("stays open in local development when no server key is configured", async () => {
      await withEnv({ QTRUST_API_KEY: undefined, QTRUST_API_KEYS: undefined }, async () => {
        const res = await call("POST", ["v1", "relay", "attestation"]);
        expect(res.status).not.toBe(403);
        // No admin key exists, so nothing is attached — the backend's own
        // dev-open policy decides.
        expect(upstreamHeaders().get("x-api-key")).toBeNull();
      });
    });

    it("remains denied in production even with no server key configured", async () => {
      await withEnv(
        { QTRUST_API_KEY: undefined, QTRUST_API_KEYS: undefined, NODE_ENV: "production" },
        async () => {
          const res = await call("POST", ["v1", "relay", "attestation"]);
          expect(res.status).toBe(403);
          expect(fetchMock).not.toHaveBeenCalled();
        },
      );
    });
  });
});
