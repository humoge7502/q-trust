import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import { registerScannerRoutes } from "../src/routes/scanner.js";
import { registerMetrics } from "../src/plugins/metrics.js";

const OPERATOR_KEY = "qt70-operator-key-0123456789";
const TENANT_KEY = "qt70-tenant-key-0123456789";
const ORG = "0x1111111111111111111111111111111111111111";

beforeEach(() => {
  process.env.QTRUST_API_KEYS = `${OPERATOR_KEY}, ${TENANT_KEY}=${ORG}`;
  process.env.QTRUST_SCAN_ALLOWED_ROOTS = process.cwd();
});

async function makeApp() {
  const app = Fastify({ logger: false });
  await app.register(registerScannerRoutes);
  await app.ready();
  return app;
}

describe("QT-70 host-level scan and operational route principals", () => {
  it.each([
    ["POST", "/v1/scan/source", { directory: "." }],
    ["POST", "/v1/scan/manifests", { directory: "." }],
    ["POST", "/v1/scan/full", { target: "." }],
    ["GET", "/v1/stats", undefined],
  ] as const)(
    "rejects tenant-scoped credentials on %s %s",
    async (method, url, payload) => {
      const app = await makeApp();
      const res = await app.inject({
        method,
        url,
        headers: { "x-api-key": TENANT_KEY },
        ...(payload ? { payload } : {}),
      });
      await app.close();
      expect(res.statusCode).toBe(403);
      expect(String(res.json().error)).toMatch(/scoped to one organisation|operator/i);
    },
  );

  it("keeps operator access to the host stats route", async () => {
    const app = await makeApp();
    const res = await app.inject({
      method: "GET",
      url: "/v1/stats",
      headers: { "x-api-key": OPERATOR_KEY },
    });
    await app.close();
    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveProperty("totalScans");
  });

  it("restricts host metrics to operator principals", async () => {
    const app = Fastify({ logger: false });
    registerMetrics(app);
    await app.ready();

    const tenant = await app.inject({
      method: "GET",
      url: "/metrics",
      headers: { "x-api-key": TENANT_KEY },
    });
    expect(tenant.statusCode).toBe(403);
    expect(tenant.json().code).toBe("operator_only");

    const operator = await app.inject({
      method: "GET",
      url: "/metrics",
      headers: { "x-api-key": OPERATOR_KEY },
    });
    await app.close();
    expect(operator.statusCode).toBe(200);
    expect(operator.body).toContain("qtrust_");
  });
});
