import { describe, it, expect, beforeEach, vi } from "vitest";
import { BaseError, ContractFunctionRevertedError, encodeErrorResult, type Abi } from "viem";

const rpc = vi.hoisted(() => ({
  readContract: vi.fn(),
  getBlockNumber: vi.fn(),
  addresses: {
    revocationAnchor: `0x${"11".repeat(20)}`,
    policyCommitment: `0x${"22".repeat(20)}`,
    schemaRegistry: `0x${"33".repeat(20)}`,
    trustAnchorRegistry: `0x${"44".repeat(20)}`,
  },
}));

vi.mock("../src/config.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    CONTRACTS: {
      ...(actual.CONTRACTS as Record<string, unknown>),
      ...rpc.addresses,
    },
  };
});

vi.mock("../src/services/rpc-pool.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    getPublicClient: () => ({
      readContract: rpc.readContract,
      getBlockNumber: rpc.getBlockNumber,
    }),
  };
});

const Fastify = (await import("fastify")).default;
const { registerReadRoutes } = await import("../src/routes/read.js");
const { RevocationAnchorAbi, PolicyCommitmentAbi, SchemaRegistryAbi } =
  await import("../src/lib/abis.js");

const ISSUER = `0x${"aa".repeat(20)}`;
const ZERO_ROOT = `0x${"00".repeat(32)}`;
const ROOT = `0x${"ab".repeat(32)}`;
const POLICY_HASH = `0x${"cd".repeat(32)}`;
const SCHEMA_HASH = `0x${"ef".repeat(32)}`;

async function makeApp() {
  const app = Fastify({ logger: false });
  await app.register(registerReadRoutes);
  return app;
}

function wrappedRevert(
  abi: Abi,
  errorName: string,
  args: readonly unknown[],
  functionName: string,
): BaseError {
  const data = encodeErrorResult({
    abi,
    errorName: errorName as never,
    args: args as never,
  });
  const reverted = new ContractFunctionRevertedError({ abi, data, functionName });
  return new BaseError(`${functionName} execution failed`, { cause: reverted });
}

describe("QT-67 — unavailable blockchain reads fail explicitly", () => {
  beforeEach(() => {
    rpc.readContract.mockReset();
    rpc.getBlockNumber.mockReset().mockResolvedValue(123_456n);
  });

  it.each([
    ["revocation", `/v1/revocation/${ISSUER}`],
    ["policy", "/v1/policies/pqc-policy/versions/2"],
    ["schema", "/v1/schemas/pqc-schema"],
    ["trust-anchor", `/v1/trust-anchors/${ISSUER}`],
  ])("returns 503 for an RPC outage on the %s read", async (_name, url) => {
    rpc.readContract.mockRejectedValue(
      new Error("HTTP request failed https://rpc.example.test/?apikey=super-secret"),
    );
    const app = await makeApp();
    const res = await app.inject({ method: "GET", url });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toMatchObject({ code: "chain_read_unavailable" });
    expect(res.body).not.toContain("super-secret");
    expect(res.body).not.toContain("rpc.example.test");
    expect(res.json()).not.toHaveProperty("current_root");
    expect(res.json()).not.toHaveProperty("accredited");
    await app.close();
  });

  it("returns 503 when the freshness block read is unavailable", async () => {
    rpc.readContract.mockResolvedValue({
      issuerDid: "did:qtrust:issuer",
      currentRoot: ROOT,
      previousRoot: ZERO_ROOT,
      lastUpdated: 1n,
      active: true,
    });
    rpc.getBlockNumber.mockRejectedValue(new Error("RPC timeout"));
    const app = await makeApp();
    const res = await app.inject({ method: "GET", url: `/v1/revocation/${ISSUER}` });
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe("chain_read_unavailable");
    await app.close();
  });

  it("returns the revocation root with as_of_block when the read succeeds", async () => {
    rpc.readContract.mockResolvedValue({
      issuerDid: "did:qtrust:issuer",
      currentRoot: ROOT,
      previousRoot: ZERO_ROOT,
      lastUpdated: 1n,
      active: true,
    });
    const app = await makeApp();
    const res = await app.inject({ method: "GET", url: `/v1/revocation/${ISSUER}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      issuer: ISSUER,
      current_root: ROOT,
      configured: true,
      as_of_block: "123456",
    });
    expect(rpc.readContract.mock.calls[0]?.[0]).toMatchObject({ blockNumber: 123_456n });
    await app.close();
  });

  it("returns 404 only for the contract-defined IssuerNotRegistered revert", async () => {
    rpc.readContract.mockRejectedValue(
      wrappedRevert(RevocationAnchorAbi as Abi, "IssuerNotRegistered", [ISSUER], "getIssuer"),
    );
    const app = await makeApp();
    const res = await app.inject({ method: "GET", url: `/v1/revocation/${ISSUER}` });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({
      issuer: ISSUER,
      code: "issuer_not_registered",
    });
    expect(res.json()).not.toHaveProperty("current_root");
    await app.close();
  });

  it("returns a policy version with as_of_block and maps PolicyNotFound to 404", async () => {
    const app = await makeApp();
    rpc.readContract.mockResolvedValue({
      policyId: "pqc-policy",
      version: 2n,
      policyHash: POLICY_HASH,
      policyURI: "ipfs://policy",
      committedBy: ISSUER,
      timestamp: 1_700_000_000n,
      active: true,
    });
    const ok = await app.inject({ method: "GET", url: "/v1/policies/pqc-policy/versions/2" });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({
      policy_id: "pqc-policy",
      version: 2,
      policy_hash: POLICY_HASH,
      configured: true,
      as_of_block: "123456",
    });

    rpc.readContract.mockRejectedValueOnce(
      wrappedRevert(
        PolicyCommitmentAbi as Abi,
        "PolicyNotFound",
        ["missing-policy"],
        "getPolicyVersion",
      ),
    );
    const missing = await app.inject({
      method: "GET",
      url: "/v1/policies/missing-policy/versions/7",
    });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({
      policy_id: "missing-policy",
      version: 7,
      code: "policy_not_found",
    });
    await app.close();
  });

  it("returns 404 for an absent schema instead of a 200 not-found note", async () => {
    rpc.readContract.mockResolvedValue({ latestVersion: 0n, totalVersions: 0n, exists: false });
    const app = await makeApp();
    const res = await app.inject({ method: "GET", url: "/v1/schemas/absent-schema" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({
      schema_id: "absent-schema",
      configured: true,
      exists: false,
      code: "schema_not_found",
      as_of_block: "123456",
    });
    await app.close();
  });

  it("returns a schema with as_of_block when both registry reads succeed", async () => {
    rpc.readContract
      .mockResolvedValueOnce({ latestVersion: 3n, totalVersions: 3n, exists: true })
      .mockResolvedValueOnce({
        schemaId: "pqc-schema",
        version: 3n,
        schemaHash: SCHEMA_HASH,
        schemaURI: "ipfs://schema",
        schemaType: "pqc-asset",
        registeredBy: ISSUER,
        timestamp: 1_700_000_000n,
        active: true,
      });
    const app = await makeApp();
    const res = await app.inject({ method: "GET", url: "/v1/schemas/pqc-schema" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      schema_id: "pqc-schema",
      version: 3,
      schema_hash: SCHEMA_HASH,
      configured: true,
      as_of_block: "123456",
    });
    await app.close();
  });

  it("reports a false accreditation as a successful authoritative result", async () => {
    rpc.readContract.mockResolvedValue(false);
    const app = await makeApp();
    const res = await app.inject({ method: "GET", url: `/v1/trust-anchors/${ISSUER}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      issuer: ISSUER,
      accredited: false,
      configured: true,
      as_of_block: "123456",
    });
    await app.close();
  });

  it("rejects malformed policy version input with 400", async () => {
    const app = await makeApp();
    const res = await app.inject({ method: "GET", url: "/v1/policies/pqc-policy/versions/not-a-number" });
    expect(res.statusCode).toBe(400);
    expect(rpc.readContract).not.toHaveBeenCalled();
    await app.close();
  });
});
