import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

process.env.QTRUST_PG_URL = "";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";
const KEY_A = ["qt105", "operator", "a"].join("-");
const KEY_B = ["qt105", "operator", "b"].join("-");
process.env.QTRUST_API_KEYS = `${KEY_A},${KEY_B}`;

const { registerScannerRoutes } = await import("../src/routes/scanner.js");
const { bindScanOperationId, scanHistoryStore } = await import(
  "../src/services/scan-history-store.js"
);

describe("QT-105 operation ids are bound to the verified principal and route", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = Fastify({ logger: false });
    await app.register(registerScannerRoutes);
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  it("does not coalesce the same caller id across two verified principals", async () => {
    const before = await scanHistoryStore.stats();
    const payload = { code: "const answer = 42;", filename: "qt105.ts", language: "typescript" };
    const sharedId = "shared-caller-operation";
    const send = (key: string) =>
      app.inject({
        method: "POST",
        url: "/v1/scan/snippet",
        headers: { "x-api-key": key, "x-qtrust-operation-id": sharedId },
        payload,
      });

    const first = await send(KEY_A);
    const second = await send(KEY_B);
    expect(first.statusCode).toBe(200);
    expect(second.statusCode).toBe(200);

    const afterTwo = await scanHistoryStore.stats();
    expect(afterTwo.totalScans - before.totalScans).toBe(2);

    // A retry by the same principal with the same id is still idempotent.
    const retry = await send(KEY_A);
    expect(retry.statusCode).toBe(200);
    const afterRetry = await scanHistoryStore.stats();
    expect(afterRetry.totalScans - before.totalScans).toBe(2);
  });

  it("includes method and path in the operation namespace", () => {
    const principal = "static:test-principal";
    const id = "same-operation";
    expect(bindScanOperationId(principal, "POST", "/v1/scan/source", id)).not.toBe(
      bindScanOperationId(principal, "POST", "/v1/scan/manifests", id),
    );
    expect(bindScanOperationId(principal, "POST", "/v1/scan/source", id)).not.toBe(
      bindScanOperationId("static:other-principal", "POST", "/v1/scan/source", id),
    );
  });
});
