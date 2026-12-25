import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { identifyAlgorithm } from "../src/services/crypto-identifier.js";
import { evaluatePostQuantumReadiness } from "../src/services/pqc-readiness.js";

process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";

describe("Stage 1 — Core Cybersecurity Engine", () => {
  let server: FastifyInstance;

  beforeAll(async () => {
    const { buildServer } = await import("../src/server.js");
    server = await buildServer();
    await server.ready();
  });

  afterAll(async () => {
    await server.close();
  });

  it("identifies broken classical, Shor-broken, Grover-weakened, and NIST PQC algorithms", () => {
    const md5 = identifyAlgorithm("MD5");
    expect(md5.quantumCategory).toBe("broken-classical");
    expect(md5.nist800131aCompliant).toBe(false);

    const rsa = identifyAlgorithm("RSA-2048", 2048);
    expect(rsa.quantumCategory).toBe("shor-broken");
    expect(rsa.quantumVulnerable).toBe(true);
    expect(rsa.recommendedTarget).toContain("ML-");

    const aes128 = identifyAlgorithm("AES-128-GCM", 128);
    expect(aes128.quantumCategory).toBe("grover-weakened");

    const mlkem768 = identifyAlgorithm("ML-KEM-768");
    expect(mlkem768.quantumCategory).toBe("pqc-standard");
    expect(mlkem768.quantumVulnerable).toBe(false);

    const mlkem1024 = identifyAlgorithm("ML-KEM-1024");
    expect(mlkem1024.quantumCategory).toBe("pqc-standard");
    expect(mlkem1024.cnsa2Compliant).toBe(true);
  });

  it("computes deterministic PQC readiness scores, Mosca HNDL breaches, and migration waves", () => {
    const report = evaluatePostQuantumReadiness({
      crqcHorizonYears: 7,
      assets: [
        {
          id: "a1",
          name: "Legacy MD5 Password Hash",
          algorithm: "MD5",
          criticality: "Critical",
          internetFacing: true,
          dataShelfLifeYears: 10,
        },
        {
          id: "a2",
          name: "Public API TLS Key",
          algorithm: "RSA-2048",
          criticality: "High",
          internetFacing: true,
          dataShelfLifeYears: 10,
        },
        {
          id: "a3",
          name: "PQC Envelope KEM",
          algorithm: "ML-KEM-768",
          criticality: "High",
          internetFacing: false,
          dataShelfLifeYears: 10,
        },
      ],
    });

    expect(report.totalAssets).toBe(3);
    expect(report.brokenClassicalAssets).toBe(1);
    expect(report.quantumVulnerableAssets).toBe(2);
    expect(report.quantumReadyAssets).toBe(1);
    expect(report.readinessScore).toBeGreaterThanOrEqual(0);
    expect(report.readinessScore).toBeLessThan(65);
    expect(report.waves.wave1Immediate.length).toBeGreaterThanOrEqual(1);
    expect(report.compliance.length).toBeGreaterThanOrEqual(3);
  });

  it("serves POST /v1/engine/identify and POST /v1/engine/readiness over HTTP", async () => {
    const idRes = await server.inject({
      method: "POST",
      url: "/v1/engine/identify",
      payload: {
        items: [
          { algorithm: "ECDSA-P256", keySize: 256 },
          { algorithm: "ML-DSA-65" },
        ],
      },
    });
    expect(idRes.statusCode).toBe(200);
    const idBody = idRes.json();
    expect(idBody.summary.totalAnalyzed).toBe(2);
    expect(idBody.summary.shorBrokenCount).toBe(1);

    const readyRes = await server.inject({
      method: "POST",
      url: "/v1/engine/readiness",
      payload: {
        crqcHorizonYears: 8,
        assets: [
          { name: "JWT Signer", algorithm: "RSA-2048", criticality: "Critical", internetFacing: true, dataShelfLifeYears: 10 },
          { name: "Data Encryption", algorithm: "AES-256-GCM", criticality: "High" },
        ],
      },
    });
    expect(readyRes.statusCode).toBe(200);
    const readyBody = readyRes.json();
    expect(readyBody.grade).toMatch(/^[A-F]\+?$/);
    expect(readyBody.riskItems.length).toBe(2);
  });
});
