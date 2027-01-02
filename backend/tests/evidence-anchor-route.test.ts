import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * QT-20 fail-closed responses from POST /v1/evidence/verify.
 *
 * Neither branch had ever executed: every other test runs with
 * CONTRACTS.evidenceRegistry at the zero address, so `anchorConfigured()`
 * returns false and the comparison block is skipped entirely.
 *
 * The store is replaced rather than populated. The handler only reads list()
 * and find(); the real hashing helpers stay real, so a submitted ledger still
 * has to hash correctly to reach the anchor block at all. Populating a real
 * store would add a database dependency without testing anything the anchor
 * comparison cares about.
 */
const TEST_DIR = mkdtempSync(path.join(tmpdir(), "qtrust-anchor-route-"));
process.env.QTRUST_EVIDENCE_DB_PATH = path.join(TEST_DIR, "chain.jsonl");
process.env.QTRUST_EVIDENCE_REGISTRY_ADDRESS = "0x1111111111111111111111111111111111111111";
process.env.QTRUST_RELAYER_PRIVATE_KEY =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d";

const { readContract } = vi.hoisted(() => ({ readContract: vi.fn() }));

const stubStore = vi.hoisted(() => ({
  mode: "jsonl",
  list: vi.fn(),
  find: vi.fn(),
  head: vi.fn(),
  count: vi.fn(),
  listRecent: vi.fn(),
  append: vi.fn(),
}));

vi.mock("../src/services/rpc-pool.js", () => ({
  getPublicClient: () => ({ readContract }),
  getWalletClient: () => ({ writeContract: vi.fn() }),
  getPooledClient: () => ({ readContract }),
}));

vi.mock("../src/services/evidence-store.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/services/evidence-store.js")>();
  return Object.assign({}, actual, { evidenceStore: stubStore as never });
});

const { registerScannerRoutes } = await import("../src/routes/scanner.js");
const { computeIntegrityHash, CURRENT_LEDGER_VERSION } =
  await import("../src/services/evidence-store.js");

afterAll(() => {
  rmSync(TEST_DIR, { recursive: true, force: true });
  delete process.env.QTRUST_EVIDENCE_DB_PATH;
  delete process.env.QTRUST_EVIDENCE_REGISTRY_ADDRESS;
  delete process.env.QTRUST_RELAYER_PRIVATE_KEY;
});

/** A hash-valid entry: otherwise the handler stops at integrity_hash_mismatch. */
function makeLedger() {
  const entry = {
    version: CURRENT_LEDGER_VERSION,
    data: {
      scanResultHash: "ab".repeat(32),
      scanTarget: "anchor-test",
      findingsCount: 1,
      riskSummary: { totalFindings: 1, critical: 1 },
      timestamp: "2026-01-01T00:00:00.000Z",
    },
    previousHash: "0".repeat(64),
    chainIndex: 0,
  };
  return { ...entry, integrityHash: computeIntegrityHash(entry) };
}

async function makeApp() {
  const { default: Fastify } = await import("fastify");
  const app = Fastify({ logger: false });
  await app.register(registerScannerRoutes);
  return app;
}

describe("evidence verify: anchor comparison (QT-20)", () => {
  beforeEach(() => {
    readContract.mockReset();
    stubStore.list.mockReset();
    stubStore.find.mockReset();
  });

  it("returns chain_head_mismatch when the published anchor disagrees with the local head", async () => {
    const ledger = makeLedger();
    stubStore.list.mockResolvedValue([ledger]);
    stubStore.find.mockResolvedValue(ledger);

    // An anchor exists but names a different head: the shape a rewritten tail
    // produces once the chain has been recomputed to be self-consistent.
    readContract.mockImplementation(async (call: { functionName: string }) => {
      if (call.functionName === "getEvidenceByOwner") return [`0x${"aa".repeat(32)}`];
      if (call.functionName === "getEvidence") {
        return { evidenceRoot: `0x${"ef".repeat(32)}`, entryCount: 0n };
      }
      throw new Error(`unexpected readContract: ${call.functionName}`);
    });

    const app = await makeApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/evidence/verify",
      payload: { ledger },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ valid: false, reason: "chain_head_mismatch" });
    await app.close();
  });

  it("accepts a historical anchor whose index and hash remain in the local chain", async () => {
    const first = makeLedger();
    const secondEntry = {
      version: CURRENT_LEDGER_VERSION,
      data: {
        scanResultHash: "cd".repeat(32),
        scanTarget: "anchor-test-2",
        findingsCount: 1,
        riskSummary: { totalFindings: 1, critical: 0 },
        timestamp: "2026-01-02T00:00:00.000Z",
      },
      previousHash: first.integrityHash,
      chainIndex: 1,
    };
    const second = { ...secondEntry, integrityHash: computeIntegrityHash(secondEntry) };
    stubStore.list.mockResolvedValue([first, second]);
    stubStore.find.mockImplementation(async (index: number) =>
      index === 0 ? first : index === 1 ? second : null,
    );

    // The anchor was written at index 0; the chain has since advanced to index
    // 1. That must validate because the anchored entry is still in the chain.
    readContract.mockImplementation(async (call: { functionName: string }) => {
      if (call.functionName === "getEvidenceByOwner") return [`0x${"aa".repeat(32)}`];
      if (call.functionName === "getEvidence") {
        return { evidenceRoot: `0x${first.integrityHash}`, entryCount: 0n };
      }
      throw new Error(`unexpected readContract: ${call.functionName}`);
    });

    const app = await makeApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/evidence/verify",
      payload: { ledger: second },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      valid: true,
      chainLength: 2,
      anchored_through_index: 0,
      anchored_head_hash: first.integrityHash,
      unanchored_entries: 1,
      fully_anchored: false,
      anchor_freshness: "unanchored_tail",
    });
    await app.close();
  });

  it("marks a rewritten and rehashed suffix after the latest anchor as unanchored", async () => {
    const first = makeLedger();
    const rewrittenSecondEntry = {
      version: CURRENT_LEDGER_VERSION,
      data: {
        scanResultHash: "cd".repeat(32),
        scanTarget: "rewritten-tail",
        findingsCount: 3,
        riskSummary: { totalFindings: 3, critical: 3 },
        timestamp: "2026-01-02T00:00:00.000Z",
      },
      previousHash: first.integrityHash,
      chainIndex: 1,
    };
    const rewrittenSecond = {
      ...rewrittenSecondEntry,
      integrityHash: computeIntegrityHash(rewrittenSecondEntry),
    };
    const thirdEntry = {
      version: CURRENT_LEDGER_VERSION,
      data: {
        scanResultHash: "ef".repeat(32),
        scanTarget: "rewritten-tail-2",
        findingsCount: 4,
        riskSummary: { totalFindings: 4, critical: 4 },
        timestamp: "2026-01-03T00:00:00.000Z",
      },
      previousHash: rewrittenSecond.integrityHash,
      chainIndex: 2,
    };
    const third = { ...thirdEntry, integrityHash: computeIntegrityHash(thirdEntry) };

    // The attacker rewrote the suffix and recomputed every following hash.
    // The local chain is internally consistent and the anchored prefix still
    // matches, but two entries are outside the externally witnessed prefix.
    stubStore.list.mockResolvedValue([first, rewrittenSecond, third]);
    stubStore.find.mockImplementation(async (index: number) =>
      index === 0 ? first : index === 1 ? rewrittenSecond : index === 2 ? third : null,
    );
    readContract.mockImplementation(async (call: { functionName: string }) => {
      if (call.functionName === "getEvidenceByOwner") return [`0x${"aa".repeat(32)}`];
      if (call.functionName === "getEvidence") {
        return { evidenceRoot: `0x${first.integrityHash}`, entryCount: 0n };
      }
      throw new Error(`unexpected readContract: ${call.functionName}`);
    });

    const app = await makeApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/evidence/verify",
      payload: { ledger: third },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      valid: true,
      chainLength: 3,
      anchored_through_index: 0,
      anchored_head_hash: first.integrityHash,
      unanchored_entries: 2,
      fully_anchored: false,
      anchor_freshness: "unanchored_tail",
    });
    await app.close();
  });

  it("fails closed when the local chain has no head to compare with an anchor", async () => {
    stubStore.list.mockResolvedValue([]);
    stubStore.find.mockResolvedValue(null);
    readContract.mockImplementation(async (call: { functionName: string }) => {
      if (call.functionName === "getEvidenceByOwner") return [`0x${"aa".repeat(32)}`];
      if (call.functionName === "getEvidence") {
        return { evidenceRoot: `0x${"ef".repeat(32)}`, entryCount: 0n };
      }
      throw new Error(`unexpected readContract: ${call.functionName}`);
    });

    const app = await makeApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/evidence/verify",
      payload: { ledger: makeLedger() },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      valid: false,
      reason: "chain_head_mismatch",
      detail: "The local chain has no entries to verify against the published anchor",
    });
    await app.close();
  });

  it("rejects an anchor whose index is ahead of the local chain", async () => {
    const ledger = makeLedger();
    stubStore.list.mockResolvedValue([ledger]);
    stubStore.find.mockResolvedValue(ledger);
    readContract.mockImplementation(async (call: { functionName: string }) => {
      if (call.functionName === "getEvidenceByOwner") return [`0x${"aa".repeat(32)}`];
      if (call.functionName === "getEvidence") {
        return { evidenceRoot: `0x${"ef".repeat(32)}`, entryCount: 1n };
      }
      throw new Error(`unexpected readContract: ${call.functionName}`);
    });

    const app = await makeApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/evidence/verify",
      payload: { ledger },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      valid: false,
      reason: "chain_head_mismatch",
      detail: "The published anchor is ahead of the local chain",
    });
    await app.close();
  });

  it("returns evidence_anchor_unavailable rather than reporting the chain as unanchored", async () => {
    const ledger = makeLedger();
    stubStore.list.mockResolvedValue([ledger]);
    stubStore.find.mockResolvedValue(ledger);

    // Transport failure, not an absent anchor. Reporting this as
    // chain_head_not_anchored would tell an operator "you never anchored"
    // when the node is simply unreachable.
    readContract.mockRejectedValue(new Error("rpc down"));

    const app = await makeApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/evidence/verify",
      payload: { ledger },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ valid: false, reason: "evidence_anchor_unavailable" });
    await app.close();
  });

  it("returns chain_head_not_anchored when no anchor has been published", async () => {
    const ledger = makeLedger();
    stubStore.list.mockResolvedValue([ledger]);
    stubStore.find.mockResolvedValue(ledger);

    // Empty owner list: the registry is configured and reachable, but this
    // relayer has never anchored. Distinct from an outage — different remedy,
    // so it must not collapse into evidence_anchor_unavailable.
    readContract.mockImplementation(async (call: { functionName: string }) => {
      if (call.functionName === "getEvidenceByOwner") return [];
      throw new Error(`unexpected: ${call.functionName}`);
    });

    const app = await makeApp();
    const res = await app.inject({
      method: "POST",
      url: "/v1/evidence/verify",
      payload: { ledger },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ valid: false, reason: "chain_head_not_anchored" });
    await app.close();
  });
});
