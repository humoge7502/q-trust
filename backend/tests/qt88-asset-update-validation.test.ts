import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { tenantStore } from "../src/services/tenant-store.js";

// The server module starts a standalone listener on import unless this is set.
// Set it before the dynamic import below so this file can run on its own.
process.env.QTRUST_STANDALONE = "0";

describe("QT-88 enterprise asset PATCH validation", () => {
  let app: FastifyInstance;
  let buildServer: typeof import("../src/server.js").buildServer;

  beforeAll(async () => {
    ({ buildServer } = await import("../src/server.js"));
    app = await buildServer({ logger: false });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  async function setup() {
    const uniq = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const onboard = await app.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: `Qt88-${uniq}`,
        ownerEmail: `qt88-${uniq}@assets.example`,
        ownerName: "Owner",
        password: "StrongPassword2026!",
        initialProjectName: "Asset Validation",
      },
    });
    expect(onboard.statusCode).toBe(201);
    const token = onboard.json().accessToken as string;
    const authorization = `Bearer ${token}`;

    const projectsRes = await app.inject({
      method: "GET",
      url: "/v1/enterprise/projects",
      headers: { authorization },
    });
    expect(projectsRes.statusCode).toBe(200);
    const projectId = projectsRes.json().projects[0].id as string;

    const create = await app.inject({
      method: "POST",
      url: `/v1/enterprise/projects/${projectId}/assets`,
      headers: { authorization },
      payload: {
        name: "Signer",
        algorithm: "RSA-2048",
        keySize: 2048,
        criticality: "High",
        location: "auth/signer.ts",
        internetFacing: true,
        dataShelfLifeYears: 10,
      },
    });
    expect(create.statusCode).toBe(201);
    const asset = create.json().asset as { id: string; orgId: string };
    return { authorization, projectId, assetId: asset.id, orgId: asset.orgId };
  }

  it("persists valid partial updates for every store-supported field", async () => {
    const { authorization, projectId, assetId } = await setup();
    const res = await app.inject({
      method: "PATCH",
      url: `/v1/enterprise/projects/${projectId}/assets/${assetId}`,
      headers: { authorization },
      payload: {
        name: "Renamed Signer",
        keySize: 3072,
        location: "crypto/signer.ts",
        internetFacing: false,
        dataShelfLifeYears: 12,
        criticality: "Low",
        migrationStatus: "in_progress",
        notes: "tracked",
      },
    });
    expect(res.statusCode).toBe(200);
    const updated = res.json().asset as Record<string, unknown>;
    expect(updated).toMatchObject({
      name: "Renamed Signer",
      keySize: 3072,
      location: "crypto/signer.ts",
      internetFacing: false,
      dataShelfLifeYears: 12,
      criticality: "Low",
      migrationStatus: "in_progress",
      notes: "tracked",
    });

    // The persisted record, not just the response, must carry the update.
    const list = await app.inject({
      method: "GET",
      url: `/v1/enterprise/projects/${projectId}/assets`,
      headers: { authorization },
    });
    expect(list.statusCode).toBe(200);
    expect(list.json().assets[0]).toMatchObject(updated);
  });

  it("rejects unknown PATCH fields instead of silently dropping them", async () => {
    const { authorization, projectId, assetId } = await setup();
    for (const extra of [
      { orgId: "other-org" },
      { projectId: "other-project" },
      { createdAt: "1970-01-01T00:00:00.000Z" },
      { id: "attacker-chosen" },
      { unexpected: true },
    ]) {
      const res = await app.inject({
        method: "PATCH",
        url: `/v1/enterprise/projects/${projectId}/assets/${assetId}`,
        headers: { authorization },
        payload: { notes: "should not persist", ...extra },
      });
      expect(res.statusCode, JSON.stringify(extra)).toBe(400);
    }

    // Rejected requests must not have partially applied the valid fields.
    const list = await app.inject({
      method: "GET",
      url: `/v1/enterprise/projects/${projectId}/assets`,
      headers: { authorization },
    });
    expect(list.json().assets[0].notes).toBe("");
  });

  it("rejects out-of-range and wrongly typed PATCH fields", async () => {
    const { authorization, projectId, assetId } = await setup();
    for (const bad of [
      { dataShelfLifeYears: 51 },
      { dataShelfLifeYears: -1 },
      { internetFacing: "yes" },
      { keySize: "2048" },
      { keySize: 0 },
      { keySize: -1 },
      { keySize: 1.5 },
      { keySize: 65537 },
      { keySize: 4_294_967_296 },
      { migrationStatus: "bogus" },
      { criticality: "Urgent" },
      { algorithm: "" },
    ]) {
      const res = await app.inject({
        method: "PATCH",
        url: `/v1/enterprise/projects/${projectId}/assets/${assetId}`,
        headers: { authorization },
        payload: bad,
      });
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
    }

    // Every rejected update must leave the stored asset untouched.
    const list = await app.inject({
      method: "GET",
      url: `/v1/enterprise/projects/${projectId}/assets`,
      headers: { authorization },
    });
    expect(list.json().assets[0]).toMatchObject({ keySize: 2048, algorithm: "RSA-2048" });
  });

  it("accepts null keySize for an unknown size and preserves it", async () => {
    const { authorization, projectId, assetId } = await setup();
    const res = await app.inject({
      method: "PATCH",
      url: `/v1/enterprise/projects/${projectId}/assets/${assetId}`,
      headers: { authorization },
      payload: { keySize: null },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().asset.keySize).toBeNull();

    const list = await app.inject({
      method: "GET",
      url: `/v1/enterprise/projects/${projectId}/assets`,
      headers: { authorization },
    });
    expect(list.json().assets[0].keySize).toBeNull();
  });

  it("rejects invalid key sizes on create and persists nothing", async () => {
    const { authorization, projectId } = await setup();
    for (const keySize of [0, -1, 1.5, 65537, 4_294_967_296]) {
      const res = await app.inject({
        method: "POST",
        url: `/v1/enterprise/projects/${projectId}/assets`,
        headers: { authorization },
        payload: { name: "Invalid key", algorithm: "RSA", keySize },
      });
      expect(res.statusCode, String(keySize)).toBe(400);
    }

    const list = await app.inject({
      method: "GET",
      url: `/v1/enterprise/projects/${projectId}/assets`,
      headers: { authorization },
    });
    expect(list.json().assets).toHaveLength(1);
    expect(list.json().assets[0].keySize).toBe(2048);
  });

  it("clamps dataShelfLifeYears in the store even when the route schema is bypassed", async () => {
    const { orgId, projectId, assetId } = await setup();
    expect(
      tenantStore.updateAsset(orgId, projectId, assetId, { dataShelfLifeYears: 500 })
        ?.dataShelfLifeYears,
    ).toBe(50);
    expect(
      tenantStore.updateAsset(orgId, projectId, assetId, { dataShelfLifeYears: -5 })
        ?.dataShelfLifeYears,
    ).toBe(0);
  });
});
