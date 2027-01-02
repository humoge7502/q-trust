import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * QT-69 review: the relayer per-org budget bucket must come from the
 * authenticated org binding, never from the caller's declared orgDid alias.
 * A credential bound to `did:qtrust:org:tenant-a` may declare an authorised
 * descendant or address alias for the scope check; each must be charged to
 * the same tenant bucket, and equivalent address/DID spellings must
 * canonicalize to the same key.
 */

const TX_HASH = `0x${"ab".repeat(32)}`;
const CBOM_HASH = `0x${"cd".repeat(32)}`;
const ORG_ADDR = "0x11111111111111111111111111111111111111ab";

const calls = vi.hoisted(() => ({
  registerCBOM: vi.fn(),
  attestProduct: vi.fn(),
  recordMigration: vi.fn(),
}));

vi.mock("../src/services/attestation.js", () => ({
  registerCBOM: calls.registerCBOM,
  attestProduct: calls.attestProduct,
  recordMigration: calls.recordMigration,
  relayerAddress: () => "0x00000000000000000000000000000000000000aa",
}));

const { registerWriteRoutes } = await import("../src/routes/write.js");

const OPERATOR_KEY = "scope-operator-key-1";
const DID_KEY = "scope-did-tenant-key-1";
const ADDR_KEY = "scope-addr-tenant-key-1";
const KEYS = [
  OPERATOR_KEY,
  `${DID_KEY}=did:qtrust:org:tenant-a`,
  `${ADDR_KEY}=${ORG_ADDR}`,
].join(", ");

let app: FastifyInstance;
const savedKeys = process.env.QTRUST_API_KEYS;
const savedRedis = process.env.QTRUST_REDIS_URL;
const savedRedis2 = process.env.REDIS_URL;

beforeAll(async () => {
  const { default: Fastify } = await import("fastify");
  app = Fastify({ logger: false });
  await app.register(registerWriteRoutes);
  await app.ready();
});

afterAll(async () => {
  if (app) await app.close();
  if (savedKeys === undefined) delete process.env.QTRUST_API_KEYS;
  else process.env.QTRUST_API_KEYS = savedKeys;
  if (savedRedis === undefined) delete process.env.QTRUST_REDIS_URL;
  else process.env.QTRUST_REDIS_URL = savedRedis;
  if (savedRedis2 === undefined) delete process.env.REDIS_URL;
  else process.env.REDIS_URL = savedRedis2;
});

beforeEach(() => {
  vi.clearAllMocks();
  process.env.QTRUST_API_KEYS = KEYS;
  delete process.env.QTRUST_REDIS_URL;
  delete process.env.REDIS_URL;
  calls.registerCBOM.mockResolvedValue({ txHash: TX_HASH });
  calls.attestProduct.mockResolvedValue({ txHash: TX_HASH });
  calls.recordMigration.mockResolvedValue({ txHash: TX_HASH });
});

async function writeAsset(key: string, orgDid: string): Promise<string> {
  const res = await app.inject({
    method: "POST",
    url: "/v1/write/assets",
    headers: { "x-api-key": key },
    payload: { cbomHash: CBOM_HASH, metadataURI: "ipfs://budget-scope", orgDid },
  });
  expect(res.statusCode).toBe(200);
  const options = calls.registerCBOM.mock.calls.at(-1)?.[1] as { budgetScope?: string } | undefined;
  expect(options?.budgetScope).toBeTypeOf("string");
  return options!.budgetScope!;
}

describe("QT-69 relayer budget scope derivation", () => {
  it("charges an org-bound DID credential to its binding, not a declared descendant alias", async () => {
    const base = await writeAsset(DID_KEY, "did:qtrust:org:tenant-a");
    const descendant = await writeAsset(DID_KEY, "did:qtrust:org:tenant-a:bucket-1");
    expect(base).toBe("org:did:qtrust:org:tenant-a");
    expect(descendant).toBe(base);
    expect(calls.registerCBOM).toHaveBeenCalledTimes(2);
  });

  it("canonicalizes an address-bound tenant's bare address and did:ethr alias to one bucket", async () => {
    const bare = await writeAsset(ADDR_KEY, ORG_ADDR);
    const alias = await writeAsset(ADDR_KEY, `did:ethr:${ORG_ADDR}`);
    expect(bare).toBe(`org:${ORG_ADDR}`);
    expect(alias).toBe(bare);
  });

  it("canonicalizes equivalent declared forms for an unbound operator key", async () => {
    const bare = await writeAsset(OPERATOR_KEY, ORG_ADDR);
    const alias = await writeAsset(OPERATOR_KEY, `did:ethr:${ORG_ADDR}`);
    const checksum = await writeAsset(OPERATOR_KEY, `0x${ORG_ADDR.slice(2).toUpperCase()}`);
    expect(bare).toBe(`org:${ORG_ADDR}`);
    expect(alias).toBe(bare);
    expect(checksum).toBe(bare);
  });
});
