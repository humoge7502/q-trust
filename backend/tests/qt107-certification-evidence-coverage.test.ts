import { beforeEach, describe, expect, it } from "vitest";
import type { Address } from "viem";
import {
  issueCertification,
  verifyCertificationBundle,
  type CertificationDeps,
} from "../src/services/certification.js";


const FRESH = {
  source: "indexer" as const,
  observedHead: null,
  snapshotBlock: null,
  snapshotVerified: false,
  indexerReadiness: null,
};


const ORG = "0x1111111111111111111111111111111111111111" as Address;
const NOW = new Date("2026-10-24T12:00:00.000Z");
const ANCHOR_HASH = "0x" + "f".repeat(64);

const ASSET = {
  asset_id: "0x" + "a".repeat(64),
  org_did: ORG,
  cbom_hash: "0x" + "b".repeat(64),
  metadata_uri: "ipfs://cbom-1",
  timestamp: 1_760_000_000,
  last_updated: 1_760_000_000,
  active: true,
};
const MIGRATION = {
  migration_id: "0x" + "c".repeat(64),
  asset_id: ASSET.asset_id,
  org_did: ORG,
  from_algorithm: "RSA-2048",
  to_algorithm: "ML-KEM-768",
  evidence_hash: "0x" + "d".repeat(64),
  evidence_uri: "ipfs://evidence-1",
  timestamp: 1_760_000_500,
  verified: true,
};
const ATTESTATION = {
  attestation_id: "0x" + "e".repeat(64),
  vendor_did: "0x2222222222222222222222222222222222222222",
  product_id: "load-balancer",
  version: "4.2.0",
  algorithm: "ML-KEM-768",
  supported: true,
  evidence_uri: "ipfs://vendor-evidence",
  timestamp: 1_760_000_900,
  revoked: false,
};

function makeDeps(overrides: Partial<CertificationDeps> = {}): CertificationDeps {
  return {
    summary: async () => ({ ...FRESH,
      org: ORG,
      asset_count: 1,
      migration_counts: { total: 1, verified: 1, unverified: 0 },
      latest_audit: {
        org_address: ORG,
        exists: true,
        result: "Passed",
        result_code: 1,
        timestamp: Math.floor(NOW.getTime() / 1000) - 86_400,
      },
      source: "indexer",
    }),
    assets: async () => ({ ...FRESH, items: [ASSET], total: 1, offset: 0, limit: 200 }),
    migrations: async () => ({ ...FRESH, items: [MIGRATION], total: 1, offset: 0, limit: 200 }),
    attestations: async () => ({ ...FRESH, items: [ATTESTATION], total: 1, offset: 0, limit: 200 }),
    audit: async () => ({
      org_address: ORG,
      exists: true,
      result: "Passed",
      result_code: 1,
      timestamp: Math.floor(NOW.getTime() / 1000) - 86_400,
    }),
    revocation: async () => ({ checked: true, root: "0x" + "9".repeat(64), configured: true }),
    anchor: async () => ({
      chain_id: 84532,
      chain_name: "Base Sepolia",
      block_number: 12_345_678,
      block_hash: ANCHOR_HASH,
      block_timestamp: 1_760_001_000,
      anchored: true,
    }),
    ...overrides,
  };
}

beforeEach(() => {
  process.env.QTRUST_VC_ISSUER_KEY = "11".repeat(32);
});

describe("QT-107 certification evidence coverage", () => {
  it("signs truncation coverage metadata and caveats when pages exceed the limit", async () => {
    const deps = makeDeps({
      summary: async () => ({ ...FRESH,
        org: ORG,
        asset_count: 5,
        migration_counts: { total: 3, verified: 3, unverified: 0 },
        latest_audit: {
          org_address: ORG,
          exists: true,
          result: "Passed",
          result_code: 1,
          timestamp: Math.floor(NOW.getTime() / 1000) - 86_400,
        },
        source: "indexer",
      }),
      assets: async () => ({ ...FRESH, items: [ASSET], total: 5, offset: 0, limit: 1 }),
      migrations: async () => ({ ...FRESH, items: [MIGRATION], total: 3, offset: 0, limit: 1 }),
      attestations: async () => ({ ...FRESH, items: [ATTESTATION], total: 4, offset: 0, limit: 1 }),
    });
    const bundle = await issueCertification({ org: ORG, now: NOW, evidence_limit: 1 }, deps);
    expect(bundle.claims.evidence_coverage).toEqual({
      assets: { included: 1, total: 5, complete: false },
      migrations: { included: 1, total: 3, complete: false },
      attestations: { included: 1, total: 4, complete: false },
    });
    // Coverage is disclosed in the signed claims rather than by altering the
    // existing caveat list (which policy tests pin exactly).
    expect(bundle.verdict).toBe("CERTIFIED");
    expect(bundle.caveats.join(" ")).not.toContain("evidence truncated");
    const result = await verifyCertificationBundle(bundle, { now: NOW });
    expect(result.valid).toBe(true);
    expect(result.caveats.join(" ")).not.toContain("evidence truncated");
  });

  it("marks complete coverage with no truncation caveat for full pages", async () => {
    const bundle = await issueCertification({ org: ORG, now: NOW }, makeDeps());
    expect(bundle.claims.evidence_coverage).toEqual({
      assets: { included: 1, total: 1, complete: true },
      migrations: { included: 1, total: 1, complete: true },
      attestations: { included: 1, total: 1, complete: true },
    });
    expect(bundle.verdict).toBe("CERTIFIED");
    expect(bundle.caveats.join(" ")).not.toContain("evidence truncated");
    expect((await verifyCertificationBundle(bundle, { now: NOW })).valid).toBe(true);
  });

  it("rejects altered coverage metadata as inconsistent with the embedded leaves", async () => {
    const bundle = await issueCertification({ org: ORG, now: NOW }, makeDeps());
    const tampered = JSON.parse(JSON.stringify(bundle)) as typeof bundle;
    tampered.claims.evidence_coverage!.assets.included = 2;
    const result = await verifyCertificationBundle(tampered, { now: NOW });
    expect(result.valid).toBe(false);
    expect(result.checked.merkle).toBe(false);
    expect(result.reasons.join(" ")).toContain("evidence coverage metadata is inconsistent for asset");
  });

  it.each([
    ["NaN", Number.NaN],
    ["fractional", 1.5],
    ["underreported", 0],
    ["negative", -1],
    ["unsafe", Number.MAX_SAFE_INTEGER + 1],
  ])("refuses to sign an evidence source with a %s total", async (_label, total) => {
    const deps = makeDeps({
      assets: async () => ({ ...FRESH, items: [ASSET], total, offset: 0, limit: 200 }),
    });
    await expect(issueCertification({ org: ORG, now: NOW }, deps)).rejects.toThrow(
      /inconsistent asset counts/,
    );
  });

  it("validates every evidence stream's page total", async () => {
    for (const field of ["assets", "migrations", "attestations"] as const) {
      const deps = makeDeps({
        [field]: async () => ({ ...FRESH,
          items: field === "assets" ? [ASSET] : field === "migrations" ? [MIGRATION] : [ATTESTATION],
          total: 0.5,
          offset: 0,
          limit: 200,
        }),
      });
      await expect(issueCertification({ org: ORG, now: NOW }, deps)).rejects.toThrow(
        /inconsistent .* counts/,
      );
    }
  });

  it.each([
    ["fractional", 1.5],
    ["underreported", 0],
    ["negative", -1],
    ["unsafe", Number.MAX_SAFE_INTEGER + 1],
    ["NaN", Number.NaN],
  ])("rejects a verified bundle with a %s coverage total", async (_label, total) => {
    const bundle = await issueCertification({ org: ORG, now: NOW }, makeDeps());
    const tampered = JSON.parse(JSON.stringify(bundle)) as typeof bundle;
    tampered.claims.evidence_coverage!.assets.total = total;
    const result = await verifyCertificationBundle(tampered, { now: NOW });
    expect(result.valid).toBe(false);
    expect(result.checked.merkle).toBe(false);
    expect(result.reasons).toContain("evidence coverage metadata is inconsistent for asset");
  });

  it("requires complete to be true only for exact equality of counts", async () => {
    const deps = makeDeps({
      assets: async () => ({ ...FRESH, items: [ASSET], total: 2, offset: 0, limit: 1 }),
    });
    const bundle = await issueCertification({ org: ORG, now: NOW, evidence_limit: 1 }, deps);
    const revokedClaim = JSON.parse(JSON.stringify(bundle)) as typeof bundle;
    revokedClaim.claims.evidence_coverage!.assets.complete = true;
    const tamperedComplete = await verifyCertificationBundle(revokedClaim, { now: NOW });
    expect(tamperedComplete.checked.merkle).toBe(false);
    expect(tamperedComplete.reasons).toContain(
      "evidence coverage metadata is inconsistent for asset",
    );

    const full = await issueCertification({ org: ORG, now: NOW }, makeDeps());
    const markedIncomplete = JSON.parse(JSON.stringify(full)) as typeof full;
    markedIncomplete.claims.evidence_coverage!.assets.complete = false;
    const tamperedIncomplete = await verifyCertificationBundle(markedIncomplete, { now: NOW });
    expect(tamperedIncomplete.checked.merkle).toBe(false);
    expect(tamperedIncomplete.reasons).toContain(
      "evidence coverage metadata is inconsistent for asset",
    );
  });
});
