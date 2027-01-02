/**
 * Verification service — read-only access to the Q-Trust contracts via viem.
 *
 * Each function returns a typed plain-old-data object so the Fastify layer can
 * serialize it directly to JSON.
 *
 * When the Postgres indexer is available, list endpoints are served from the
 * read model (fast, paginated); otherwise they fall back to direct RPC calls.
 */
import { type Address, decodeEventLog, getContract } from "viem";
import { CONTRACTS, CHAIN, parseAssetId, isZeroAddress } from "../config.js";
import {
  AssetRegistryAbi,
  VendorRegistryAbi,
  MigrationRegistryAbi,
  AuditRegistryAbi,
  RevocationAnchorAbi,
  PolicyCommitmentAbi,
  SchemaRegistryAbi,
  TrustAnchorRegistryAbi,
  auditResultName,
} from "../lib/abis.js";
import {
  pool,
  INDEXER_STREAM_KEYS,
  getIndexerReadiness,
  isIndexerReadable,
  type IndexerReadiness,
  queryAssets,
  queryAttestations,
  queryMigrations,
  querySummary,
} from "./indexer.js";
import { getPublicClient } from "./rpc-pool.js";
import { asChainReadUnavailable } from "./chain-read.js";

const publicClient = getPublicClient();

// ------------------------------------------------------------------
// Types
// ------------------------------------------------------------------
export interface AssetInfo {
  asset_id: string;
  org_did: string;
  cbom_hash: string;
  metadata_uri: string;
  timestamp: number;
  last_updated: number;
  active: boolean;
}

export interface AssetVerification {
  asset_id: string;
  exists: boolean;
  active: boolean;
  org_did: string;
  chain_id: number;
  chain_name: string;
  verified_at: number;
}

export interface VendorAttestationInfo {
  attestation_id: string;
  vendor_did: string;
  product_id: string;
  version: string;
  algorithm: string;
  supported: boolean;
  evidence_uri: string;
  timestamp: number;
  revoked: boolean;
}

/**
 * Freshness metadata attached to read responses.
 *
 * The two block fields are intentionally separate:
 * - `observedHead` is the chain head observed while assembling this response.
 * - `snapshotBlock` is the block every RPC read was pinned to. It is null for
 *   indexer-backed reads, which come from the persisted read model and are not
 *   a chain snapshot.
 *
 * `snapshotVerified` is true only when every data read in the response was an
 * RPC read pinned to `snapshotBlock`. For indexer reads it is false and
 * `indexerReadiness` carries QT-102's observed cursor/current head/lag/stale
 * semantics. Unavailable, behind, or partial RPC reads fail closed (503); this
 * service never returns a partial RPC page.
 */
export interface ReadFreshness {
  source: "indexer" | "rpc";
  observedHead: string | null;
  snapshotBlock: string | null;
  snapshotVerified: boolean;
  indexerReadiness: IndexerReadiness | null;
}

export interface MigrationProgressInfo extends ReadFreshness {
  org_address: string;
  total_migrations: number;
  verified_migrations: number;
  unverified_migrations: number;
  asset_count?: number;
  attestation_count?: number;
  fetched_at: number;
}

export interface MigrationInfo {
  migration_id: string;
  asset_id: string;
  org_did: string;
  from_algorithm: string;
  to_algorithm: string;
  evidence_hash: string;
  evidence_uri: string;
  timestamp: number;
  verified: boolean;
}

export interface LatestAuditInfo {
  org_address: string;
  exists: boolean;
  result: string;
  result_code: number;
  timestamp: number;
}

export interface OrgSummary extends ReadFreshness {
  org: string;
  asset_count: number;
  migration_counts: {
    total: number;
    verified: number;
    unverified: number;
  };
  latest_audit: LatestAuditInfo | null;
}

export interface Page<T> extends ReadFreshness {
  items: T[];
  total: number;
  offset: number;
  limit: number;
}

/** Hard cap on concurrent RPC fallback calls for one read request. */
export const RPC_READ_CONCURRENCY = 8;

async function mapSettledWithConcurrency<T, R>(
  items: readonly T[],
  worker: (item: T, index: number) => Promise<R>,
  concurrency: number = RPC_READ_CONCURRENCY,
): Promise<Array<PromiseSettledResult<R>>> {
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let next = 0;
  const workers = Array.from(
    { length: Math.min(items.length, Math.max(1, concurrency)) },
    async () => {
      while (true) {
        const index = next++;
        if (index >= items.length) return;
        try {
          results[index] = { status: "fulfilled", value: await worker(items[index], index) };
        } catch (reason) {
          results[index] = { status: "rejected", reason };
        }
      }
    },
  );
  await Promise.all(workers);
  return results;
}

function unwrapSettled<T>(results: readonly PromiseSettledResult<T>[]): T[] {
  const failed = results.find(
    (outcome): outcome is PromiseRejectedResult => outcome.status === "rejected",
  );
  if (failed) throw asChainReadUnavailable(failed.reason);
  return results.map((outcome) => (outcome as PromiseFulfilledResult<T>).value);
}

type IndexedRead<T> = { data: T; readiness: IndexerReadiness };

/**
 * Run an indexer-backed read and only accept it when QT-102 readiness is still
 * fresh after the query. Returning null sends the caller to the pinned RPC
 * fallback, so a stale/partial read model is never presented as current and
 * mixed indexer/RPC data is never merged into one response.
 */
async function readIndexed<T>(
  streams: readonly string[],
  read: () => Promise<T | null>,
): Promise<IndexedRead<T> | null> {
  try {
    const data = await read();
    if (data === null) return null;
    const readiness = await getIndexerReadiness(streams);
    return readiness.fresh ? { data, readiness } : null;
  } catch {
    // A missing schema, a dropped connection, or a query failure means the
    // read model is not a trustworthy source for this request. Let the caller
    // use the direct RPC path (or return 503 if that also fails).
    return null;
  }
}

function indexedFreshness(readiness: IndexerReadiness): ReadFreshness {
  return {
    source: "indexer",
    observedHead: readiness.currentHead,
    snapshotBlock: null,
    snapshotVerified: false,
    indexerReadiness: { ...readiness },
  };
}

interface RpcSnapshot {
  readonly blockNumber: bigint;
  readonly observedHead: string;
  read<T>(task: () => Promise<T>): Promise<T>;
}

/**
 * Observe the chain head once, before any data read. Every RPC read in the
 * response is pinned to this block; if the head cannot be observed the request
 * fails closed rather than returning an unpinned answer. A shared per-request
 * semaphore keeps composite reads (for example an org summary) under the same
 * concurrency cap as a single page fan-out.
 */
async function openRpcSnapshot(): Promise<RpcSnapshot> {
  try {
    const blockNumber = await publicClient.getBlockNumber();
    let active = 0;
    const waiters: Array<() => void> = [];
    const acquire = async (): Promise<void> => {
      if (active < RPC_READ_CONCURRENCY) {
        active += 1;
        return;
      }
      await new Promise<void>((resolve) => waiters.push(resolve));
    };
    const release = (): void => {
      const next = waiters.shift();
      if (next) next();
      else active -= 1;
    };
    return {
      blockNumber,
      observedHead: blockNumber.toString(),
      read: async <T>(task: () => Promise<T>): Promise<T> => {
        await acquire();
        try {
          return await task();
        } finally {
          release();
        }
      },
    };
  } catch (err) {
    throw asChainReadUnavailable(err);
  }
}

function rpcFreshness(snapshot: RpcSnapshot): ReadFreshness {
  return {
    source: "rpc",
    observedHead: snapshot.observedHead,
    snapshotBlock: snapshot.blockNumber.toString(),
    snapshotVerified: true,
    indexerReadiness: null,
  };
}

// ------------------------------------------------------------------
// Contract instances
// ------------------------------------------------------------------
const assetRegistry = getContract({
  address: CONTRACTS.assetRegistry,
  abi: AssetRegistryAbi,
  client: publicClient,
});

const vendorRegistry = getContract({
  address: CONTRACTS.vendorRegistry,
  abi: VendorRegistryAbi,
  client: publicClient,
});

const migrationRegistry = getContract({
  address: CONTRACTS.migrationRegistry,
  abi: MigrationRegistryAbi,
  client: publicClient,
});

const auditRegistry = getContract({
  address: CONTRACTS.auditRegistry,
  abi: AuditRegistryAbi,
  client: publicClient,
});

// ------------------------------------------------------------------
// AssetRegistry
// ------------------------------------------------------------------
async function readAssetFromRpc(assetId: string, snapshot: RpcSnapshot): Promise<AssetInfo | null> {
  const id = parseAssetId(assetId);
  const result = await snapshot.read(() =>
    assetRegistry.read.getAsset([id], { blockNumber: snapshot.blockNumber }),
  );
  if (result.orgDid === "0x0000000000000000000000000000000000000000") {
    return null;
  }
  return {
    asset_id: assetId,
    org_did: result.orgDid,
    cbom_hash: result.cbomHash,
    metadata_uri: result.metadataURI,
    timestamp: Number(result.timestamp),
    last_updated: Number(result.lastUpdated),
    active: result.active,
  };
}

/**
 * Fetch a CBOM registration by its on-chain asset ID.
 * @param assetId - 0x-prefixed 32-byte hex asset ID
 * @returns An AssetInfo object, or null if the asset does not exist.
 */
export async function getAsset(assetId: string): Promise<AssetInfo | null> {
  // Indexed path (fast, avoids an RPC round-trip).
  if (pool && (await isIndexerReadable(INDEXER_STREAM_KEYS.assets))) {
    try {
      const res = await pool.query<{
        asset_id: string;
        org_did: string;
        cbom_hash: string;
        metadata_uri: string;
        timestamp: string | number;
        last_updated: string | number;
        active: boolean;
      }>(
        `SELECT asset_id, org_did, cbom_hash, metadata_uri, timestamp, last_updated, active
         FROM assets WHERE asset_id=$1`,
        [assetId.toLowerCase()],
      );
      if (res.rows.length) {
        const r = res.rows[0];
        return {
          asset_id: r.asset_id,
          org_did: r.org_did,
          cbom_hash: r.cbom_hash,
          metadata_uri: r.metadata_uri,
          timestamp: Number(r.timestamp),
          last_updated: Number(r.last_updated),
          active: r.active,
        };
      }
      return null;
    } catch {
      // Schema/bootstrap or transient Postgres failure: use the RPC fallback.
    }
  }

  try {
    const snapshot = await openRpcSnapshot();
    return await readAssetFromRpc(assetId, snapshot);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("AssetNotFound") || msg.includes("execution reverted")) {
      return null;
    }
    throw asChainReadUnavailable(err);
  }
}

/**
 * Verify that an asset exists and is active on-chain.
 * @param assetId - 0x-prefixed 32-byte hex asset ID
 */
export async function verifyAsset(assetId: string): Promise<AssetVerification> {
  const id = parseAssetId(assetId);
  const result = await assetRegistry.read.verifyAsset([id]);
  return {
    asset_id: assetId,
    exists: result[0],
    active: result[1],
    org_did: result[2],
    chain_id: CHAIN.id,
    chain_name: CHAIN.name,
    verified_at: Math.floor(Date.now() / 1000),
  };
}

async function readAssetsAtBlock(
  orgAddress: Address,
  offset: number,
  limit: number,
  snapshot: RpcSnapshot,
): Promise<{ items: AssetInfo[]; total: number }> {
  try {
    const ids = (await snapshot.read(() =>
      assetRegistry.read.getAssetsByOrg([orgAddress], { blockNumber: snapshot.blockNumber }),
    )) as readonly `0x${string}`[];
    // QT-39/QT-75: hard concurrency cap for RPC fan-out. A failed lookup, or
    // an ID advertised by the registry with no record at the pinned block,
    // fails the whole response closed instead of shrinking the page.
    const fetched = await mapSettledWithConcurrency(
      ids.slice(offset, offset + limit),
      async (id) => {
        const item = await readAssetFromRpc(id, snapshot);
        if (item === null) throw new Error("Asset listed by registry is missing at pinned block");
        return item;
      },
    );
    return { items: unwrapSettled(fetched), total: ids.length };
  } catch (err) {
    throw asChainReadUnavailable(err);
  }
}

/**
 * List all asset IDs registered by a given organization.
 * @param orgAddress - The org's wallet address
 */
export async function getAssetsByOrg(
  orgAddress: Address,
  offset = 0,
  limit = 50,
): Promise<Page<AssetInfo>> {
  const indexed = await readIndexed(INDEXER_STREAM_KEYS.assets, () =>
    queryAssets(orgAddress.toLowerCase(), offset, limit),
  );
  if (indexed) {
    const items = indexed.data.rows.map((r: any) => ({
      asset_id: r.asset_id as string,
      org_did: r.org_did as string,
      cbom_hash: r.cbom_hash as string,
      metadata_uri: r.metadata_uri as string,
      timestamp: Number(r.timestamp),
      last_updated: Number(r.last_updated),
      active: r.active as boolean,
    }));
    return {
      ...indexedFreshness(indexed.readiness),
      items,
      total: indexed.data.total,
      offset,
      limit,
    };
  }

  const snapshot = await openRpcSnapshot();
  const page = await readAssetsAtBlock(orgAddress, offset, limit, snapshot);
  return { ...rpcFreshness(snapshot), ...page, offset, limit };
}

// ------------------------------------------------------------------
// VendorRegistry
// ------------------------------------------------------------------
/**
 * Get all attestations posted by a vendor.
 * @param vendorAddress - The vendor's wallet address
 * @returns An array of attestation objects (in chronological order).
 */
export async function getVendorAttestations(
  vendorAddress: Address,
  offset = 0,
  limit = 50,
): Promise<Page<VendorAttestationInfo>> {
  const indexed = await readIndexed(INDEXER_STREAM_KEYS.attestations, () =>
    queryAttestations(vendorAddress.toLowerCase(), offset, limit),
  );
  if (indexed) {
    const items = indexed.data.rows.map((r: any) => ({
      attestation_id: r.attestation_id as string,
      vendor_did: r.vendor_did as string,
      product_id: r.product_id as string,
      version: r.version as string,
      algorithm: r.algorithm as string,
      supported: r.supported as boolean,
      evidence_uri: r.evidence_uri as string,
      timestamp: Number(r.timestamp),
      revoked: r.revoked as boolean,
    }));
    return {
      ...indexedFreshness(indexed.readiness),
      items,
      total: indexed.data.total,
      offset,
      limit,
    };
  }

  const snapshot = await openRpcSnapshot();
  const page = await readVendorAttestationsAtBlock(
    vendorAddress,
    offset,
    limit,
    snapshot,
  );
  return { ...rpcFreshness(snapshot), ...page, offset, limit };
}

async function readVendorAttestationsAtBlock(
  vendorAddress: Address,
  offset: number,
  limit: number,
  snapshot: RpcSnapshot,
): Promise<{ items: VendorAttestationInfo[]; total: number }> {
  try {
    const attestationIds = (await snapshot.read(() =>
      vendorRegistry.read.getAttestationsByVendor([vendorAddress], {
        blockNumber: snapshot.blockNumber,
      }),
    )) as readonly `0x${string}`[];

    // QT-39: parallel bounded reads instead of one RPC round trip per ID.
    // QT-102: one failed read must fail the request, not silently shrink it.
    const page = attestationIds.slice(offset, offset + limit);
    const settled = await mapSettledWithConcurrency(page, async (attId) => {
        const att = await snapshot.read(() =>
          vendorRegistry.read.getAttestation([attId], { blockNumber: snapshot.blockNumber }),
        );
        return {
          attestation_id: attId,
          vendor_did: att.vendorDid,
          product_id: att.productId,
          version: att.version,
          algorithm: att.algorithm,
          supported: att.supported,
          evidence_uri: att.evidenceURI,
          timestamp: Number(att.timestamp),
          revoked: att.revoked,
        };
      });
    return { items: unwrapSettled(settled), total: attestationIds.length };
  } catch (err) {
    throw asChainReadUnavailable(err);
  }
}

/**
 * Check if a specific product version supports a given algorithm.
 */
export async function checkProductSupport(
  productId: string,
  version: string,
  algorithm: string,
): Promise<{ supported: boolean; vendor_did: string; attestation_id: string | null }> {
  const result = await vendorRegistry.read.checkProductSupport([
    productId, version, algorithm,
  ]);
  return {
    supported: result[0],
    vendor_did: result[1],
    attestation_id:
      result[2] === "0x0000000000000000000000000000000000000000000000000000000000000000"
        ? null
        : result[2],
  };
}

// ------------------------------------------------------------------
// MigrationRegistry
// ------------------------------------------------------------------
async function readMigrationProgressAtBlock(
  orgAddress: Address,
  snapshot: RpcSnapshot,
): Promise<{
  total_migrations: number;
  verified_migrations: number;
  unverified_migrations: number;
  }> {
  try {
    const migrationIds = (await snapshot.read(() =>
      migrationRegistry.read.getMigrationsByOrg([orgAddress], {
        blockNumber: snapshot.blockNumber,
      }),
    )) as readonly `0x${string}`[];

    // QT-75: bounded fan-out at the snapshot block. Any failed read fails the
    // whole count closed (QT-102), never undercounts it.
    const settled = await mapSettledWithConcurrency(migrationIds, (migId) =>
      snapshot.read(() =>
        migrationRegistry.read.getMigration([migId], { blockNumber: snapshot.blockNumber }),
      ),
    );
    const migrations = unwrapSettled(settled);
    const verified = migrations.filter((m) => m.verified).length;
    return {
      total_migrations: migrationIds.length,
      verified_migrations: verified,
      unverified_migrations: migrationIds.length - verified,
    };
  } catch (err) {
    throw asChainReadUnavailable(err);
  }
}

/**
 * Get migration progress for an org.
 * @param orgAddress - The org's wallet address
 */
export async function getMigrationProgress(
  orgAddress: Address,
): Promise<MigrationProgressInfo> {
  const org = orgAddress.toLowerCase();
  const streams = [
    ...INDEXER_STREAM_KEYS.migrations,
    ...INDEXER_STREAM_KEYS.assets,
    ...INDEXER_STREAM_KEYS.attestations,
  ];

  // Indexed path: one SQL round-trip joining migrations to their assets,
  // plus asset and attestation counts — replaces per-migration RPC fetches.
  const indexed = await readIndexed(streams, async () => {
    if (!pool) return null;
    if (!(await isIndexerReadable(streams))) return null;
    const res = await pool.query(
      `SELECT
         COUNT(DISTINCT m.migration_id)::int AS total_migrations,
         COUNT(DISTINCT m.migration_id) FILTER (WHERE m.verified)::int AS verified_migrations,
         (SELECT COUNT(*)::int FROM assets a
           WHERE lower(a.org_did) = $1 AND a.active) AS asset_count,
         (SELECT COUNT(*)::int FROM attestations att
           WHERE lower(att.vendor_did) = $1 AND NOT att.revoked) AS attestation_count
       FROM migrations m
       WHERE lower(m.org_did) = $1`,
      [org],
    );
    const r = res.rows[0];
    const total = Number(r.total_migrations);
    const verified = Number(r.verified_migrations);
    return {
      org_address: orgAddress,
      total_migrations: total,
      verified_migrations: verified,
      unverified_migrations: total - verified,
      asset_count: Number(r.asset_count),
      attestation_count: Number(r.attestation_count),
      fetched_at: Math.floor(Date.now() / 1000),
    };
  });
  if (indexed) {
    return { ...indexedFreshness(indexed.readiness), ...indexed.data };
  }

  const snapshot = await openRpcSnapshot();
  const progress = await readMigrationProgressAtBlock(orgAddress, snapshot);
  return {
    ...rpcFreshness(snapshot),
    org_address: orgAddress,
    ...progress,
    fetched_at: Math.floor(Date.now() / 1000),
  };
}

/**
 * Get all migrations recorded for an org, with full detail.
 */
export async function getMigrationsByOrg(
  orgAddress: Address,
  offset = 0,
  limit = 50,
): Promise<Page<MigrationInfo>> {
  const indexed = await readIndexed(INDEXER_STREAM_KEYS.migrations, () =>
    queryMigrations(orgAddress.toLowerCase(), offset, limit),
  );
  if (indexed) {
    const items = indexed.data.rows.map((r: any) => ({
      migration_id: r.migration_id as string,
      asset_id: r.asset_id as string,
      org_did: r.org_did as string,
      from_algorithm: r.from_algorithm as string,
      to_algorithm: r.to_algorithm as string,
      evidence_hash: r.evidence_hash as string,
      evidence_uri: r.evidence_uri as string,
      timestamp: Number(r.timestamp),
      verified: r.verified as boolean,
    }));
    return {
      ...indexedFreshness(indexed.readiness),
      items,
      total: indexed.data.total,
      offset,
      limit,
    };
  }

  const snapshot = await openRpcSnapshot();
  const page = await readMigrationsAtBlock(orgAddress, offset, limit, snapshot);
  return { ...rpcFreshness(snapshot), ...page, offset, limit };
}

async function readMigrationsAtBlock(
  orgAddress: Address,
  offset: number,
  limit: number,
  snapshot: RpcSnapshot,
): Promise<{ items: MigrationInfo[]; total: number }> {
  try {
    const migrationIds = (await snapshot.read(() =>
      migrationRegistry.read.getMigrationsByOrg([orgAddress], {
        blockNumber: snapshot.blockNumber,
      }),
    )) as readonly `0x${string}`[];

    const settled = await mapSettledWithConcurrency(
      migrationIds.slice(offset, offset + limit),
      async (migId): Promise<MigrationInfo> => {
        const m = await snapshot.read(() =>
          migrationRegistry.read.getMigration([migId], { blockNumber: snapshot.blockNumber }),
        );
        return {
          migration_id: migId,
          asset_id: m.assetId,
          org_did: m.orgDid,
          from_algorithm: m.fromAlgorithm,
          to_algorithm: m.toAlgorithm,
          evidence_hash: m.evidenceHash,
          evidence_uri: m.evidenceURI,
          timestamp: Number(m.timestamp),
          verified: m.verified,
        };
      },
    );
    return { items: unwrapSettled(settled), total: migrationIds.length };
  } catch (err) {
    throw asChainReadUnavailable(err);
  }
}

/**
 * Fetch a single migration by its ID.
 */
export async function getMigration(
  migrationId: string,
): Promise<MigrationInfo | null> {
  const id = parseAssetId(migrationId);
  try {
    const snapshot = await openRpcSnapshot();
    const m = await snapshot.read(() =>
      migrationRegistry.read.getMigration([id], {
        blockNumber: snapshot.blockNumber,
      }),
    );
    return {
      migration_id: migrationId,
      asset_id: m.assetId,
      org_did: m.orgDid,
      from_algorithm: m.fromAlgorithm,
      to_algorithm: m.toAlgorithm,
      evidence_hash: m.evidenceHash,
      evidence_uri: m.evidenceURI,
      timestamp: Number(m.timestamp),
      verified: m.verified,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("MigrationNotFound") || msg.includes("execution reverted")) {
      return null;
    }
    throw asChainReadUnavailable(err);
  }
}

// ------------------------------------------------------------------
// AuditRegistry
// ------------------------------------------------------------------
async function readLatestAuditAtBlock(
  orgAddress: Address,
  snapshot: RpcSnapshot,
): Promise<LatestAuditInfo> {
  try {
    const result = await snapshot.read(() =>
      auditRegistry.read.getLatestAudit([orgAddress], { blockNumber: snapshot.blockNumber }),
    );
    return {
      org_address: orgAddress,
      exists: result[0],
      result: auditResultName(result[1]),
      result_code: result[1],
      timestamp: Number(result[2]),
    };
  } catch (err) {
    throw asChainReadUnavailable(err);
  }
}

/**
 * Get the latest audit result for an org.
 */
export async function getLatestAudit(
  orgAddress: Address,
): Promise<LatestAuditInfo> {
  const snapshot = await openRpcSnapshot();
  return readLatestAuditAtBlock(orgAddress, snapshot);
}

// ------------------------------------------------------------------
// Org summary (indexer-backed)
// ------------------------------------------------------------------
export async function getOrgSummary(orgAddress: Address): Promise<OrgSummary> {
  const indexed = await readIndexed(INDEXER_STREAM_KEYS.summary, () =>
    querySummary(orgAddress.toLowerCase()),
  );
  if (indexed) {
    const auditRow = indexed.data.latest_audit as { result: number; timestamp: string } | null;
    return {
      ...indexedFreshness(indexed.readiness),
      org: orgAddress,
      asset_count: indexed.data.asset_count,
      migration_counts: {
        total: indexed.data.migration_counts.total,
        verified: indexed.data.migration_counts.verified,
        unverified: indexed.data.migration_counts.unverified,
      },
      latest_audit: auditRow
        ? {
            org_address: orgAddress,
            exists: true,
            result: auditResultName(auditRow.result),
            result_code: auditRow.result,
            timestamp: Number(auditRow.timestamp),
          }
        : null,
    };
  }

  // A summary is composed from several reads. When the indexer cannot serve
  // the whole summary, take ONE RPC snapshot and read every component at that
  // exact block; never splice indexer-backed asset rows into an RPC summary.
  const snapshot = await openRpcSnapshot();
  try {
    const [assets, progress, latestAudit] = await Promise.all([
      readAssetsAtBlock(orgAddress, 0, 1, snapshot),
      readMigrationProgressAtBlock(orgAddress, snapshot),
      readLatestAuditAtBlock(orgAddress, snapshot),
    ]);
    return {
      ...rpcFreshness(snapshot),
      org: orgAddress,
      asset_count: assets.total,
      migration_counts: {
        total: progress.total_migrations,
        verified: progress.verified_migrations,
        unverified: progress.unverified_migrations,
      },
      latest_audit: latestAudit.exists ? latestAudit : null,
    };
  } catch (err) {
    throw asChainReadUnavailable(err);
  }
}

export interface DecodedTxEvent {
  contract: string | null;
  address: string;
  event_name: string | null;
  args: Record<string, string>;
}

export interface TransactionVerification {
  tx_hash: string;
  found: boolean;
  chain_id: number;
  chain_name: string;
  block_number: number | null;
  timestamp: number | null;
  status: "success" | "reverted" | "not_found";
  from: string | null;
  to: string | null;
  matched_contract: string | null;
  gas_used: string | null;
  explorer_url: string;
  decoded_events: DecodedTxEvent[];
}

const CONTRACT_ABI_LIST: Array<{ name: string; address: Address; abi: readonly unknown[] }> = [
  { name: "AssetRegistry", address: CONTRACTS.assetRegistry, abi: AssetRegistryAbi },
  { name: "VendorRegistry", address: CONTRACTS.vendorRegistry, abi: VendorRegistryAbi },
  { name: "MigrationRegistry", address: CONTRACTS.migrationRegistry, abi: MigrationRegistryAbi },
  { name: "AuditRegistry", address: CONTRACTS.auditRegistry, abi: AuditRegistryAbi },
  { name: "RevocationAnchor", address: CONTRACTS.revocationAnchor, abi: RevocationAnchorAbi },
  { name: "PolicyCommitment", address: CONTRACTS.policyCommitment, abi: PolicyCommitmentAbi },
  { name: "SchemaRegistry", address: CONTRACTS.schemaRegistry, abi: SchemaRegistryAbi },
  { name: "TrustAnchorRegistry", address: CONTRACTS.trustAnchorRegistry, abi: TrustAnchorRegistryAbi },
];

function matchContractName(addr: string | null | undefined): string | null {
  if (!addr) return null;
  const target = addr.toLowerCase();
  for (const item of CONTRACT_ABI_LIST) {
    if (!isZeroAddress(item.address) && item.address.toLowerCase() === target) {
      return item.name;
    }
  }
  return null;
}

function serializeEventArgs(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Array.isArray(v)) {
      out[k] = v.map((item) => String(item)).join(", ");
    } else if (v !== undefined) {
      out[k] = String(v);
    }
  }
  return out;
}

/**
 * Independently verify a transaction hash directly against the configured RPC
 * (Base Sepolia by default), matching known Q-Trust registries and decoding events.
 */
export async function verifyTransactionHash(txHash: string): Promise<TransactionVerification> {
  const hash = parseAssetId(txHash);
  const explorerBase = (CHAIN.blockExplorers?.default?.url ?? "https://sepolia.basescan.org").replace(/\/$/, "");
  const explorerUrl = `${explorerBase}/tx/${hash}`;

  let receipt: Awaited<ReturnType<typeof publicClient.getTransactionReceipt>>;
  try {
    receipt = await publicClient.getTransactionReceipt({ hash });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes("not found") || msg.toLowerCase().includes("could not be found")) {
      return {
        tx_hash: hash,
        found: false,
        chain_id: CHAIN.id,
        chain_name: CHAIN.name,
        block_number: null,
        timestamp: null,
        status: "not_found",
        from: null,
        to: null,
        matched_contract: null,
        gas_used: null,
        explorer_url: explorerUrl,
        decoded_events: [],
      };
    }
    throw err;
  }

  let timestamp: number | null = null;
  try {
    const block = await publicClient.getBlock({ blockNumber: receipt.blockNumber });
    timestamp = Number(block.timestamp);
  } catch {
    timestamp = null;
  }

  const decodedEvents: DecodedTxEvent[] = [];
  for (const log of receipt.logs ?? []) {
    const contractName = matchContractName(log.address);
    let eventName: string | null = null;
    let args: Record<string, string> = {};
    const candidateAbis = contractName
      ? CONTRACT_ABI_LIST.filter((c) => c.name === contractName)
      : CONTRACT_ABI_LIST;

    for (const candidate of candidateAbis) {
      try {
        const decoded = decodeEventLog({
          abi: candidate.abi as any,
          data: log.data,
          topics: log.topics,
        }) as { eventName?: string; args?: unknown };
        eventName = decoded.eventName ?? null;
        args = serializeEventArgs(decoded.args);
        break;
      } catch {
        // try next ABI
      }
    }
    decodedEvents.push({
      contract: contractName,
      address: log.address,
      event_name: eventName,
      args,
    });
  }

  const toContract = matchContractName(receipt.to) ?? decodedEvents.find((e) => e.contract)?.contract ?? null;

  return {
    tx_hash: hash,
    found: true,
    chain_id: CHAIN.id,
    chain_name: CHAIN.name,
    block_number: Number(receipt.blockNumber),
    timestamp,
    status: receipt.status === "success" ? "success" : "reverted",
    from: receipt.from,
    to: receipt.to ?? null,
    matched_contract: toContract,
    gas_used: receipt.gasUsed ? String(receipt.gasUsed) : null,
    explorer_url: explorerUrl,
    decoded_events: decodedEvents,
  };
}
