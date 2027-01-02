import { beforeEach, describe, expect, it, vi } from "vitest";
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


const blockMock = vi.hoisted(() => vi.fn());

vi.mock("../src/services/rpc-pool.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/services/rpc-pool.js")>();
  const target = actual.getPublicClient() as unknown as object;
  const proxy = new Proxy(target, {
    get(obj, prop, receiver) {
      if (prop === "getBlock") return blockMock;
      return Reflect.get(obj, prop, receiver);
    },
  });
  return { ...actual, getPublicClient: () => proxy };
});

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

function makeDeps(): CertificationDeps {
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
  };
}

beforeEach(() => {
  blockMock.mockReset();
  process.env.QTRUST_VC_ISSUER_KEY = "11".repeat(32);
});

describe("QT-106 certification anchor lifecycle", () => {
  it("keeps ACTIVE and valid when the on-chain anchor matches", async () => {
    blockMock.mockResolvedValue({ hash: ANCHOR_HASH });
    const bundle = await issueCertification({ org: ORG, now: NOW }, makeDeps());
    const result = await verifyCertificationBundle(bundle, { now: NOW, check_chain: true });
    expect(result.chain_anchor).toBe("verified");
    expect(result.valid).toBe(true);
    expect(result.lifecycle_state).toBe("ACTIVE");
  });

  it("reports ANCHOR_MISMATCH and invalid when the anchor block hash differs", async () => {
    blockMock.mockResolvedValue({ hash: "0x" + "0".repeat(64) });
    const bundle = await issueCertification({ org: ORG, now: NOW }, makeDeps());
    const result = await verifyCertificationBundle(bundle, { now: NOW, check_chain: true });
    expect(result.chain_anchor).toBe("mismatch");
    expect(result.valid).toBe(false);
    expect(result.lifecycle_state).toBe("ANCHOR_MISMATCH");
    expect(result.reasons.join(" ")).toContain("anchored block hash does not match");
  });

  it("reports ANCHOR_UNAVAILABLE and invalid when the anchor cannot be fetched", async () => {
    blockMock.mockRejectedValue(new Error("rpc unavailable"));
    const bundle = await issueCertification({ org: ORG, now: NOW }, makeDeps());
    const result = await verifyCertificationBundle(bundle, { now: NOW, check_chain: true });
    expect(result.chain_anchor).toBe("unavailable");
    expect(result.valid).toBe(false);
    expect(result.lifecycle_state).toBe("ANCHOR_UNAVAILABLE");
    expect(result.reasons.join(" ")).toContain("could not fetch the anchored block");
  });
});
