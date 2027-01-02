import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { decodeEventLog, encodeAbiParameters, encodeEventTopics } from "viem";
import { AssetRegistryAbi } from "../src/lib/abis.js";
import { fanOut } from "../src/services/webhook.js";

const ORG_ADDRESS = "0x1111111111111111111111111111111111111111";
const VENDOR_ADDRESS = "0x2222222222222222222222222222222222222222";
const ORG_TWO_ADDRESS = "0x3333333333333333333333333333333333333333";
const STREAM_KEYS = [
  "assets",
  "assets.updated",
  "assets.retired",
  "attestations",
  "attestations.revoked",
  "migrations",
  "migrations.verified",
  "audits",
] as const;

/**
 * QT-07/QT-08 poll-loop contract:
 *  - logs from every stream are merged and applied in (block, logIndex)
 *    chain order (attest → revoke → re-attest ends NOT revoked);
 *  - a failed apply stops the batch and the cursor stays at the last good
 *    block instead of skipping past the failure;
 *  - upserts carry the (block_number, log_index) order guard and
 *    placeholder-fill expressions;
 *  - leader election: without the advisory lock this replica does not index;
 *  - start/stop are idempotent and a transient startup failure permits retry.
 */
const hoisted = vi.hoisted(() => ({
  calls: [] as { sql: string; params: unknown[] }[],
  lockGranted: true,
  leaseHeld: false,
  leaseLost: false,
  leaseEpoch: 0,
  leaseHolder: "",
  stateRows: [] as Array<{
    key: string;
    block: string;
    chain_id: number;
    scan_complete: boolean;
  }>,
  schemaReady: true,
  failOnBlock: -1,
  failOnBlockTimes: 1,
  head: 105n,
  getLogsThrows: false,
  logsByEvent: {} as Record<string, unknown[]>,
  getLogsCalls: [] as Array<{ eventName: string; fromBlock: string; toBlock: string }>,
  eventClaims: new Set<string>(),
  deadLetterAttempts: new Map<string, { attempts: number; status: string; blockNumber: string }>(),
  indexerSchemaReady: true,
  poolConfig: null as unknown,
  fanOut: vi.fn().mockResolvedValue(undefined),
  owners: new Map<string, string>(),
  leaseSchemaReady: true,
  processedBlocksSchemaReady: true,
  processedBlocks: [] as Array<{ block_number: string; block_hash: string }>,
  failRebuildDelete: false,
  canonicalHashes: {} as Record<string, string>,
  purgedCreatedBlocks: {} as Record<string, string[]>,
  reorgMigrationReady: true,
}));

vi.mock("pg", () => {
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    const text = String(sql);
    const recordedParams = (params ?? []) as unknown[];
    hoisted.calls.push({ sql: text, params: recordedParams });
    if (
      !hoisted.indexerSchemaReady &&
      text.includes("LIMIT 0") &&
      (text.includes("FROM indexer_events") || text.includes("FROM indexer_dead_letters"))
    ) {
      throw new Error('relation "indexer_events" does not exist');
    }
    if (text.includes("FROM indexer_leader_lease LIMIT 0")) {
      if (!hoisted.leaseSchemaReady) {
        throw new Error('relation "indexer_leader_lease" does not exist');
      }
      return { rows: [], rowCount: 0 };
    }
    if (text.includes("FROM processed_blocks LIMIT 0")) {
      if (!hoisted.processedBlocksSchemaReady) {
        throw new Error('relation "processed_blocks" does not exist');
      }
      return { rows: [], rowCount: 0 };
    }
    if (text.includes("INSERT INTO indexer_leader_lease")) {
      if (!hoisted.lockGranted || hoisted.leaseLost) return { rows: [], rowCount: 0 };
      hoisted.lockGranted = false;
      hoisted.leaseHeld = true;
      hoisted.leaseEpoch += 1;
      hoisted.leaseHolder = String(recordedParams[1]);
      return { rows: [{ lease_epoch: String(hoisted.leaseEpoch) }], rowCount: 1 };
    }
    if (text.includes("UPDATE indexer_leader_lease")) {
      if (text.includes("RETURNING lease_epoch")) {
        if (
          !hoisted.leaseHeld ||
          hoisted.leaseLost ||
          hoisted.leaseHolder !== String(recordedParams[1])
        ) {
          return { rows: [], rowCount: 0 };
        }
        return { rows: [{ lease_epoch: String(hoisted.leaseEpoch) }], rowCount: 1 };
      }
      if (
        hoisted.leaseHeld &&
        !hoisted.leaseLost &&
        hoisted.leaseHolder === String(recordedParams[1]) &&
        String(hoisted.leaseEpoch) === String(recordedParams[2])
      ) {
        hoisted.leaseHeld = false;
        hoisted.lockGranted = true;
      }
      return { rows: [], rowCount: 1 };
    }
    if (text.includes("SELECT lease_epoch FROM indexer_leader_lease")) {
      if (!hoisted.leaseHeld || hoisted.leaseLost) return { rows: [], rowCount: 0 };
      return { rows: [{ lease_epoch: String(hoisted.leaseEpoch) }], rowCount: 1 };
    }
    if (text.includes("SELECT 1 FROM indexer_leader_lease")) {
      const alive = hoisted.leaseHeld && !hoisted.leaseLost;
      return { rows: alive ? [{ "?column?": 1 }] : [], rowCount: alive ? 1 : 0 };
    }
    if (text.includes("pg_try_advisory_lock")) {
      return { rows: [{ locked: hoisted.lockGranted }], rowCount: 1 };
    }
    if (text.includes("SELECT key, chain_id, scan_complete FROM indexer_state LIMIT 0")) {
      if (!hoisted.schemaReady) {
        throw new Error('column "chain_id" does not exist');
      }
      return { rows: [], rowCount: 0 };
    }
    if (text.includes("SELECT key, block, chain_id, scan_complete FROM indexer_state")) {
      const keys = Array.isArray(recordedParams[0]) ? (recordedParams[0] as string[]) : null;
      const rows = keys
        ? hoisted.stateRows.filter((row) => keys.includes(row.key))
        : hoisted.stateRows;
      return { rows: rows.map((row) => ({ ...row })), rowCount: rows.length };
    }
    if (text.includes("SELECT block_number, block_hash FROM processed_blocks")) {
      return {
        rows: hoisted.processedBlocks.map((row) => ({ ...row })),
        rowCount: hoisted.processedBlocks.length,
      };
    }
    if (text.includes("INSERT INTO indexer_state")) {
      const key = String(recordedParams[0]);
      const block = String(recordedParams[1]);
      const chainId = Number(recordedParams.length === 3 ? recordedParams[2] : recordedParams[3]);
      const scanComplete =
        recordedParams.length === 5 ? recordedParams[4] === true : false;
      const row = { key, block, chain_id: chainId, scan_complete: scanComplete };
      const existing = hoisted.stateRows.findIndex((entry) => entry.key === key);
      if (existing >= 0) hoisted.stateRows[existing] = row;
      else hoisted.stateRows.push(row);
      return { rows: [], rowCount: 1 };
    }
    if (
      hoisted.failRebuildDelete &&
      text.startsWith("DELETE FROM assets WHERE block_number >= $1")
    ) {
      throw new Error("rebuild delete failed");
    }
    if (text.includes("SELECT created_block_number FROM")) {
      if (!hoisted.reorgMigrationReady) {
        throw new Error('column "created_block_number" does not exist');
      }
      return { rows: [], rowCount: 0 };
    }
    if (text.includes("FROM processed_blocks ORDER BY block_number DESC")) {
      const rows = [...hoisted.processedBlocks].sort(
        (a, b) => Number(b.block_number) - Number(a.block_number),
      );
      return { rows, rowCount: rows.length };
    }
    const purgeLookup =
      /^DELETE FROM (assets|attestations|migrations|audits) WHERE block_number >= \$1 RETURNING created_block_number$/.exec(
        text.trim(),
      );
    if (purgeLookup) {
      const rows = (hoisted.purgedCreatedBlocks[purgeLookup[1]!] ?? []).map(
        (created_block_number) => ({ created_block_number }),
      );
      return { rows, rowCount: rows.length };
    }
    const ownerLookup = /^SELECT (org_did|vendor_did) FROM (assets|attestations|migrations) WHERE (?:asset_id|attestation_id|migration_id)=\$1$/.exec(
      text.trim(),
    );
    if (ownerLookup) {
      const column = ownerLookup[1]!;
      const table = ownerLookup[2]!;
      const owner = hoisted.owners.get(`${table}:${String(recordedParams[0])}`);
      return { rows: owner ? [{ [column]: owner }] : [], rowCount: owner ? 1 : 0 };
    }
    if (
      text.includes("INSERT INTO attestations") &&
      hoisted.failOnBlock >= 0 &&
      hoisted.failOnBlockTimes > 0 &&
      String(recordedParams[recordedParams.length - 2]) === String(hoisted.failOnBlock)
    ) {
      hoisted.failOnBlockTimes -= 1;
      throw new Error("pg boom");
    }
    if (text.includes("INSERT INTO indexer_events")) {
      const key = recordedParams.slice(0, 4).join("|");
      if (hoisted.eventClaims.has(key)) return { rows: [], rowCount: 0 };
      hoisted.eventClaims.add(key);
      return { rows: [{ inserted: 1 }], rowCount: 1 };
    }
    if (text.includes("AS has_gap")) {
      return {
        rows: [{ has_gap: hoisted.deadLetterAttempts.size > 0 }],
        rowCount: 1,
      };
    }
    if (
      text.includes("FROM indexer_dead_letters") &&
      text.includes("WHERE status IN ('retrying', 'dead_lettered')") &&
      text.trim().startsWith("SELECT")
    ) {
      const rows = Array.from(hoisted.deadLetterAttempts.entries()).map(([key, value]) => {
        const [specKey, , txHash, logIndex] = key.split("|");
        return {
          spec_key: specKey,
          tx_hash: txHash,
          log_index: logIndex,
          block_number: value.blockNumber,
          status: value.status,
        };
      });
      return { rows, rowCount: rows.length };
    }
    if (text.trim().startsWith("DELETE FROM indexer_dead_letters")) {
      let removed = 0;
      for (const key of Array.from(hoisted.deadLetterAttempts.keys())) {
        const [specKey, , txHash, logIndex, blockNumber] = key.split("|");
        const matches =
          recordedParams.length === 1
            ? BigInt(blockNumber ?? "0") >= BigInt(String(recordedParams[0]))
            : specKey === String(recordedParams[0]) &&
              (txHash ?? "").toLowerCase() === String(recordedParams[1]).toLowerCase() &&
              logIndex === String(recordedParams[2]);
        if (matches) {
          hoisted.deadLetterAttempts.delete(key);
          removed += 1;
        }
      }
      return { rows: [], rowCount: removed };
    }
    if (text.includes("INSERT INTO indexer_dead_letters")) {
      const key = recordedParams.slice(0, 5).join("|");
      const attempts = (hoisted.deadLetterAttempts.get(key)?.attempts ?? 0) + 1;
      const maxAttempts = Number(recordedParams[7]);
      const status = attempts >= maxAttempts ? "dead_lettered" : "retrying";
      hoisted.deadLetterAttempts.set(key, {
        attempts,
        status,
        blockNumber: String(recordedParams[4]),
      });
      return { rows: [{ attempts, status }], rowCount: 1 };
    }
    if (text.includes("SELECT COUNT(*)::int AS count FROM assets")) {
      return { rows: [{ count: 0 }], rowCount: 1 };
    }
    if (text.includes("SELECT COUNT(*)::int AS total")) {
      return { rows: [{ total: 0, verified: 0, unverified: 0 }], rowCount: 1 };
    }
    if (text.includes("SELECT result, timestamp FROM audits")) {
      return { rows: [], rowCount: 0 };
    }
    return { rows: [], rowCount: 0 };
  });
  class Pool {
    constructor(config?: unknown) {
      hoisted.poolConfig = config;
    }
    connect = vi.fn().mockResolvedValue({ query, release: vi.fn() });
    query = query;
    end = vi.fn().mockResolvedValue(undefined);
    on = vi.fn();
    removeListener = vi.fn();
  }
  return { default: { Pool } };
});

vi.mock("../src/services/rpc-pool.js", () => ({
  getPublicClient: () => ({
    getBlockNumber: vi.fn(async () => hoisted.head),
    getLogs: vi.fn(async ({ event, fromBlock, toBlock }: { event: { name: string }; fromBlock: bigint; toBlock: bigint }) => {
      if (hoisted.getLogsThrows) throw new Error("rpc down");
      hoisted.getLogsCalls.push({
        eventName: event.name,
        fromBlock: fromBlock.toString(),
        toBlock: toBlock.toString(),
      });
      return hoisted.logsByEvent[event.name] ?? [];
    }),
    getBlock: vi.fn(async (args?: { blockNumber?: bigint }) => ({
      hash: hoisted.canonicalHashes[String(args?.blockNumber)] ?? "0xcanonical",
    })),
    watchEvent: vi.fn(),
  }),
  getWalletClient: vi.fn(),
}));

vi.mock("../src/services/webhook.js", () => ({
  fanOut: hoisted.fanOut,
}));

vi.mock("../src/lib/abis.js", async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>();
  return orig;
});

function log(block: number, logIndex: number, args: Record<string, unknown>) {
  return {
    blockNumber: BigInt(block),
    logIndex,
    transactionHash: `0xtx${block}-${logIndex}`,
    blockHash: `0xhash${block}`,
    args,
  };
}

describe("indexer poll loop (QT-07/QT-08)", () => {
  const originalEnv = process.env;
  let indexer: typeof import("../src/services/indexer.js") | undefined;

  beforeEach(() => {
    process.env = { ...originalEnv };
    process.env.QTRUST_PG_URL = "postgres://test";
    process.env.QTRUST_ASSET_REGISTRY_ADDRESS = "0x1111111111111111111111111111111111111111";
    process.env.QTRUST_VENDOR_REGISTRY_ADDRESS = "0x2222222222222222222222222222222222222222";
    process.env.QTRUST_MIGRATION_REGISTRY_ADDRESS = "0x3333333333333333333333333333333333333333";
    process.env.QTRUST_AUDIT_REGISTRY_ADDRESS = "0x4444444444444444444444444444444444444444";
    process.env.QTRUST_INDEXER_FROM_BLOCK = "100";
    process.env.QTRUST_INDEXER_POLL_MS = "1000";
    process.env.QTRUST_INDEXER_FOLLOWER_RETRY_MS = "60000";
    process.env.QTRUST_INDEXER_CONFIRMATION_DEPTH = "0";
    process.env.QTRUST_INDEXER_FANOUT_WINDOW = "12";
    process.env.QTRUST_INDEXER_MAX_APPLY_ATTEMPTS = "3";
    process.env.QTRUST_INDEXER_STATEMENT_TIMEOUT_MS = "15000";
    hoisted.calls.length = 0;
    hoisted.lockGranted = true;
    hoisted.leaseHeld = false;
    hoisted.leaseLost = false;
    hoisted.leaseEpoch = 0;
    hoisted.leaseHolder = "";
    hoisted.leaseSchemaReady = true;
    hoisted.processedBlocksSchemaReady = true;
    hoisted.stateRows = [];
    hoisted.getLogsCalls.length = 0;
    hoisted.schemaReady = true;
    hoisted.failOnBlock = -1;
    hoisted.failOnBlockTimes = 1;
    hoisted.head = 105n;
    hoisted.getLogsThrows = false;
    hoisted.logsByEvent = {};
    hoisted.processedBlocks = [];
    hoisted.canonicalHashes = {};
    hoisted.purgedCreatedBlocks = {};
    hoisted.reorgMigrationReady = true;
    hoisted.eventClaims.clear();
    hoisted.deadLetterAttempts.clear();
    hoisted.indexerSchemaReady = true;
    hoisted.poolConfig = null;
    vi.mocked(fanOut).mockReset();
    vi.mocked(fanOut).mockResolvedValue(undefined);
    hoisted.owners.clear();
    hoisted.failRebuildDelete = false;
  });

  afterEach(async () => {
    try {
      await indexer?.stopIndexer();
    } catch {
      // not started in this test
    }
    await new Promise((resolve) => setImmediate(resolve));
    process.env = originalEnv;
    vi.resetModules();
  });

  async function start() {
    // Prime the mocked webhook module before concurrent dynamic imports
    // race on its first evaluation after vi.resetModules().
    await import("../src/services/webhook.js");
    indexer = await import("../src/services/indexer.js");
    await indexer.startIndexer();
    return indexer;
  }

  async function flushFanOut() {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }

  async function waitForFanOut(expected: number) {
    for (let i = 0; i < 100; i++) {
      if (hoisted.fanOut.mock.calls.length >= expected) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }

  function attestationBlocks(): string[] {
    // Block number is the second-to-last param in every emitter shape
    // ([...fields, txHash, blockNumber, logIndex]).
    return hoisted.calls
      .filter((c) => c.sql.includes("INSERT INTO attestations"))
      .map((c) => String(c.params[c.params.length - 2]));
  }

  it("applies merged logs in chain order across streams", async () => {
    hoisted.logsByEvent = {
      CBOMRegistered: [
        log(100, 1, {
          assetId: "0xasset1",
          orgDid: "0xorg1",
          cbomHash: "0xhash",
          metadataURI: "",
          timestamp: 1700000000,
        }),
      ],
      ProductAttested: [
        log(100, 5, {
          attestationId: "0xatt1",
          vendorDid: "0xv",
          productId: "p",
          version: "1",
          algorithm: "RSA",
          supported: true,
          evidenceURI: "",
          timestamp: 1700000000,
        }),
        log(104, 2, {
          attestationId: "0xatt1",
          vendorDid: "0xv",
          productId: "p",
          version: "1",
          algorithm: "RSA",
          supported: true,
          evidenceURI: "",
          timestamp: 1700000100,
        }),
      ],
      AttestationRevoked: [log(102, 0, { attestationId: "0xatt1", timestamp: 1700000050 })],
    };
    const idx = await start();

    expect(attestationBlocks()).toEqual(["100", "102", "104"]);
    const assetInsert = hoisted.calls.find((c) => c.sql.includes("INSERT INTO assets"));
    const attInsert = hoisted.calls.find((c) => c.sql.includes("INSERT INTO attestations"));
    expect(hoisted.calls.indexOf(assetInsert!)).toBeLessThan(hoisted.calls.indexOf(attInsert!));
    // Order guard + placeholder fill are part of the upsert SQL (QT-07).
    expect(attInsert!.sql).toContain(
      "WHERE (EXCLUDED.block_number, EXCLUDED.log_index) > (attestations.block_number, attestations.log_index)",
    );
    expect(attInsert!.sql).toContain("COALESCE(NULLIF(attestations.vendor_did,''), EXCLUDED.vendor_did)");
    expect(assetInsert!.sql).toContain("COALESCE(NULLIF(assets.org_did,''), EXCLUDED.org_did)");
    // Cursor advanced past head (105) after the fully-applied chunk.
    const cursorWrites = hoisted.calls.filter((c) => c.sql.includes("INSERT INTO indexer_state"));
    expect(String(cursorWrites[cursorWrites.length - 1].params[1])).toBe("106");
    expect(idx.getIndexerStatus()).toMatchObject({ running: true, leader: true, lagBlocks: 0 });
  });

  it("stops the batch on apply failure and keeps the cursor at the last good block", async () => {
    process.env.QTRUST_INDEXER_POLL_MS = "60000"; // freeze background loop after initial pass
    hoisted.failOnBlock = 102;
    hoisted.logsByEvent = {
      ProductAttested: [
        log(100, 0, {
          attestationId: "0xatt1",
          vendorDid: "0xv",
          productId: "p",
          version: "1",
          algorithm: "RSA",
          supported: true,
          evidenceURI: "",
          timestamp: 1700000000,
        }),
      ],
      AttestationRevoked: [log(102, 0, { attestationId: "0xatt1", timestamp: 1700000050 })],
    };
    const idx = await start();

    expect(attestationBlocks()).toEqual(["100", "102"]); // 102 attempted, failed
    const cursorWrites = hoisted.calls.filter((c) => c.sql.includes("INSERT INTO indexer_state"));
    // No cursor write may advance past the failed block (102): the stored
    // cursor was already 100 (last good block), so either no write or a
    // write of exactly "100" is correct.
    for (const w of cursorWrites) {
      expect(Number(w.params[1])).toBeLessThanOrEqual(100);
    }
    expect(idx.getIndexerStatus().lagBlocks).toBe(5);
  });

  it("rewinds to the earliest creation block after a reorg and replays canonical ownership", async () => {
    process.env.QTRUST_INDEXER_POLL_MS = "60000";
    hoisted.head = 200n;
    hoisted.processedBlocks = [
      { block_number: "200", block_hash: "0xorphan-200" },
      { block_number: "199", block_hash: "0xorphan-199" },
    ];
    hoisted.canonicalHashes = {
      "200": "0xcanonical-200",
      "199": "0xcanonical-199",
    };
    hoisted.purgedCreatedBlocks = { assets: ["100"] };
    hoisted.logsByEvent = {
      CBOMRegistered: [
        log(100, 1, {
          assetId: "0xasset1",
          orgDid: ORG_ADDRESS,
          cbomHash: "0xhash100",
          metadataURI: "ipfs://old",
          timestamp: 1700000000,
        }),
      ],
      CBOMUpdated: [
        log(200, 1, {
          assetId: "0xasset1",
          newCbomHash: "0xhash200",
          newMetadataURI: "ipfs://canonical",
          timestamp: 1700000200,
        }),
      ],
    };

    await start();

    const purgeCalls = hoisted.calls.filter((c) =>
      /^DELETE FROM (assets|attestations|migrations|audits) WHERE block_number >= \$1 RETURNING created_block_number$/i.test(
        c.sql.trim(),
      ),
    );
    expect(purgeCalls).toHaveLength(4);
    expect(purgeCalls.every((c) => String(c.params[0]) === "199")).toBe(true);
    const rewindWrites = hoisted.calls.filter(
      (c) =>
        c.sql.includes("INSERT INTO indexer_state") && String(c.params[1]) === "100",
    );
    expect(rewindWrites.length).toBeGreaterThanOrEqual(8);

    const assetWrites = hoisted.calls.filter((c) => c.sql.includes("INSERT INTO assets"));
    expect(assetWrites).toHaveLength(2);
    expect(assetWrites[0].params[1]).toBe(ORG_ADDRESS);
    expect(assetWrites[0].sql).toContain("created_block_number");
    expect(assetWrites[1].params[0]).toBe("0xasset1");
    expect(assetWrites[1].params[1]).toBe("0xhash200");
    expect(hoisted.calls.indexOf(rewindWrites[0]!)).toBeLessThan(
      hoisted.calls.indexOf(assetWrites[0]!),
    );
  });

  it("routes update, retirement, revocation and verification events to their resolved owners", async () => {
    hoisted.owners.set("assets:0xasset1", ORG_ADDRESS);
    hoisted.owners.set("attestations:0xatt1", VENDOR_ADDRESS);
    hoisted.owners.set("migrations:0xmig1", ORG_TWO_ADDRESS);
    hoisted.logsByEvent = {
      CBOMUpdated: [
        log(100, 0, {
          assetId: "0xasset1",
          newCbomHash: "0xhash2",
          newMetadataURI: "ipfs://updated",
          timestamp: 1700000001,
        }),
      ],
      CBOMRetired: [log(100, 1, { assetId: "0xasset1", timestamp: 1700000002 })],
      AttestationRevoked: [log(100, 2, { attestationId: "0xatt1", timestamp: 1700000004 })],
      MigrationVerified: [
        log(100, 3, { migrationId: "0xmig1", verifiedBy: "0xverifier", timestamp: 1700000006 }),
      ],
    };

    const idx = await start();
    idx.stopIndexer();
    await waitForFanOut(4);

    const routed = hoisted.fanOut.mock.calls.map(([orgDid, type, payload]) => ({
      orgDid,
      type,
      payload,
    })) as Array<{ orgDid: string; type: string; payload: Record<string, unknown> }>;
    expect(routed.map((call) => call.type).sort()).toEqual(
      [
        "assets.retired",
        "assets.updated",
        "attestations.revoked",
        "migrations.verified",
      ].sort(),
    );
    expect(routed.find((call) => call.type === "assets.updated")?.orgDid).toBe(ORG_ADDRESS);
    expect(routed.find((call) => call.type === "assets.retired")?.orgDid).toBe(ORG_ADDRESS);
    expect(routed.find((call) => call.type === "attestations.revoked")?.orgDid).toBe(VENDOR_ADDRESS);
    expect(routed.find((call) => call.type === "migrations.verified")?.orgDid).toBe(ORG_TWO_ADDRESS);
    expect(routed.find((call) => call.type === "assets.updated")?.payload).toMatchObject({
      event: "assets.updated",
      args: { assetId: "0xasset1" },
    });
    expect(
      hoisted.calls.some(
        (call) =>
          call.sql === "SELECT org_did FROM assets WHERE asset_id=$1" &&
          call.params[0] === "0xasset1",
      ),
    ).toBe(true);
    expect(
      hoisted.calls.some(
        (call) =>
          call.sql === "SELECT vendor_did FROM attestations WHERE attestation_id=$1" &&
          call.params[0] === "0xatt1",
      ),
    ).toBe(true);
    expect(
      hoisted.calls.some(
        (call) =>
          call.sql === "SELECT org_did FROM migrations WHERE migration_id=$1" &&
          call.params[0] === "0xmig1",
      ),
    ).toBe(true);
  });

  it("resolves the owner for direct and id-only event types", async () => {
    hoisted.owners.set("assets:0xasset1", ORG_ADDRESS);
    hoisted.owners.set("attestations:0xatt1", VENDOR_ADDRESS);
    hoisted.owners.set("migrations:0xmig1", ORG_TWO_ADDRESS);
    const idx = await import("../src/services/indexer.js");

    expect(await idx.resolveEventOwner("assets", { orgDid: ORG_ADDRESS })).toBe(ORG_ADDRESS);
    expect(await idx.resolveEventOwner("assets.updated", { assetId: "0xasset1" })).toBe(ORG_ADDRESS);
    expect(await idx.resolveEventOwner("assets.retired", { assetId: "0xasset1" })).toBe(ORG_ADDRESS);
    expect(await idx.resolveEventOwner("attestations", { vendorDid: VENDOR_ADDRESS })).toBe(
      VENDOR_ADDRESS,
    );
    expect(await idx.resolveEventOwner("attestations.revoked", { attestationId: "0xatt1" })).toBe(
      VENDOR_ADDRESS,
    );
    expect(await idx.resolveEventOwner("migrations", { orgDid: ORG_TWO_ADDRESS })).toBe(
      ORG_TWO_ADDRESS,
    );
    expect(await idx.resolveEventOwner("migrations.verified", { migrationId: "0xmig1" })).toBe(
      ORG_TWO_ADDRESS,
    );
    expect(await idx.resolveEventOwner("assets.updated", { assetId: "0xmissing" })).toBeNull();
    expect(await idx.resolveEventOwner("attestations.revoked", { attestationId: "0xmissing" })).toBeNull();
    expect(await idx.resolveEventOwner("migrations.verified", { migrationId: "0xmissing" })).toBeNull();
    expect(await idx.resolveEventOwner("assets", {})).toBeNull();
  });

  it("never broadcasts when event ownership cannot be resolved", async () => {
    hoisted.logsByEvent = {
      CBOMUpdated: [
        log(100, 0, {
          assetId: "0xorphan-asset",
          newCbomHash: "0xhash",
          newMetadataURI: "",
          timestamp: 1700000000,
        }),
      ],
      CBOMRetired: [log(100, 1, { assetId: "0xorphan-asset", timestamp: 1700000001 })],
      AttestationRevoked: [
        log(100, 2, { attestationId: "0xorphan-att", timestamp: 1700000002 }),
      ],
      MigrationVerified: [
        log(100, 3, { migrationId: "0xorphan-mig", verifiedBy: "0xv", timestamp: 1700000003 }),
      ],
    };

    const idx = await start();
    idx.stopIndexer();
    await flushFanOut();

    expect(hoisted.fanOut).not.toHaveBeenCalled();
    // Unresolved webhook ownership must not stall indexing.
    expect(idx.getIndexerStatus().lagBlocks).toBe(0);
  });

  it("does not fan out an owner that cannot be narrowed to an organisation address", async () => {
    hoisted.owners.set("assets:0xasset-did", "did:qtrust:org-1");
    hoisted.logsByEvent = {
      CBOMUpdated: [
        log(100, 0, {
          assetId: "0xasset-did",
          newCbomHash: "0xhash",
          newMetadataURI: "",
          timestamp: 1700000000,
        }),
      ],
    };

    const idx = await start();
    idx.stopIndexer();
    await flushFanOut();

    expect(hoisted.fanOut).not.toHaveBeenCalled();
    expect(idx.getIndexerStatus().lagBlocks).toBe(0);
  });

  it("does not index while another replica holds the leader lease", async () => {
    hoisted.lockGranted = false;
    const idx = await start();
    expect(hoisted.calls.some((c) => c.sql.includes("INSERT INTO attestations"))).toBe(false);
    expect(idx.getIndexerStatus()).toMatchObject({ running: true, leader: false });
  });

  it("retries as a follower and takes over when the leader lease becomes free", async () => {
    hoisted.lockGranted = false;
    process.env.QTRUST_INDEXER_FOLLOWER_RETRY_MS = "20";
    process.env.QTRUST_INDEXER_POLL_MS = "60000";
    const idx = await start();
    expect(idx.getIndexerStatus()).toMatchObject({ running: true, leader: false });
    expect(hoisted.calls.some((c) => c.sql.includes("INSERT INTO indexer_state"))).toBe(false);

    hoisted.lockGranted = true;
    await vi.waitFor(() => expect(idx.getIndexerStatus().leader).toBe(true), {
      timeout: 1500,
      interval: 10,
    });
    expect(
      hoisted.calls.some(
        (c) => c.sql.includes("INSERT INTO indexer_state") && String(c.params[1]) === "106",
      ),
    ).toBe(true);
  });

  it("fails closed when the leader lease migration table is missing", async () => {
    hoisted.leaseSchemaReady = false;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const idx = await start();

      expect(idx.getIndexerStatus()).toMatchObject({ running: false, leader: false });
      expect(hoisted.calls.some((c) => c.sql.includes("INSERT INTO assets"))).toBe(false);
      expect(hoisted.calls.some((c) => c.sql.includes("INSERT INTO indexer_leader_lease"))).toBe(false);
      expect(
        warn.mock.calls.map((args) => args.map(String).join(" ")).join("\n"),
      ).toContain("017_indexer_leader_leases.sql");
    } finally {
      warn.mockRestore();
    }
  });

  it("fails closed when the processed-block migration table is missing", async () => {
    hoisted.processedBlocksSchemaReady = false;
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const idx = await start();

      expect(idx.getIndexerStatus()).toMatchObject({ running: false, leader: false });
      expect(hoisted.calls.some((c) => c.sql.includes("INSERT INTO assets"))).toBe(false);
      expect(hoisted.calls.some((c) => c.sql.includes("INSERT INTO processed_blocks"))).toBe(false);
      expect(
        warn.mock.calls.map((args) => args.map(String).join(" ")).join("\n"),
      ).toContain("017_indexer_leader_leases.sql");
    } finally {
      warn.mockRestore();
    }
  });

  it("never executes schema DDL while starting the indexer", async () => {
    await start();

    const ddl = hoisted.calls.filter((call) =>
      /\b(CREATE|ALTER|DROP)\s+(TABLE|INDEX|SCHEMA)\b/i.test(call.sql),
    );
    expect(ddl).toEqual([]);
  });

  it("demotes a leader whose lease heartbeat is lost and reacquires it", async () => {
    process.env.QTRUST_INDEXER_HEARTBEAT_MS = "20";
    process.env.QTRUST_INDEXER_LEASE_TTL_MS = "1000";
    process.env.QTRUST_INDEXER_FOLLOWER_RETRY_MS = "20";
    process.env.QTRUST_INDEXER_POLL_MS = "60000";
    const idx = await start();
    expect(idx.getIndexerStatus().leader).toBe(true);

    hoisted.leaseLost = true;
    hoisted.leaseHeld = false;
    hoisted.lockGranted = false;
    await vi.waitFor(() => expect(idx.getIndexerStatus().leader).toBe(false), {
      timeout: 1500,
      interval: 10,
    });

    hoisted.leaseLost = false;
    hoisted.lockGranted = true;
    await vi.waitFor(() => expect(idx.getIndexerStatus().leader).toBe(true), {
      timeout: 1500,
      interval: 10,
    });
  });

  it("does not rebuild the read model or reset cursors when the leader lease is stale", async () => {
    process.env.QTRUST_INDEXER_POLL_MS = "250";
    process.env.QTRUST_INDEXER_REORG_CHECK_INTERVAL_MS = "20";
    process.env.QTRUST_INDEXER_HEARTBEAT_MS = "60000";
    process.env.QTRUST_INDEXER_LEASE_TTL_MS = "60000";
    const idx = await start();
    expect(idx.getIndexerStatus()).toMatchObject({ running: true, leader: true });

    // Force the next poll into the rebuild path while this replica still
    // believes it leads, but its lease row has expired or been taken over.
    hoisted.calls.length = 0;
    hoisted.stateRows = [];
    hoisted.leaseLost = true;

    await vi.waitFor(() => expect(idx.getIndexerStatus().leader).toBe(false), {
      timeout: 3000,
      interval: 10,
    });
    expect(
      hoisted.calls.some((c) => c.sql.includes("UPDATE indexer_state SET scan_complete=FALSE")),
    ).toBe(false);
    expect(hoisted.calls.some((c) => c.sql.startsWith("DELETE FROM assets"))).toBe(false);
    expect(hoisted.calls.some((c) => c.sql.includes("INSERT INTO indexer_state"))).toBe(false);
    // The stale leader still entered the fenced transaction and was rejected
    // by the lease-row check before any read-model or cursor write.
    expect(
      hoisted.calls.some((c) => c.sql.includes("SELECT lease_epoch FROM indexer_leader_lease")),
    ).toBe(true);
  });

  it("does not purge or rewind cursors when the leader lease is stale", async () => {
    process.env.QTRUST_INDEXER_POLL_MS = "250";
    process.env.QTRUST_INDEXER_REORG_CHECK_INTERVAL_MS = "20";
    process.env.QTRUST_INDEXER_HEARTBEAT_MS = "60000";
    process.env.QTRUST_INDEXER_LEASE_TTL_MS = "60000";
    const idx = await start();
    expect(idx.getIndexerStatus()).toMatchObject({ running: true, leader: true });

    hoisted.calls.length = 0;
    hoisted.processedBlocks = [{ block_number: "105", block_hash: "0xorphan" }];
    hoisted.canonicalHashes = { "105": "0xcanonical-105" };
    hoisted.purgedCreatedBlocks = { assets: ["100"] };
    hoisted.leaseLost = true;

    await vi.waitFor(() => expect(idx.getIndexerStatus().leader).toBe(false), {
      timeout: 3000,
      interval: 10,
    });
    expect(
      hoisted.calls.some((c) => c.sql.includes("RETURNING created_block_number")),
    ).toBe(false);
    expect(hoisted.calls.some((c) => c.sql.startsWith("DELETE FROM processed_blocks"))).toBe(false);
    expect(hoisted.calls.some((c) => c.sql.includes("INSERT INTO indexer_state"))).toBe(false);
    expect(
      hoisted.calls.some((c) => c.sql.includes("SELECT lease_epoch FROM indexer_leader_lease")),
    ).toBe(true);
  });

  it("does not persist dead-letter attempts or claim events when the leader lease is stale", async () => {
    process.env.QTRUST_INDEXER_POLL_MS = "250";
    process.env.QTRUST_INDEXER_MAX_APPLY_ATTEMPTS = "1";
    process.env.QTRUST_INDEXER_HEARTBEAT_MS = "60000";
    process.env.QTRUST_INDEXER_LEASE_TTL_MS = "60000";
    const idx = await start();
    expect(idx.getIndexerStatus().leader).toBe(true);
    const { CHAIN_ID } = await import("../src/config.js");

    hoisted.calls.length = 0;
    hoisted.stateRows = STREAM_KEYS.map((key) => ({
      key,
      block: "100",
      chain_id: CHAIN_ID,
      scan_complete: false,
    }));
    hoisted.logsByEvent = {
      ProductAttested: [{ ...log(100, 0, {}), args: null }],
    };
    hoisted.leaseLost = true;

    await vi.waitFor(() => expect(idx.getIndexerStatus().leader).toBe(false), {
      timeout: 3000,
      interval: 10,
    });
    // The poison apply must never reach a stale leader's fenced transaction:
    // no dead-letter attempt, claim, cursor write or fan-out may be persisted.
    expect(hoisted.calls.some((c) => c.sql.includes("INSERT INTO indexer_dead_letters"))).toBe(false);
    expect(hoisted.calls.some((c) => c.sql.includes("INSERT INTO indexer_events"))).toBe(false);
    expect(hoisted.calls.some((c) => c.sql.includes("INSERT INTO indexer_state"))).toBe(false);
    expect(hoisted.deadLetterAttempts.size).toBe(0);
    expect(hoisted.fanOut).not.toHaveBeenCalled();
    expect(
      hoisted.calls.some((c) => c.sql.includes("SELECT lease_epoch FROM indexer_leader_lease")),
    ).toBe(true);
  });

  it("does not clear retry rows or fan out when a stale leader retries", async () => {
    process.env.QTRUST_INDEXER_POLL_MS = "250";
    process.env.QTRUST_INDEXER_MAX_APPLY_ATTEMPTS = "3";
    process.env.QTRUST_INDEXER_HEARTBEAT_MS = "60000";
    process.env.QTRUST_INDEXER_LEASE_TTL_MS = "60000";
    hoisted.failOnBlock = 102;
    hoisted.failOnBlockTimes = 1;
    hoisted.logsByEvent = {
      ProductAttested: [
        log(100, 0, {
          attestationId: "0xfirst",
          vendorDid: VENDOR_ADDRESS,
          productId: "p",
          version: "1",
          algorithm: "RSA",
          supported: true,
          evidenceURI: "",
          timestamp: 1700000000,
        }),
        log(102, 0, {
          attestationId: "0xretry",
          vendorDid: VENDOR_ADDRESS,
          productId: "p2",
          version: "2",
          algorithm: "ML-DSA",
          supported: true,
          evidenceURI: "",
          timestamp: 1700000100,
        }),
      ],
    };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const idx = await start();
      expect(hoisted.deadLetterAttempts.size).toBe(1);
      await flushFanOut();
      hoisted.calls.length = 0;
      hoisted.fanOut.mockClear();
      hoisted.leaseLost = true;

      await vi.waitFor(() => expect(idx.getIndexerStatus().leader).toBe(false), {
        timeout: 3000,
        interval: 10,
      });
      // The retry attempt is rejected by the lease-row check before clear,
      // claim, cursor or fan-out work; the retry row remains in place.
      expect(hoisted.deadLetterAttempts.size).toBe(1);
      expect(hoisted.calls.some((c) => c.sql.startsWith("DELETE FROM indexer_dead_letters"))).toBe(false);
      expect(hoisted.calls.some((c) => c.sql.includes("INSERT INTO indexer_events"))).toBe(false);
      expect(hoisted.calls.some((c) => c.sql.includes("INSERT INTO indexer_state"))).toBe(false);
      expect(hoisted.fanOut).not.toHaveBeenCalled();
      expect(
        hoisted.calls.some((c) => c.sql.includes("SELECT lease_epoch FROM indexer_leader_lease")),
      ).toBe(true);
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("fails closed when the readiness migration columns are missing or partial", async () => {
    hoisted.schemaReady = false;
    const idx = await start();

    expect(idx.getIndexerStatus()).toMatchObject({ running: false, leader: false });
    expect(hoisted.calls.some((c) => c.sql.includes("INSERT INTO indexer_state"))).toBe(false);
    expect(hoisted.calls.some((c) => c.sql.includes("pg_try_advisory_lock"))).toBe(false);
  });

  it("rebuilds missing-stream history from the configured deployment block", async () => {
    process.env.QTRUST_INDEXER_FROM_BLOCK = "50";
    hoisted.head = 55n;
    const { CHAIN_ID } = await import("../src/config.js");
    hoisted.stateRows = [
      { key: "assets", block: "52", chain_id: CHAIN_ID, scan_complete: true },
    ];
    const idx = await start();

    expect(idx.getIndexerStatus()).toMatchObject({ running: true, leader: true, lagBlocks: 0 });
    expect(hoisted.getLogsCalls.length).toBeGreaterThan(0);
    expect(hoisted.getLogsCalls.every((call) => call.fromBlock === "50")).toBe(true);
    const rebuildDeletes = hoisted.calls.filter(
      (call) => call.sql.startsWith("DELETE FROM ") && String(call.params[0]) === "50",
    );
    expect(rebuildDeletes.map((call) => call.sql.split(" ")[2]).sort()).toEqual(
      ["assets", "attestations", "audits", "migrations", "processed_blocks"].sort(),
    );
    const resetWrites = hoisted.calls.filter(
      (call) =>
        call.sql.includes("INSERT INTO indexer_state") &&
        call.params.length === 3 &&
        String(call.params[1]) === "50",
    );
    expect(resetWrites).toHaveLength(STREAM_KEYS.length);
    expect(resetWrites.every((call) => call.sql.includes("FALSE"))).toBe(true);
    const cursorWrites = hoisted.calls.filter((call) => call.sql.includes("INSERT INTO indexer_state"));
    const finalWrites = cursorWrites.slice(-STREAM_KEYS.length);
    expect(finalWrites.map((call) => String(call.params[0])).sort()).toEqual([...STREAM_KEYS].sort());
    expect(
      finalWrites.every((call) => String(call.params[1]) === "56" && call.params[4] === true),
    ).toBe(true);
  });

  it("resumes a coherent in-progress initial scan from its stored cursor", async () => {
    process.env.QTRUST_INDEXER_FROM_BLOCK = "50";
    hoisted.head = 55n;
    const { CHAIN_ID } = await import("../src/config.js");
    hoisted.stateRows = STREAM_KEYS.map((key) => ({
      key,
      block: "52",
      chain_id: CHAIN_ID,
      scan_complete: false,
    }));
    await start();

    expect(hoisted.getLogsCalls.length).toBeGreaterThan(0);
    expect(hoisted.getLogsCalls.every((call) => call.fromBlock === "52")).toBe(true);
  });

  it("rescans from the deployment block when stream completion flags disagree", async () => {
    process.env.QTRUST_INDEXER_FROM_BLOCK = "50";
    hoisted.head = 55n;
    const { CHAIN_ID } = await import("../src/config.js");
    hoisted.stateRows = STREAM_KEYS.map((key, index) => ({
      key,
      block: "52",
      chain_id: CHAIN_ID,
      scan_complete: index > 0,
    }));
    await start();

    expect(hoisted.getLogsCalls.length).toBeGreaterThan(0);
    expect(hoisted.getLogsCalls.every((call) => call.fromBlock === "50")).toBe(true);
  });

  it("rebuilds from the deployment block when a reorg rewrites a partial cursor set", async () => {
    process.env.QTRUST_INDEXER_FROM_BLOCK = "50";
    hoisted.head = 55n;
    const { CHAIN_ID } = await import("../src/config.js");
    hoisted.stateRows = [
      { key: "assets", block: "52", chain_id: CHAIN_ID, scan_complete: false },
    ];
    hoisted.processedBlocks = [{ block_number: "52", block_hash: "0xstale" }];
    await start();

    expect(hoisted.getLogsCalls.length).toBeGreaterThan(0);
    expect(hoisted.getLogsCalls.every((call) => call.fromBlock === "50")).toBe(true);
    const resetWrites = hoisted.calls.filter(
      (call) =>
        call.sql.includes("INSERT INTO indexer_state") &&
        call.params.length === 3 &&
        String(call.params[1]) === "50",
    );
    expect(resetWrites).toHaveLength(STREAM_KEYS.length);
  });

  it("does not replay or mark completion when the rebuild transaction fails", async () => {
    process.env.QTRUST_INDEXER_FROM_BLOCK = "50";
    hoisted.head = 55n;
    const { CHAIN_ID } = await import("../src/config.js");
    hoisted.stateRows = [
      { key: "assets", block: "52", chain_id: CHAIN_ID, scan_complete: false },
    ];
    hoisted.failRebuildDelete = true;
    const idx = await start();

    expect(idx.getIndexerStatus().running).toBe(false);
    expect(hoisted.getLogsCalls).toHaveLength(0);
    expect(
      hoisted.calls.some((call) => call.sql.includes("UPDATE indexer_state SET scan_complete=FALSE")),
    ).toBe(true);
    // QT-58 integration: the completeness reset commits under its own
    // lease-fenced transaction, but the failing rebuild transaction itself
    // must roll back (no COMMIT after the failed delete).
    const failedDeleteIndex = hoisted.calls.findIndex((call) =>
      call.sql.startsWith("DELETE FROM assets WHERE block_number >= $1"),
    );
    expect(failedDeleteIndex).toBeGreaterThan(-1);
    const afterFailedDelete = hoisted.calls.slice(failedDeleteIndex + 1);
    expect(afterFailedDelete.some((call) => call.sql.includes("COMMIT"))).toBe(false);
    expect(afterFailedDelete.some((call) => call.sql.includes("ROLLBACK"))).toBe(true);
    expect(
      hoisted.calls.some(
        (call) =>
          call.sql.includes("INSERT INTO indexer_state") &&
          call.params.length === 5 &&
          call.params[4] === true,
      ),
    ).toBe(false);
  });

  it("fails closed when the reorg reconstruction migration columns are missing", async () => {
    hoisted.reorgMigrationReady = false;
    const idx = await start();

    expect(idx.getIndexerStatus()).toMatchObject({ running: false, leader: false });
    expect(hoisted.calls.some((c) => c.sql.includes("INSERT INTO assets"))).toBe(false);
    expect(hoisted.calls.some((c) => c.sql.includes("pg_try_advisory_lock"))).toBe(false);
  });

  it("is idempotent, and a transient startup failure permits retry", async () => {
    hoisted.getLogsThrows = true;
    const idx = await start();
    expect(idx.getIndexerStatus().running).toBe(false);

    hoisted.getLogsThrows = false;
    await idx.startIndexer();
    expect(idx.getIndexerStatus().running).toBe(true);
    const callsAfterStart = hoisted.calls.filter((c) => c.sql.includes("INSERT INTO indexer_state")).length;
    await idx.startIndexer(); // idempotent: no second initial pass
    const callsAfterSecond = hoisted.calls.filter((c) => c.sql.includes("INSERT INTO indexer_state")).length;
    expect(callsAfterSecond).toBe(callsAfterStart);

    await idx.stopIndexer();
    expect(idx.getIndexerStatus().running).toBe(false);
  });

  it("sortLogsByChainOrder sorts by (blockNumber, logIndex)", async () => {
    const idx = await import("../src/services/indexer.js");
    const sorted = idx.sortLogsByChainOrder([
      { blockNumber: 5n, logIndex: 1 },
      { blockNumber: 3n, logIndex: 9 },
      { blockNumber: 5n, logIndex: 0 },
      { blockNumber: null, logIndex: 0 },
    ]);
    expect(sorted.map((l) => [l.blockNumber?.toString() ?? null, l.logIndex])).toEqual([
      [null, 0],
      ["3", 9],
      ["5", 0],
      ["5", 1],
    ]);
  });

  it("dispatches real decoded logs with BigInt arguments as exact decimal strings", async () => {
    const timestamp = (1n << 256n) - 1n;
    const assetId = (`0x${"aa".repeat(32)}`) as `0x${string}`;
    const orgDid = (`0x${"bb".repeat(20)}`) as `0x${string}`;
    const [signature, ...encodedArgs] = encodeEventTopics({
      abi: AssetRegistryAbi,
      eventName: "CBOMRegistered",
      args: { assetId, orgDid },
    });
    const topicArgs: `0x${string}`[] = [];
    for (const topic of encodedArgs) {
      if (typeof topic !== "string") {
        throw new Error("expected CBOMRegistered indexed arguments to be static topics");
      }
      topicArgs.push(topic);
    }
    const topics: [`0x${string}`, ...`0x${string}`[]] = [signature, ...topicArgs];
    const data = encodeAbiParameters(
      [
        { name: "cbomHash", type: "bytes32" },
        { name: "metadataURI", type: "string" },
        { name: "timestamp", type: "uint256" },
      ],
      [`0x${"cc".repeat(32)}`, "ipfs://cbom", timestamp],
    );
    const decoded = decodeEventLog({
      abi: AssetRegistryAbi,
      eventName: "CBOMRegistered",
      topics,
      data,
    });
    expect(typeof decoded.args.timestamp).toBe("bigint");

    hoisted.logsByEvent = {
      CBOMRegistered: [
        {
          blockNumber: 100n,
          logIndex: 7,
          transactionHash: `0x${"dd".repeat(32)}`,
          blockHash: `0x${"ee".repeat(32)}`,
          args: decoded.args,
        },
      ],
    };
    process.env.QTRUST_INDEXER_POLL_MS = "60000";
    await start();

    await vi.waitFor(() => expect(fanOut).toHaveBeenCalledTimes(1));
    const [org, event, payload] = vi.mocked(fanOut).mock.calls[0]!;
    expect((org as string).toLowerCase()).toBe(orgDid.toLowerCase());
    expect(event).toBe("assets");
    expect(payload.eventId).toBe(`0x${"dd".repeat(32)}:7`);
    expect((payload.args as Record<string, unknown>).timestamp).toBe(timestamp.toString(10));
    expect(() => JSON.stringify(payload)).not.toThrow();
  });

  it("logs webhook dispatch failures with the event identity", async () => {
    vi.mocked(fanOut).mockRejectedValue(new Error("delivery exploded"));
    hoisted.logsByEvent = {
      CBOMRegistered: [
        log(100, 7, {
          assetId: "0xasset1",
          orgDid: "0xorg1",
          cbomHash: "0xhash",
          metadataURI: "",
          timestamp: 1700000000,
        }),
      ],
    };
    process.env.QTRUST_INDEXER_POLL_MS = "60000";
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      await start();
      await vi.waitFor(() => {
        const messages = spy.mock.calls.map((args) => args.map(String).join(" "));
        expect(messages.some((m) => m.includes("Indexer webhook dispatch failed"))).toBe(true);
        expect(messages.some((m) => m.includes("assets") && m.includes("0xtx100-7"))).toBe(true);
      });
    } finally {
      spy.mockRestore();
    }
  });

  it("dead-letters a malformed poison log and keeps indexing later canonical events", async () => {
    process.env.QTRUST_INDEXER_MAX_APPLY_ATTEMPTS = "1";
    process.env.QTRUST_INDEXER_POLL_MS = "60000";
    const malformed = { ...log(102, 0, {}), args: null };
    hoisted.logsByEvent = {
      ProductAttested: [
        log(100, 0, {
          attestationId: "0xgood",
          vendorDid: VENDOR_ADDRESS,
          productId: "p",
          version: "1",
          algorithm: "RSA",
          supported: true,
          evidenceURI: "",
          timestamp: 1700000000,
        }),
        malformed,
        log(103, 0, {
          attestationId: "0xlater",
          vendorDid: VENDOR_ADDRESS,
          productId: "p2",
          version: "2",
          algorithm: "ML-DSA",
          supported: true,
          evidenceURI: "",
          timestamp: 1700000100,
        }),
      ],
    };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const idx = await start();
      expect(attestationBlocks()).toEqual(["100", "103"]);
      const deadLetters = hoisted.calls.filter((call) =>
        call.sql.includes("INSERT INTO indexer_dead_letters"),
      );
      expect(deadLetters).toHaveLength(1);
      expect(deadLetters[0]!.params[0]).toBe("attestations");
      expect(deadLetters[0]!.params[4]).toBe("102");
      expect(JSON.parse(String(deadLetters[0]!.params[5]))).toMatchObject({
        spec: "attestations",
        blockNumber: "102",
        args: {},
      });
      expect(hoisted.deadLetterAttempts.size).toBe(1);
      const messages = errorSpy.mock.calls.map((args) => args.map(String).join(" "));
      expect(messages.some((message) => message.includes("dead-lettered poison event"))).toBe(true);
      const cursorWrites = hoisted.calls.filter((call) =>
        call.sql.includes("INSERT INTO indexer_state"),
      );
      expect(String(cursorWrites[cursorWrites.length - 1]!.params[1])).toBe("106");
      expect(idx.getIndexerStatus()).toMatchObject({
        cursorBlock: "106",
        completeThroughBlock: "101",
        complete: false,
        reason: "dead_letter",
      });
      // A skipped poison event must not let the partial read model look
      // authoritative to callers: indexed query helpers fall back to RPC.
      expect(await idx.querySummary(ORG_TWO_ADDRESS)).toBeNull();
      idx.stopIndexer();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("clears retry state after a transient apply failure later succeeds", async () => {
    process.env.QTRUST_INDEXER_MAX_APPLY_ATTEMPTS = "3";
    process.env.QTRUST_INDEXER_POLL_MS = "250";
    hoisted.failOnBlock = 102;
    hoisted.failOnBlockTimes = 2;
    hoisted.logsByEvent = {
      ProductAttested: [
        log(100, 0, {
          attestationId: "0xgood",
          vendorDid: VENDOR_ADDRESS,
          productId: "p",
          version: "1",
          algorithm: "RSA",
          supported: true,
          evidenceURI: "",
          timestamp: 1700000000,
        }),
        log(102, 0, {
          attestationId: "0xretried",
          vendorDid: VENDOR_ADDRESS,
          productId: "p2",
          version: "2",
          algorithm: "ML-DSA",
          supported: true,
          evidenceURI: "",
          timestamp: 1700000100,
        }),
      ],
    };
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    try {
      const idx = await start();
      await vi.waitFor(
        () => {
          expect(idx.getIndexerStatus()).toMatchObject({
            cursorBlock: "106",
            completeThroughBlock: "105",
            complete: true,
            reason: "fresh",
          });
          expect(hoisted.deadLetterAttempts.size).toBe(0);
        },
        { timeout: 3_000, interval: 50 },
      );
      expect(
        hoisted.calls.some((call) => call.sql.trim().startsWith("DELETE FROM indexer_dead_letters")),
      ).toBe(true);
      const messages = errorSpy.mock.calls.map((args) => args.map(String).join(" "));
      expect(messages.some((message) => message.includes("dead-lettered poison event"))).toBe(false);
      expect(await idx.querySummary(ORG_TWO_ADDRESS)).not.toBeNull();
      idx.stopIndexer();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("refuses to start until the QT-84 migration tables exist", async () => {
    hoisted.indexerSchemaReady = false;
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      const idx = await start();
      expect(idx.getIndexerStatus()).toMatchObject({ running: false, leader: false });
      expect(hoisted.calls.some((call) => call.sql.includes("INSERT INTO attestations"))).toBe(false);
      expect(
        warnSpy.mock.calls
          .map((args) => args.map(String).join(" "))
          .some((message) => message.includes("018_indexer_dead_letters.sql")),
      ).toBe(true);
    } finally {
      warnSpy.mockRestore();
    }
  });

  it("defines confirmed freshness against safeHead, not the raw chain head", async () => {
    const idx = await import("../src/services/indexer.js");
    expect(idx.indexerSafeHead(105n, 3n)).toBe(102n);
    expect(idx.indexerSafeHead(2n, 3n)).toBe(-1n);
  });

  it("withholds the newest blocks inside the confirmation depth", async () => {
    process.env.QTRUST_INDEXER_CONFIRMATION_DEPTH = "3";
    process.env.QTRUST_INDEXER_POLL_MS = "60000";
    hoisted.logsByEvent = {
      ProductAttested: [
        log(102, 0, {
          attestationId: "0xconfirmed",
          vendorDid: VENDOR_ADDRESS,
          productId: "p",
          version: "1",
          algorithm: "RSA",
          supported: true,
          evidenceURI: "",
          timestamp: 1700000000,
        }),
      ],
    };
    const idx = await start();
    expect(hoisted.getLogsCalls.length).toBeGreaterThan(0);
    expect(hoisted.getLogsCalls.every((call) => call.toBlock === "102")).toBe(true);
    expect(attestationBlocks()).toEqual(["102"]);
    const cursorWrites = hoisted.calls.filter((call) =>
      call.sql.includes("INSERT INTO indexer_state"),
    );
    expect(String(cursorWrites[cursorWrites.length - 1]!.params[1])).toBe("103");
    expect(idx.getIndexerStatus().lagBlocks).toBe(2);
    expect(idx.getIndexerStatus()).toMatchObject({
      observedHeadBlock: "105",
      safeHeadBlock: "102",
      cursorBlock: "103",
      completeThroughBlock: "102",
      confirmationDepth: 3,
      complete: true,
      reason: "fresh",
    });
    idx.stopIndexer();
  });

  it("suppresses historical webhook fan-out while still indexing canonical rows", async () => {
    process.env.QTRUST_INDEXER_FANOUT_WINDOW = "2";
    process.env.QTRUST_INDEXER_POLL_MS = "60000";
    hoisted.logsByEvent = {
      ProductAttested: [
        log(100, 0, {
          attestationId: "0xhistorical",
          vendorDid: VENDOR_ADDRESS,
          productId: "p",
          version: "1",
          algorithm: "RSA",
          supported: true,
          evidenceURI: "",
          timestamp: 1700000000,
        }),
        log(104, 0, {
          attestationId: "0xlive",
          vendorDid: VENDOR_ADDRESS,
          productId: "p",
          version: "1",
          algorithm: "RSA",
          supported: true,
          evidenceURI: "",
          timestamp: 1700000100,
        }),
      ],
    };
    const idx = await start();
    idx.stopIndexer();
    await waitForFanOut(1);
    await flushFanOut();
    expect(attestationBlocks()).toEqual(["100", "104"]);
    expect(hoisted.fanOut).toHaveBeenCalledTimes(1);
    expect(hoisted.fanOut.mock.calls[0]?.[2]).toMatchObject({ blockNumber: 104 });
    expect(
      hoisted.calls.filter((call) => call.sql.includes("INSERT INTO indexer_events")),
    ).toHaveLength(2);
  });

  it("does not fan out a boundary block twice after a cursor rewind", async () => {
    process.env.QTRUST_INDEXER_POLL_MS = "250";
    hoisted.failOnBlock = 102;
    hoisted.failOnBlockTimes = 1;
    hoisted.owners.set("attestations:0xboundary", VENDOR_ADDRESS);
    hoisted.logsByEvent = {
      ProductAttested: [
        log(100, 0, {
          attestationId: "0xboundary",
          vendorDid: VENDOR_ADDRESS,
          productId: "p",
          version: "1",
          algorithm: "RSA",
          supported: true,
          evidenceURI: "",
          timestamp: 1700000000,
        }),
        log(103, 0, {
          attestationId: "0xafter",
          vendorDid: VENDOR_ADDRESS,
          productId: "p",
          version: "1",
          algorithm: "RSA",
          supported: true,
          evidenceURI: "",
          timestamp: 1700000100,
        }),
      ],
      AttestationRevoked: [log(102, 0, { attestationId: "0xboundary", timestamp: 1700000050 })],
    };
    const idx = await start();
    await waitForFanOut(3);
    idx.stopIndexer();
    await flushFanOut();
    expect(hoisted.fanOut).toHaveBeenCalledTimes(3);
    const ids = hoisted.fanOut.mock.calls.map(
      ([, , payload]) => (payload as { eventId: string }).eventId,
    );
    expect(ids.filter((id) => id.startsWith("0xtx100-0"))).toHaveLength(1);
    expect(ids).toEqual(
      expect.arrayContaining(["0xtx100-0:0", "0xtx102-0:0", "0xtx103-0:0"]),
    );
  });

  it("configures a bounded PostgreSQL statement timeout for indexer queries", async () => {
    process.env.QTRUST_INDEXER_STATEMENT_TIMEOUT_MS = "43210";
    const idx = await start();
    expect(hoisted.poolConfig).toMatchObject({ statement_timeout: 43210 });
    idx.stopIndexer();
  });
});
