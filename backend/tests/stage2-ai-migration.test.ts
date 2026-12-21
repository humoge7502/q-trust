import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";

process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";

describe("Stage 2 — AI Migration Intelligence", () => {
  let server: FastifyInstance;

  beforeAll(async () => {
    const { buildServer } = await import("../src/server.js");
    server = await buildServer();
    await server.ready();
  });

  afterAll(async () => {
    await server.close();
  });

  it("classifies vulnerable RSA code via /v1/ai/codebert/classify with honest provenance", async () => {
    const res = await server.inject({
      method: "POST",
      url: "/v1/ai/codebert/classify",
      payload: {
        code: 'import crypto from "node:crypto"; const sig = crypto.sign("RSA-SHA256", buf, privKey);',
        language: "typescript",
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.usesCrypto).toBe(true);
    expect(["codeberta-v4-onnx", "deterministic-pattern-fallback"]).toContain(body.detector.engine);
    expect(body.algorithmsDetected.length).toBeGreaterThanOrEqual(1);
  });

  it("analyzes AI dependency risk via /v1/ai/dependencies/analyze", async () => {
    const res = await server.inject({
      method: "POST",
      url: "/v1/ai/dependencies/analyze",
      payload: {
        projectName: "demo-app",
        files: [
          {
            filename: "package.json",
            content: JSON.stringify({
              name: "demo-app",
              dependencies: {
                jsonwebtoken: "^9.0.2",
                "node-forge": "^1.3.1",
                "@noble/post-quantum": "^0.8.0",
              },
            }),
          },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.summary.totalDependencies).toBeGreaterThanOrEqual(3);
    expect(body.recommendations.length).toBeGreaterThanOrEqual(1);
  });

  it("generates concrete code-level PQC migration patches via /v1/ai/migrate/assist", async () => {
    const res = await server.inject({
      method: "POST",
      url: "/v1/ai/migrate/assist",
      payload: {
        language: "typescript",
        code: 'import crypto from "node:crypto"; const sig = crypto.sign("RSA-SHA256", buf, privKey);',
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.targetAlgorithm).toContain("ML-");
    expect(body.afterSnippet).toContain("@noble/post-quantum");
    expect(body.verificationChecklist.length).toBeGreaterThanOrEqual(2);
  });
});
