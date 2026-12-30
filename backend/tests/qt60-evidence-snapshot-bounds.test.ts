import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it } from "vitest";

const TEST_DIR = mkdtempSync(path.join(tmpdir(), "qtrust-qt60-snapshot-"));
const ROUTES_FILE = path.join(TEST_DIR, "routes.jsonl");
process.env.QTRUST_EVIDENCE_DB_PATH = ROUTES_FILE;
process.env.QTRUST_API_KEYS = "qt60-snapshot-operator";
process.env.QTRUST_EVIDENCE_REGISTRY_ADDRESS = "0x0000000000000000000000000000000000000000";

const {
  createEvidenceStore,
  computeIntegrityHash,
  CURRENT_LEDGER_VERSION,
  GENESIS_HASH,
  clearChainVerifyCacheForTests,
  evidenceStore,
  verifyBatchedEntries,
} = await import("../src/services/evidence-store.js");
const { registerScannerRoutes } = await import("../src/routes/scanner.js");

type LedgerEntry = Awaited<ReturnType<typeof evidenceStore.append>>;

function freshStore(name: string) {
  process.env.QTRUST_EVIDENCE_DB_PATH = path.join(TEST_DIR, `${name}.jsonl`);
  return createEvidenceStore("");
}

function makeChain(
  startIndex: number,
  count: number,
  initialPreviousHash = startIndex === 0 ? GENESIS_HASH : "a".repeat(64),
): LedgerEntry[] {
  const entries: LedgerEntry[] = [];
  let previousHash = initialPreviousHash;
  for (let i = 0; i < count; i += 1) {
    const base: Omit<LedgerEntry, "integrityHash"> = {
      version: CURRENT_LEDGER_VERSION,
      data: { scanTarget: `retained-${startIndex + i}` },
      previousHash,
      chainIndex: startIndex + i,
    };
    const entry: LedgerEntry = {
      ...base,
      integrityHash: computeIntegrityHash(base),
    };
    entries.push(entry);
    previousHash = entry.integrityHash;
  }
  return entries;
}

afterEach(() => {
  process.env.QTRUST_EVIDENCE_DB_PATH = ROUTES_FILE;
  clearChainVerifyCacheForTests();
});

afterAll(() => {
  rmSync(TEST_DIR, { recursive: true, force: true });
  delete process.env.QTRUST_EVIDENCE_DB_PATH;
  delete process.env.QTRUST_API_KEYS;
  delete process.env.QTRUST_EVIDENCE_REGISTRY_ADDRESS;
});

describe("QT-60 evidence verification snapshots", () => {
  it("leaves concurrent appends during verification for the next pass", async () => {
    const store = freshStore("concurrent");
    for (let i = 0; i < 3; i += 1) {
      await store.append({ scanTarget: `initial-${i}` });
    }

    // verifyBatched captures its head before its first read. Starting it and
    // then appending deterministically races the writer between capture and
    // the bounded batch reads, as a concurrent API instance would.
    const inFlight = store.verifyBatched({ batchSize: 1 });
    const appended = await store.append({ scanTarget: "concurrent-3" });
    const firstPass = await inFlight;

    expect(appended.chainIndex).toBe(3);
    expect(firstPass).toMatchObject({
      valid: true,
      chainLength: 3,
      snapshotThroughIndex: 2,
      verifiedThroughIndex: 2,
    });
    expect(firstPass.head?.chainIndex).toBe(2);

    const nextPass = await store.verifyBatched({ batchSize: 2 });
    expect(nextPass).toMatchObject({
      valid: true,
      chainLength: 4,
      snapshotThroughIndex: 3,
      verifiedThroughIndex: 3,
    });
    expect(nextPass.head?.chainIndex).toBe(3);
  });

  it("reports fixed bounds for empty, truncated, and unreachable ranges", async () => {
    const emptyStore = freshStore("empty-range");
    const empty = await emptyStore.verifyBatched({ batchSize: 2 });
    expect(empty).toEqual({
      valid: true,
      chainLength: 0,
      head: null,
      snapshotThroughIndex: null,
      verifiedThroughIndex: null,
    });

    const store = freshStore("ranges");
    for (let i = 0; i < 5; i += 1) {
      await store.append({ scanTarget: `range-${i}` });
    }

    const truncated = await store.verifyBatched({ batchSize: 2, throughChainIndex: 2 });
    expect(truncated).toMatchObject({
      valid: true,
      chainLength: 3,
      snapshotThroughIndex: 2,
      verifiedThroughIndex: 2,
    });
    expect(truncated.head?.chainIndex).toBe(2);

    const explicitEmpty = await store.verifyBatched({ throughChainIndex: null });
    expect(explicitEmpty).toMatchObject({
      valid: true,
      chainLength: 0,
      head: null,
      snapshotThroughIndex: null,
      verifiedThroughIndex: null,
    });

    const beyondHead = await store.verifyBatched({ batchSize: 2, throughChainIndex: 9 });
    expect(beyondHead).toMatchObject({
      valid: false,
      reason: "chain_index_mismatch",
      failedIndex: 9,
      chainLength: 5,
      head: { chainIndex: 4 },
      snapshotThroughIndex: 9,
      verifiedThroughIndex: 4,
    });

    const full = await store.verifyBatched({ batchSize: 2 });
    expect(full).toMatchObject({
      valid: true,
      chainLength: 5,
      snapshotThroughIndex: 4,
      verifiedThroughIndex: 4,
    });

    await expect(store.verifyBatched({ throughChainIndex: -1 })).rejects.toBeInstanceOf(
      RangeError,
    );
  });

  it("accepts a retained suffix but rejects a bound below its first index", async () => {
    const file = path.join(TEST_DIR, "truncated-prefix.jsonl");
    const retained = makeChain(5, 2);
    writeFileSync(file, `${retained.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
    process.env.QTRUST_EVIDENCE_DB_PATH = file;
    const store = createEvidenceStore("");

    const full = await store.verifyBatched({ batchSize: 1 });
    expect(full).toMatchObject({
      valid: true,
      chainLength: 2,
      snapshotThroughIndex: 6,
      verifiedThroughIndex: 6,
    });
    expect(full.head?.chainIndex).toBe(6);

    const partial = await store.verifyBatched({ throughChainIndex: 5 });
    expect(partial).toMatchObject({
      valid: true,
      chainLength: 1,
      head: { chainIndex: 5 },
      snapshotThroughIndex: 5,
      verifiedThroughIndex: 5,
    });

    const unreachable = await store.verifyBatched({ throughChainIndex: 4 });
    expect(unreachable).toMatchObject({
      valid: false,
      reason: "chain_index_mismatch",
      failedIndex: 4,
      chainLength: 0,
      head: null,
      snapshotThroughIndex: 4,
      verifiedThroughIndex: null,
    });
  });

  it("reads capped batches only through the pinned upper bound", async () => {
    const entries = makeChain(0, 5);
    const readCalls: Array<{ after: number; limit: number; throughIndex: number }> = [];

    const result = await verifyBatchedEntries(2, 2, async (after, limit, throughIndex) => {
      readCalls.push({ after, limit, throughIndex });
      if (readCalls.length === 1) {
        const last = entries[entries.length - 1];
        const base: Omit<LedgerEntry, "integrityHash"> = {
          version: CURRENT_LEDGER_VERSION,
          data: { scanTarget: "concurrent-5" },
          previousHash: last.integrityHash,
          chainIndex: 5,
        };
        entries.push({ ...base, integrityHash: computeIntegrityHash(base) });
      }
      return entries
        .filter((entry) => entry.chainIndex > after && entry.chainIndex <= throughIndex)
        .slice(0, limit);
    });

    expect(result).toMatchObject({
      valid: true,
      chainLength: 3,
      head: { chainIndex: 2 },
      snapshotThroughIndex: 2,
      verifiedThroughIndex: 2,
    });
    expect(readCalls).toEqual([
      { after: -1, limit: 2, throughIndex: 2 },
      { after: 1, limit: 2, throughIndex: 2 },
    ]);

    const minLimits: number[] = [];
    await verifyBatchedEntries(3, 0, async (after, limit, throughIndex) => {
      minLimits.push(limit);
      return entries
        .filter((entry) => entry.chainIndex > after && entry.chainIndex <= throughIndex)
        .slice(0, limit);
    });
    expect(minLimits).toEqual([1, 1, 1, 1]);

    const maxLimits: number[] = [];
    await verifyBatchedEntries(3, 999_999, async (after, limit, throughIndex) => {
      maxLimits.push(limit);
      return entries
        .filter((entry) => entry.chainIndex > after && entry.chainIndex <= throughIndex)
        .slice(0, limit);
    });
    expect(maxLimits).toEqual([5000]);
  });

  it("reports the fixed snapshot on the verify route and rejects a post-snapshot entry", async () => {
    const initial = await evidenceStore.append({ scanTarget: "route-initial" });
    const concurrentBase: Omit<LedgerEntry, "integrityHash"> = {
      version: CURRENT_LEDGER_VERSION,
      data: { scanTarget: "route-concurrent" },
      previousHash: initial.integrityHash,
      chainIndex: initial.chainIndex + 1,
    };
    const expectedConcurrent: LedgerEntry = {
      ...concurrentBase,
      integrityHash: computeIntegrityHash(concurrentBase),
    };
    const originalVerifyBatched = evidenceStore.verifyBatched;
    let concurrentEntry: LedgerEntry | null = null;

    evidenceStore.verifyBatched = async (options) => {
      const snapshot = await originalVerifyBatched(options);
      concurrentEntry = await evidenceStore.append({ scanTarget: "route-concurrent" });
      return snapshot;
    };

    const { default: Fastify } = await import("fastify");
    const app = Fastify({ logger: false });
    await app.register(registerScannerRoutes);
    try {
      const first = await app.inject({
        method: "POST",
        url: "/v1/evidence/verify",
        payload: { ledger: expectedConcurrent },
      });
      expect(concurrentEntry).toEqual(expectedConcurrent);
      expect(first.statusCode).toBe(200);
      expect(first.json()).toMatchObject({
        valid: false,
        reason: "entry_outside_verified_snapshot",
        snapshotThroughIndex: 0,
        verifiedThroughIndex: 0,
      });

      evidenceStore.verifyBatched = originalVerifyBatched;
      const next = await app.inject({
        method: "POST",
        url: "/v1/evidence/verify",
        payload: { ledger: expectedConcurrent },
      });
      expect(next.statusCode).toBe(200);
      expect(next.json()).toMatchObject({
        valid: true,
        chainLength: 2,
        snapshotThroughIndex: 1,
        verifiedThroughIndex: 1,
      });
    } finally {
      evidenceStore.verifyBatched = originalVerifyBatched;
      await app.close();
    }
  });
});
