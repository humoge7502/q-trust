import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

process.env.QTRUST_PG_URL = "";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";
const KEY_A = ["qt105", "operator", "a"].join("-");
const KEY_B = ["qt105", "operator", "b"].join("-");
process.env.QTRUST_API_KEYS = `${KEY_A},${KEY_B}`;

const { registerScannerRoutes } = await import("../src/routes/scanner.js");
const { bindScanOperationId, scanHistoryStore, scanRequestFingerprint } = await import(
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

  it("binds the operation key to the canonical request body", () => {
    const principal = "static:test-principal";
    const path = "/v1/scan/source";
    const id = "same-operation";
    const bodyA = scanRequestFingerprint("POST", path, { directory: "/tmp/a" });
    const bodyB = scanRequestFingerprint("POST", path, { directory: "/tmp/b" });

    expect(bodyA).not.toBe(bodyB);
    expect(scanRequestFingerprint("POST", path, { b: 1, a: 2 })).toBe(
      scanRequestFingerprint("POST", path, { a: 2, b: 1 }),
    );
    expect(bindScanOperationId(principal, "POST", path, id, bodyA)).not.toBe(
      bindScanOperationId(principal, "POST", path, id, bodyB),
    );
  });

  it("rejects reusing the same id for a different canonical body without adding a row", async () => {
    const before = await scanHistoryStore.stats();
    const sharedId = "reused-for-different-body";
    const send = (payload: Record<string, string>) =>
      app.inject({
        method: "POST",
        url: "/v1/scan/snippet",
        headers: { "x-api-key": KEY_A, "x-qtrust-operation-id": sharedId },
        payload,
      });

    const first = await send({
      code: "const first = 1;",
      filename: "qt105-first.ts",
      language: "typescript",
    });
    expect(first.statusCode).toBe(200);
    const afterFirst = await scanHistoryStore.stats();
    expect(afterFirst.totalScans - before.totalScans).toBe(1);

    const conflict = await send({
      code: "const second = 2;",
      filename: "qt105-second.ts",
      language: "typescript",
    });
    expect(conflict.statusCode).toBe(409);
    expect(conflict.json()).toMatchObject({ code: "scan_operation_conflict" });

    const afterConflict = await scanHistoryStore.stats();
    expect(afterConflict.totalScans - before.totalScans).toBe(1);
  });

  it("treats differently ordered JSON keys as the same canonical request", async () => {
    const before = await scanHistoryStore.stats();
    const sharedId = "same-request-reordered-fields";
    const send = (payload: string) =>
      app.inject({
        method: "POST",
        url: "/v1/scan/snippet",
        headers: {
          "x-api-key": KEY_A,
          "content-type": "application/json",
          "x-qtrust-operation-id": sharedId,
        },
        payload,
      });

    const first = await send(
      '{"code":"const stable = 1;","filename":"qt105-stable.ts","language":"typescript"}',
    );
    expect(first.statusCode).toBe(200);
    const retry = await send(
      '{"language":"typescript","filename":"qt105-stable.ts","code":"const stable = 1;"}',
    );
    expect(retry.statusCode).toBe(200);

    const after = await scanHistoryStore.stats();
    expect(after.totalScans - before.totalScans).toBe(1);
  });

  it("ignores forged forwarding headers and refuses unauthenticated scans", async () => {
    const before = await scanHistoryStore.stats();
    const payload = {
      code: "const forged = 1;",
      filename: "qt105-forged.ts",
      language: "typescript",
    };

    const unauthenticated = await app.inject({
      method: "POST",
      url: "/v1/scan/snippet",
      headers: {
        "x-qtrust-operation-id": "forged-operation",
        "x-qtrust-forwarded-principal": "static:spoofed",
      },
      payload,
    });
    expect(unauthenticated.statusCode).toBe(401);
    expect((await scanHistoryStore.stats()).totalScans - before.totalScans).toBe(0);

    const forged = await app.inject({
      method: "POST",
      url: "/v1/scan/snippet",
      headers: {
        "x-api-key": KEY_A,
        "x-qtrust-operation-id": "forged-operation",
        "x-qtrust-forwarded-principal": "static:spoofed",
        "x-qtrust-proxy-accounting": "forged-token",
      },
      payload,
    });
    expect(forged.statusCode).toBe(200);
    expect((await scanHistoryStore.stats()).totalScans - before.totalScans).toBe(1);
  });
});
