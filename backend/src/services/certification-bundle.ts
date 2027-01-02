/**
 * Certification bundle shape and pure helpers (extracted from
 * services/certification.ts, QT-38).
 *
 * Types, the schema constant and the hashing/Merkle helpers only: no RPC, no
 * config, no signing. BUNDLE_SCHEMA lives here because CertificationBundle
 * references it via `typeof`; leaving it behind would point this module back
 * at the one it was extracted from.
 */
import { createHash } from "node:crypto";
import { canonicalJson } from "./vc.js";

export const BUNDLE_SCHEMA = "qtrust.certification.v1";

export interface CertificationPolicy {
  id: string;
  version: string;
  description: string;
  require_asset_evidence: boolean;
  require_audit: boolean;
  max_audit_age_days: number;
  reject_failed_audit: boolean;
  min_verified_migration_ratio: number;
  require_revocation_root: boolean;
  max_validity_days: number;
  default_validity_days: number;
}

export type EvidenceKind = "asset" | "migration" | "attestation" | "audit";

export interface EvidenceLeaf {
  kind: EvidenceKind;
  id: string;
  /** sha256 over the canonical JSON of `record`. */
  digest: string;
  record: Record<string, unknown>;
}

export interface MerkleEvidence {
  hash_algorithm: "sha256";
  leaf_count: number;
  merkle_root: string;
  leaves: EvidenceLeaf[];
}

export interface BundleAnchor {
  chain_id: number;
  chain_name: string;
  block_number: number | null;
  block_hash: string | null;
  block_timestamp: number | null;
  anchored: boolean;
}

export interface RevocationState {
  checked: boolean;
  root: string | null;
  configured: boolean;
}

export interface EvidenceCoverageBucket {
  included: number;
  total: number;
  complete: boolean;
}

export interface EvidenceCoverage {
  assets: EvidenceCoverageBucket;
  migrations: EvidenceCoverageBucket;
  attestations: EvidenceCoverageBucket;
}

export interface BundleClaims {
  asset_count: number;
  migration_counts: { total: number; verified: number; unverified: number };
  latest_audit: {
    exists: boolean;
    result: string;
    result_code: number;
    timestamp: number;
  } | null;
  attestation_count: number;
  revocation: RevocationState;
  /** QT-107: signed statement of what evidence was embedded vs available. */
  evidence_coverage?: EvidenceCoverage;
}

export interface BundleProof {
  type: "Ed25519Signature2020";
  created: string;
  verificationMethod: string;
  proofPurpose: "assertionMethod";
  proofValue: string;
}

export interface CertificationBundle {
  schema: typeof BUNDLE_SCHEMA;
  bundle_id: string;
  issued_at: string;
  valid_from: string;
  valid_until: string;
  issuer: string;
  subject: { org: string; chain_id: number };
  verdict: "CERTIFIED" | "CONDITIONAL";
  redacted?: boolean;
  policy: CertificationPolicy;
  claims: BundleClaims;
  evidence: MerkleEvidence;
  anchor: BundleAnchor;
  caveats: string[];
  digest: string;
  proof: BundleProof;
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

export function evidenceLeafHash(leaf: Pick<EvidenceLeaf, "kind" | "id" | "digest">): string {
  return sha256Hex(canonicalJson({ kind: leaf.kind, id: leaf.id, digest: leaf.digest }));
}

/**
 * Deterministic Merkle root. Leaves are sorted so the root does not depend on
 * query order; odd levels duplicate the last node (Bitcoin-style), which is
 * unambiguous because leaf count is committed in the bundle.
 */
export function merkleRoot(leafHashes: string[]): string {
  if (leafHashes.length === 0) {
    return `0x${sha256Hex("qtrust:empty-evidence")}`;
  }
  let level = [...leafHashes].sort();
  while (level.length > 1) {
    const next: string[] = [];
    for (let i = 0; i < level.length; i += 2) {
      const left = level[i];
      const right = i + 1 < level.length ? level[i + 1] : left;
      next.push(sha256Hex(left + right));
    }
    level = next;
  }
  return `0x${level[0]}`;
}

/** Digest of everything in the bundle except `digest` and `proof`. */
export function bundleDigest(bundle: CertificationBundle | Record<string, unknown>): string {
  const body: Record<string, unknown> = { ...bundle };
  delete body.digest;
  delete body.proof;
  return `sha256:${sha256Hex(canonicalJson(body))}`;
}

/**
 * Content-derived bundle id: a name-based UUID (RFC 4122 bit layout, SHA-256
 * in place of SHA-1) over the canonical bundle without its own id. Re-issuing
 * an unchanged assertion therefore reproduces the same bundle byte for byte —
 * which is what makes the cross-language fixture reproducible — and a verifier
 * can tell a duplicate claim from a new one. Same principle as the keccak256
 * registry ids in ADR 0006.
 */
export function bundleId(content: Record<string, unknown>): string {
  const hex = sha256Hex(canonicalJson(content));
  const variant = ((Number.parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  const groups = [
    hex.slice(0, 8),
    hex.slice(8, 12),
    `5${hex.slice(13, 16)}`,
    `${variant}${hex.slice(17, 20)}`,
    hex.slice(20, 32),
  ];
  return `urn:uuid:${groups.join("-")}`;
}

export function auditTimestamp(value: { timestamp: number } | null): number | null {
  if (!value || !Number.isFinite(value.timestamp) || value.timestamp <= 0) return null;
  return value.timestamp;
}
