import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { decodeEventLog, encodeAbiParameters, encodeEventTopics, type Abi } from "viem";
import { AssetRegistryAbi } from "../src/lib/abis.js";
import { fanOut } from "../src/services/webhook.js";

const ORG_ADDRESS = "0x1111111111111111111111111111111111111111";
const VENDOR_ADDRESS = "0x2222222222222222222222222222222222222222";
const ORG_TWO_ADDRESS = "0x3333333333333333333333333333333333333333";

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
  cursor: "100",
  cursorStored: true,
  failOnBlock: -1,
  head: 105n,
  getLogsThrows: false,
  logsByEvent: {} as Record<string, unknown[]>,
  fanOut: vi.fn().mockResolvedValue(undefined),
  owners: new Map<string, string>(),
  leaseSchemaReady: true,
  processedBlocksSchemaReady: true,
}));

vi.mock("pg", () => {
  const query = vi.fn(async (sql: string, params?: unknown[]) => {
    const text = String(sql);
    const recordedParams = (params ?? []) as unknown[];
    hoisted.calls.push({ sql: text, params: recordedParams });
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
    if (text.includes("MIN(block)")) {
      return {
        rows: [{ min_block: hoisted.cursor, n: hoisted.cursorStored ? 1 : 0 }],
        rowCount: 1,
      };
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
      String(recordedParams[recordedParams.length - 2]) === String(hoisted.failOnBlock)
    ) {
      throw new Error("pg boom");
    }
    return { rows: [], rowCount: 0 };
  });
  class Pool {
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
    getLogs: vi.fn(async ({ event }: { event: { name: string } }) => {
      if (hoisted.getLogsThrows) throw new Error("rpc down");
      return hoisted.logsByEvent[event.name] ?? [];
    }),
    getBlock: vi.fn(async () => ({ hash: "0xcanonical" })),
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
    hoisted.calls.length = 0;
    hoisted.lockGranted = true;
    hoisted.leaseHeld = false;
    hoisted.leaseLost = false;
    hoisted.leaseEpoch = 0;
    hoisted.leaseHolder = "";
    hoisted.leaseSchemaReady = true;
    hoisted.processedBlocksSchemaReady = true;
    hoisted.cursor = "100";
    hoisted.cursorStored = true;
    hoisted.failOnBlock = -1;
    hoisted.head = 105n;
    hoisted.getLogsThrows = false;
    hoisted.logsByEvent = {};
    vi.mocked(fanOut).mockReset();
    vi.mocked(fanOut).mockResolvedValue(undefined);
    hoisted.owners.clear();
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
    const topics = encodeEventTopics({
      abi: AssetRegistryAbi as Abi,
      eventName: "CBOMRegistered",
      args: { assetId, orgDid },
    });
    const data = encodeAbiParameters(
      [
        { name: "cbomHash", type: "bytes32" },
        { name: "metadataURI", type: "string" },
        { name: "timestamp", type: "uint256" },
      ],
      [`0x${"cc".repeat(32)}`, "ipfs://cbom", timestamp],
    );
    const decoded = decodeEventLog({
      abi: AssetRegistryAbi as Abi,
      eventName: "CBOMRegistered",
      topics,
      data,
    });
    expect(typeof (decoded.args as { timestamp: unknown }).timestamp).toBe("bigint");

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
});
