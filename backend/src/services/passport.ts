/**
 * Quantum Readiness Passport builder.
 *
 * Strictly enforces the separation between:
 *   1. discovered cryptographic assets
 *   2. assets requiring review (broken / weakened / non-compliant)
 *   3. PQC migration candidates (planned/recommended — NEVER counted as completed)
 *   4. independently verified migration attestations (on-chain verified === true)
 *   5. immutable CBOM evidence commitment hash
 */
import { createHash } from "node:crypto";
import type { Address } from "viem";
import { CHAIN, CONTRACTS, isZeroAddress } from "../config.js";
import { RevocationAnchorAbi, TrustAnchorRegistryAbi } from "../lib/abis.js";
import {
  getAssetsByOrg,
  getLatestAudit,
  getMigrationProgress,
  getMigrationsByOrg,
  getOrgSummary,
} from "./verify.js";
import { getPublicClient } from "./rpc-pool.js";

const publicClient = getPublicClient();

export interface PassportAssetInput {
  asset_id?: string;
  algorithm?: string;
  criticality?: string;
  pqc_ready?: boolean;
  file?: string;
  severity?: string;
  verified_migration?: boolean;
}

export interface QuantumPassport {
  passport_version: "1.0";
  project_name: string;
  org_did: string | null;
  source: "onchain" | "cbom-scan";
  generated_at: string;
  readiness_score: number;
  score_label: string;
  metrics: {
    discovered_assets: number;
    assets_requiring_review: number;
    pqc_migration_candidates: number;
    verified_migration_attestations: number;
    pqc_ready_discovered: number;
  };
  cbom_evidence_hash: string;
  onchain_status: {
    chain_id: number;
    chain_name: string;
    latest_audit_result: string | null;
    accredited_trust_anchor: boolean | null;
    revocation_root: string | null;
    verifiable: boolean;
  };
  construct_validity_note: string;
  trust_assumptions: string[];
  verify_cli_command: string;
  assets_preview: Array<{
    asset_id: string;
    algorithm: string;
    status: "pqc_ready" | "verified_migration" | "migration_candidate" | "review_required";
  }>;
}

function isPqcAlgorithmName(algorithm: string): boolean {
  const up = algorithm.toUpperCase();
  return (
    up.includes("ML-KEM") ||
    up.includes("ML-DSA") ||
    up.includes("SLH-DSA") ||
    up.includes("KYBER") ||
    up.includes("DILITHIUM") ||
    up.includes("SPHINCS") ||
    up.includes("FALCON") ||
    up.includes("HQC") ||
    up.includes("AES-256") ||
    up.includes("SHA-384") ||
    up.includes("SHA-512") ||
    up.includes("SHA3")
  );
}

/** Build a passport from any CBOM scan or asset list without requiring a wallet. */
export function buildPassportFromScan(input: {
  project_name?: string;
  org_did?: string | null;
  cbom_hash?: string;
  assets: PassportAssetInput[];
}): QuantumPassport {
  const normalized = input.assets.map((item, idx) => {
    const algorithm = (item.algorithm || "UNKNOWN").trim();
    // QT-44: caller-supplied `verified_migration` is a CLAIM, not proof.
    // This builder has no chain evidence, so a cbom-scan passport must
    // never count claimed migrations as verified attestations (only
    // getOrgPassport's chain reads may). Claimed-verified assets still
    // surface as pqc_ready/migration_candidate per their algorithm.
    const verified = false;
    const pqcReady = item.pqc_ready === true || isPqcAlgorithmName(algorithm);
    const id = item.asset_id || `asset-${String(idx + 1).padStart(4, "0")}`;
    return {
      asset_id: id,
      algorithm,
      verified,
      pqcReady,
      needsReview: !pqcReady && !verified,
    };
  });

  const discovered = normalized.length;
  const pqcReadyCount = normalized.filter((a) => a.pqcReady && !a.verified).length;
  const verifiedMigrations = normalized.filter((a) => a.verified).length;
  // Migration candidates are non-PQC-ready assets NOT yet verified on-chain.
  const reviewRequired = normalized.filter((a) => a.needsReview).length;
  const candidates = reviewRequired;

  // Transparent deterministic readiness score: verified migrations + existing PQC-ready ratio,
  // never crediting unverified planned candidates as complete.
  const numerator = pqcReadyCount + verifiedMigrations;
  const score = discovered > 0 ? Math.round((numerator / discovered) * 100) : 0;

  const computedHash =
    input.cbom_hash && /^0x[0-9a-fA-F]{64}$/.test(input.cbom_hash)
      ? input.cbom_hash
      : `0x${createHash("sha256")
          .update(JSON.stringify({ project: input.project_name ?? "q-trust-scan", assets: normalized }))
          .digest("hex")}`;

  const firstHexAsset = normalized.find((a) => /^0x[0-9a-fA-F]{64}$/.test(a.asset_id))?.asset_id;

  return {
    passport_version: "1.0",
    project_name: input.project_name?.trim() || "Scanned Cryptographic Estate",
    org_did: input.org_did ?? null,
    source: "cbom-scan",
    generated_at: new Date().toISOString(),
    readiness_score: score,
    score_label:
      "Observed readiness ratio ((PQC-ready + on-chain verified) / discovered) — planned candidates excluded",
    metrics: {
      discovered_assets: discovered,
      assets_requiring_review: reviewRequired,
      pqc_migration_candidates: candidates,
      verified_migration_attestations: verifiedMigrations,
      pqc_ready_discovered: pqcReadyCount,
    },
    cbom_evidence_hash: computedHash,
    onchain_status: {
      chain_id: CHAIN.id,
      chain_name: CHAIN.name,
      latest_audit_result: null,
      accredited_trust_anchor: null,
      revocation_root: null,
      verifiable: Boolean(firstHexAsset),
    },
    construct_validity_note:
      "Discovered assets, predicted migration candidates, and independently verified migration attestations are strictly separated. " +
      "A planned migration never raises verified_migration_attestations or readiness_score until attested and verified. " +
      "This cbom-scan passport is unsigned and unverified: caller-claimed verified_migration flags are ignored.",
    trust_assumptions: [
      "Private source code and sensitive CBOM contents stay off-chain; only hashes and attestations are anchored.",
      "Readiness ratio reflects scan coverage + verified transitions, not formal proof against side-channel bugs.",
      "PQC signatures (ML-DSA / SLH-DSA) verify off-chain/bridge payloads and do not alter base L1/L2 secp256k1 consensus.",
    ],
    verify_cli_command: firstHexAsset
      ? `crypto-inspector verify ${firstHexAsset}`
      : `qtrust passport verify --hash ${computedHash}`,
    assets_preview: normalized.slice(0, 25).map((a) => ({
      asset_id: a.asset_id,
      algorithm: a.algorithm,
      status: a.verified
        ? "verified_migration"
        : a.pqcReady
          ? "pqc_ready"
          : "migration_candidate",
    })),
  };
}

/** Build a live on-chain Quantum Readiness Passport for a registered Base Sepolia org DID. */
export async function getOrgPassport(orgAddress: Address): Promise<QuantumPassport> {
  const [summary, assetsPage, progress, migrationsPage, latestAudit] = await Promise.all([
    getOrgSummary(orgAddress),
    getAssetsByOrg(orgAddress, 0, 25),
    getMigrationProgress(orgAddress),
    getMigrationsByOrg(orgAddress, 0, 25),
    getLatestAudit(orgAddress),
  ]);

  let accredited: boolean | null = null;
  if (!isZeroAddress(CONTRACTS.trustAnchorRegistry)) {
    try {
      accredited = await publicClient.readContract({
        address: CONTRACTS.trustAnchorRegistry,
        abi: TrustAnchorRegistryAbi,
        functionName: "isIssuerAccredited",
        args: [orgAddress],
      });
    } catch {
      accredited = null;
    }
  }

  let revocationRoot: string | null = null;
  if (!isZeroAddress(CONTRACTS.revocationAnchor)) {
    try {
      revocationRoot = await publicClient.readContract({
        address: CONTRACTS.revocationAnchor,
        abi: RevocationAnchorAbi,
        functionName: "getRevocationRoot",
        args: [orgAddress],
      });
    } catch {
      revocationRoot = null;
    }
  }

  const discovered = summary.asset_count;
  const totalMigrations = progress.total_migrations;
  const verifiedMigrations = progress.verified_migrations;
  const unverifiedCandidates = progress.unverified_migrations;

  const denominator = Math.max(discovered, totalMigrations, 1);
  const score =
    discovered === 0 && totalMigrations === 0
      ? 0
      : Math.min(100, Math.round((verifiedMigrations / denominator) * 100));

  const latestCbomHash =
    assetsPage.items[0]?.cbom_hash ??
    `0x${createHash("sha256").update(orgAddress.toLowerCase()).digest("hex")}`;

  const preview: QuantumPassport["assets_preview"] = [
    ...migrationsPage.items.map((m) => ({
      asset_id: m.asset_id,
      algorithm: `${m.from_algorithm} -> ${m.to_algorithm}`,
      status: (m.verified ? "verified_migration" : "migration_candidate") as
        | "verified_migration"
        | "migration_candidate",
    })),
    ...assetsPage.items
      .filter((a) => !migrationsPage.items.some((m) => m.asset_id.toLowerCase() === a.asset_id.toLowerCase()))
      .map((a) => ({
        asset_id: a.asset_id,
        algorithm: "On-chain CBOM asset",
        status: "review_required" as const,
      })),
  ].slice(0, 25);

  return {
    passport_version: "1.0",
    project_name: `On-Chain Organization ${orgAddress.slice(0, 6)}…${orgAddress.slice(-4)}`,
    org_did: orgAddress,
    source: "onchain",
    generated_at: new Date().toISOString(),
    readiness_score: score,
    score_label:
      "Verified on-chain migration ratio (verified_migrations / max(discovered_assets, total_migrations))",
    metrics: {
      discovered_assets: discovered,
      assets_requiring_review: Math.max(0, discovered - verifiedMigrations),
      pqc_migration_candidates: unverifiedCandidates,
      verified_migration_attestations: verifiedMigrations,
      pqc_ready_discovered: verifiedMigrations,
    },
    cbom_evidence_hash: latestCbomHash,
    onchain_status: {
      chain_id: CHAIN.id,
      chain_name: CHAIN.name,
      latest_audit_result: latestAudit.exists ? latestAudit.result : "NO_AUDIT",
      accredited_trust_anchor: accredited,
      revocation_root: revocationRoot,
      verifiable: discovered > 0 || totalMigrations > 0,
    },
    construct_validity_note:
      "Only migrations marked verified=true on MigrationRegistry count toward verified_migration_attestations and readiness_score.",
    trust_assumptions: [
      "Records are read directly from deployed Base Sepolia contracts via public RPC/indexer.",
      "Unverified migration submissions remain in pqc_migration_candidates until auditor/verifier approval.",
      "Anyone can verify any assetId or txHash directly on BaseScan or via crypto-inspector CLI without Q-Trust servers.",
    ],
    verify_cli_command: assetsPage.items[0]
      ? `crypto-inspector verify ${assetsPage.items[0].asset_id}`
      : `curl https://qtrust-backend.vercel.app/v1/passport/${orgAddress}`,
    assets_preview: preview,
  };
}
