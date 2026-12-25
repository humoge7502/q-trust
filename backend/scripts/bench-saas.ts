/**
 * Local in-process benchmark for the new enterprise SaaS endpoints.
 *
 * Usage (from backend/):
 *   npx tsx scripts/bench-saas.ts --out ../docs/factory/benchmark-results.json
 *
 * Measures warm Fastify `inject` latency (p50/p95/max over N iterations). This
 * excludes network, TLS, and (by default) remote transformer inference; treat
 * numbers as a local regression baseline, not a production SLA.
 */
import { writeFileSync } from "node:fs";
import { performance } from "node:perf_hooks";

process.env.NODE_ENV = "test";
process.env.QTRUST_SERVERLESS = "1";
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";
process.env.QTRUST_API_KEYS = "";
process.env.QTRUST_CODEBERT_URL = "";
process.env.QTRUST_BILLING_WEBHOOK_SECRET = "bench-webhook-secret-0123456789";

const outArgIndex = process.argv.indexOf("--out");
const outPath = outArgIndex >= 0 ? process.argv[outArgIndex + 1] : undefined;

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

async function main() {
  const { buildServer } = await import("../src/server.js");
  const app = await buildServer();
  await app.ready();

  const DEP_SCAN = {
    projectName: "benchmark-service",
    files: [
      {
        filename: "package.json",
        content: JSON.stringify({
          dependencies: {
            "node-forge": "1.3.1",
            jsonwebtoken: "^9.0.2",
            "@noble/post-quantum": "0.8.0",
            express: "^4.19.2",
          },
        }),
      },
      {
        filename: "requirements.txt",
        content: "cryptography==43.0.0\npyjwt==2.9.0\nrequests==2.32.0\n",
      },
      {
        filename: "go.mod",
        content:
          "module example.com/bench\n\ngo 1.22\n\nrequire (\n\tgolang.org/x/crypto v0.24.0\n)\n",
      },
    ],
  };

  const READINESS = {
    crqcHorizonYears: 8,
    assets: Array.from({ length: 50 }, (_, i) => ({
      id: `asset-${i}`,
      name: `Service ${i} ${i % 2 === 0 ? "TLS key" : "PQC KEM"}`,
      algorithm: i % 4 === 0 ? "RSA-2048" : i % 4 === 1 ? "ECDHE-P256" : i % 4 === 2 ? "AES-256-GCM" : "ML-KEM-768",
      criticality: i % 5 === 0 ? "Critical" : "High",
      internetFacing: i % 3 === 0,
      dataShelfLifeYears: 7,
    })),
  };

  const AI_ASSIST = {
    language: "typescript",
    code: 'import crypto from "node:crypto";\nexport function sign(d: string, k: string) { return crypto.sign("RSA-SHA256", Buffer.from(d), k); }',
  };

  const AI_RECS = {
    assets: Array.from({ length: 20 }, (_, i) => ({
      name: `dep-${i}`,
      algorithm: i % 2 === 0 ? "RSA-2048" : "ECDSA-P256",
      ecosystem: "npm",
      direct: i % 3 === 0,
    })),
  };

  const scenarios: Array<{
    name: string;
    method: "GET" | "POST";
    url: string;
    payload?: unknown;
    headers?: Record<string, string>;
    iterations: number;
  }> = [
    { name: "GET /health", method: "GET", url: "/health", iterations: 40 },
    { name: "POST /v1/scan/dependencies (3 manifests)", method: "POST", url: "/v1/scan/dependencies", payload: DEP_SCAN, iterations: 40 },
    { name: "POST /v1/engine/readiness (50 assets)", method: "POST", url: "/v1/engine/readiness", payload: READINESS, iterations: 40 },
    { name: "POST /v1/ai/recommendations (20 assets)", method: "POST", url: "/v1/ai/recommendations", payload: AI_RECS, iterations: 40 },
    { name: "POST /v1/ai/migrate/assist (deterministic)", method: "POST", url: "/v1/ai/migrate/assist", payload: AI_ASSIST, iterations: 40 },
  ];

  const results: Array<Record<string, unknown>> = [];

  // The routes set per-route `config.rateLimit` (e.g. 30/min) which overrides
  // global:false above. A benchmark needs unthrottled handlers, so each
  // synthetic in-process request uses a distinct remoteAddress. Rate limiting
  // itself is covered by the backend route tests, not measured here.
  let requestSeq = 0;
  const inject = (opts: { method: "GET" | "POST"; url: string; payload?: unknown; headers?: Record<string, string> }) =>
    app.inject({
      method: opts.method,
      url: opts.url,
      payload: opts.payload as never,
      headers: opts.headers,
      remoteAddress: `10.${Math.floor(requestSeq / 250) % 250}.${(requestSeq % 250) + 1}.${(requestSeq % 200) + 1}`,
    }).finally(() => {
      requestSeq += 1;
    });

  for (const s of scenarios) {
    for (let i = 0; i < 5; i++) {
      const res = await inject({ method: s.method, url: s.url, payload: s.payload, headers: s.headers });
      if (res.statusCode >= 400) throw new Error(`${s.name} warmup failed: ${res.statusCode} ${res.body}`);
    }
    const samples: number[] = [];
    let lastStatus = 0;
    for (let i = 0; i < s.iterations; i++) {
      const t0 = performance.now();
      const res = await inject({ method: s.method, url: s.url, payload: s.payload, headers: s.headers });
      const dt = performance.now() - t0;
      lastStatus = res.statusCode;
      if (res.statusCode >= 400) throw new Error(`${s.name} failed: ${res.statusCode} ${res.body}`);
      samples.push(dt);
    }
    samples.sort((a, b) => a - b);
    results.push({
      name: s.name,
      iterations: s.iterations,
      status: lastStatus,
      p50_ms: Number(percentile(samples, 50).toFixed(2)),
      p95_ms: Number(percentile(samples, 95).toFixed(2)),
      max_ms: Number(samples[samples.length - 1].toFixed(2)),
    });
  }

  // Auth onboarding (scrypt) + authenticated project list (JWT).
  const onboardSamples: number[] = [];
  let token = "";
  for (let i = 0; i < 12; i++) {
    const t0 = performance.now();
    const res = await inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: `Bench Org ${i}`,
        ownerEmail: `bench-${Date.now()}-${i}@example.com`,
        ownerName: "Bench Owner",
        password: "StrongPassword123!",
      },
    });
    const dt = performance.now() - t0;
    if (res.statusCode !== 201) throw new Error(`onboard failed: ${res.statusCode} ${res.body}`);
    token = res.json().accessToken;
    if (i > 0) onboardSamples.push(dt);
  }
  onboardSamples.sort((a, b) => a - b);
  results.push({
    name: "POST /v1/billing/onboard (scrypt)",
    iterations: onboardSamples.length,
    status: 201,
    p50_ms: Number(percentile(onboardSamples, 50).toFixed(2)),
    p95_ms: Number(percentile(onboardSamples, 95).toFixed(2)),
    max_ms: Number(onboardSamples[onboardSamples.length - 1].toFixed(2)),
  });

  const listSamples: number[] = [];
  for (let i = 0; i < 5; i++) {
    const res = await inject({
      method: "GET",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${token}` },
    });
    if (res.statusCode !== 200) throw new Error(`list warmup failed: ${res.statusCode} ${res.body}`);
  }
  for (let i = 0; i < 40; i++) {
    const t0 = performance.now();
    const res = await inject({
      method: "GET",
      url: "/v1/enterprise/projects",
      headers: { authorization: `Bearer ${token}` },
    });
    const dt = performance.now() - t0;
    if (res.statusCode !== 200) throw new Error(`list failed: ${res.statusCode} ${res.body}`);
    listSamples.push(dt);
  }
  listSamples.sort((a, b) => a - b);
  results.push({
    name: "GET /v1/enterprise/projects (JWT, in-memory store)",
    iterations: listSamples.length,
    status: 200,
    p50_ms: Number(percentile(listSamples, 50).toFixed(2)),
    p95_ms: Number(percentile(listSamples, 95).toFixed(2)),
    max_ms: Number(listSamples[listSamples.length - 1].toFixed(2)),
  });

  const report = {
    generatedAt: new Date().toISOString(),
    runtime: process.version,
    platform: process.platform,
    mode: "local in-process Fastify inject; transformer inference disabled (QTRUST_CODEBERT_URL empty)",
    results,
  };
  const json = JSON.stringify(report, null, 2);
  console.log(json);
  if (outPath) writeFileSync(outPath, `${json}\n`);
  await app.close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
