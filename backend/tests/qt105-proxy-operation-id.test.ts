import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";
process.env.QTRUST_PG_URL = "";
const PROXY_KEY = ["qt105", "proxy", "operator"].join("-");
process.env.QTRUST_API_KEYS = PROXY_KEY;
process.env.QTRUST_JWT_SECRET = "qt105-test-jwt-secret-not-for-production";

describe("QT-105 real scanner proxy operation binding", () => {
  let app: import("fastify").FastifyInstance | undefined;
  let upstream: Server | undefined;
  const attempts: Array<{ headers: Record<string, string | string[] | undefined> }> = [];

  beforeAll(async () => {
    const { keyFingerprint } = await import("../src/services/operator-sessions.js");
    const {
      appendScanHistory,
      hashScanTarget,
      resolveScanOperationIdentity,
      scanHistoryStore,
      scanOperationPrincipal,
    } = await import("../src/services/scan-history-store.js");

    upstream = createServer((request, response) => {
      attempts.push({ headers: { ...request.headers } });
      let rawBody = "";
      request.setEncoding("utf8");
      request.on("data", (chunk: string) => {
        rawBody += chunk;
      });
      request.on("end", () => {
        void (async () => {
          if (attempts.length === 1) {
            response.statusCode = 503;
            response.setHeader("content-type", "application/json");
            response.end(JSON.stringify({ error: "temporary tunnel failure" }));
            return;
          }
          const raw = request.headers["x-qtrust-operation-id"];
          if (typeof raw === "string" && raw.length > 0) {
            const body = rawBody.length > 0 ? JSON.parse(rawBody) : undefined;
            const operation = resolveScanOperationIdentity(
              scanOperationPrincipal({ type: "static", keyFingerprint: keyFingerprint(PROXY_KEY) }),
              "POST",
              "/v1/scan/source",
              raw,
              body,
            );
            await appendScanHistory(
              {
                targetHash: hashScanTarget("/tmp/qt105-proxy"),
                type: "source",
                timestamp: new Date().toISOString(),
                count: 0,
              },
              2_000,
              operation,
            );
          }
          response.statusCode = 200;
          response.setHeader("content-type", "application/json");
          response.end(
            JSON.stringify({
              directory: "scan-proxy",
              findings: [],
              scanType: "source",
              timestamp: new Date().toISOString(),
            }),
          );
        })();
      });
    });
    await new Promise<void>((resolve) => upstream!.listen(0, "127.0.0.1", resolve));
    const address = upstream.address() as AddressInfo;
    process.env.QTRUST_SCANNER_PROXY_URL = `http://127.0.0.1:${address.port}`;

    const { buildServer } = await import("../src/server.js");
    app = await buildServer();
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
    if (upstream) await new Promise<void>((resolve) => upstream!.close(() => resolve()));
  });

  it("overwrites a caller id, retries with one server id, and records one row", async () => {
    const { scanHistoryStore } = await import("../src/services/scan-history-store.js");
    const before = await scanHistoryStore.stats();
    const callerId = "caller-supplied-operation";
    const res = await app!.inject({
      method: "POST",
      url: "/v1/scan/source",
      headers: { "x-api-key": PROXY_KEY, "x-qtrust-operation-id": callerId },
      payload: { directory: "/tmp/qt105-proxy" },
    });
    expect(res.statusCode).toBe(200);
    expect(attempts).toHaveLength(2);
    const forwarded = attempts.map((attempt) => attempt.headers["x-qtrust-operation-id"]);
    expect(forwarded.every((id) => typeof id === "string" && id !== callerId)).toBe(true);
    expect(new Set(forwarded).size).toBe(1);

    const after = await scanHistoryStore.stats();
    expect(after.totalScans - before.totalScans).toBe(1);
  });

  it("records a distinct proxied body even when a caller reuses its operation id", async () => {
    const { scanHistoryStore } = await import("../src/services/scan-history-store.js");
    const before = await scanHistoryStore.stats();
    const callerId = "caller-reused-operation";
    const send = (directory: string) =>
      app!.inject({
        method: "POST",
        url: "/v1/scan/source",
        headers: { "x-api-key": PROXY_KEY, "x-qtrust-operation-id": callerId },
        payload: { directory },
      });

    const first = await send("/tmp/qt105-proxy-a");
    const second = await send("/tmp/qt105-proxy-b");
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);
    const after = await scanHistoryStore.stats();
    expect(after.totalScans - before.totalScans).toBe(2);
  });
});
