/**
 * Commit-bound assessment manifest (Mission 4, R-1).
 *
 * One deterministic, versioned record binding an assessment to the exact
 * immutable inputs it was produced from:
 *   repository + resolved commit SHA + engine identity/version +
 *   assessment policy + evidence digest + timestamps + supersession link.
 *
 * The manifest is the unit that gets anchored (EAS mirror / registries)
 * and independently verified (standalone verifier). Its SHA-256 digest
 * over canonical JSON is the binding commitment: change any bound field
 * and the digest changes. Findings themselves are NOT in the manifest —
 * only their count/severity digest — so no source content is committed
 * on-chain, only hashes.
 *
 * Canonicalization mirrors evidence-store.ts (recursive sorted keys) —
 * values only, never serialization order.
 */
import { createHash } from "node:crypto";

export const MANIFEST_SCHEMA_VERSION = 1;

export interface ScannerIdentity {
  /** e.g. "qtrust-inspector" | "qtrust-pattern-ast-v1" | "semgrep" */
  engine_id: string;
  engine_type: "pattern" | "ast" | "ml" | "saas";
  /** Tool version string, e.g. package version or git sha of rules. */
  engine_version: string;
  /** sha256 hex of the effective scan configuration, or null if none. */
  config_hash: string | null;
  /** ML model id when a real checkpoint ran; null for deterministic engines. */
  model_id: string | null;
}

export interface AssessmentManifest {
  schema_version: typeof MANIFEST_SCHEMA_VERSION;
  /** Deterministic content-derived id: sha256 of the identity fields (see computeAssessmentId). */
  assessment_id: string;
  repository: string;
  /** Full 40-hex resolved commit SHA — never a mutable ref. */
  commit_sha: string;
  ref_input?: string;
  scanner: ScannerIdentity;
  /** Policy identifier, e.g. "nist-sp800-131a+cnssa-2.0". */
  assessment_policy: string;
  scan_type: "source" | "manifests" | "full" | "snippet";
  findings_count: number;
  /** sha256 of canonical findings summary (ids+severities), hex. */
  findings_digest: string;
  /** sha256 hex of the evidence bundle/chain anchor at assessment time. */
  evidence_digest: string;
  created_at: string;
  /** Previous assessment this one supersedes (same repo+commit lineage), or null. */
  supersedes: string | null;
  issuer_did?: string;
}

const SHA40_RE = /^[0-9a-f]{40}$/;
const SHA256_RE = /^[0-9a-f]{64}$/;

/** Recursive sorted-key canonical form (shared algorithm with evidence-store). */
export function canonicalizeManifestValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeManifestValue);
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(source).sort()) {
      if (source[key] !== undefined) sorted[key] = canonicalizeManifestValue(source[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalManifestJson(manifest: AssessmentManifest): string {
  return JSON.stringify(canonicalizeManifestValue(manifest));
}

/** SHA-256 over the canonical manifest JSON — the anchored commitment. */
export function manifestDigest(manifest: AssessmentManifest): string {
  return createHash("sha256").update(canonicalManifestJson(manifest)).digest("hex");
}

/**
 * Content-derived assessment id from the identity tuple (everything except
 * created_at/assessment_id itself). Same inputs -> same id (deterministic);
 * any bound change -> new id. created_at is excluded so re-assessing the
 * same commit with the same evidence reproduces the same assessment.
 */
export function computeAssessmentId(input: Omit<AssessmentManifest, "assessment_id" | "created_at">): string {
  const identity = canonicalizeManifestValue({
    schema_version: input.schema_version,
    repository: input.repository,
    commit_sha: input.commit_sha,
    scanner: input.scanner,
    assessment_policy: input.assessment_policy,
    scan_type: input.scan_type,
    findings_count: input.findings_count,
    findings_digest: input.findings_digest,
    evidence_digest: input.evidence_digest,
    supersedes: input.supersedes,
  });
  return createHash("sha256").update(JSON.stringify(identity)).digest("hex");
}

export interface ManifestValidation {
  valid: boolean;
  errors: string[];
}

/** Strict structural validation; the verifier rejects anything failing here. */
export function validateManifest(manifest: unknown): ManifestValidation {
  const errors: string[] = [];
  if (!manifest || typeof manifest !== "object") {
    return { valid: false, errors: ["manifest is not an object"] };
  }
  const m = manifest as Record<string, unknown>;
  if (m.schema_version !== MANIFEST_SCHEMA_VERSION) {
    errors.push(`unsupported schema_version: ${String(m.schema_version)}`);
  }
  if (typeof m.repository !== "string" || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(m.repository)) {
    errors.push("repository must be canonical owner/name");
  }
  if (typeof m.commit_sha !== "string" || !SHA40_RE.test(m.commit_sha)) {
    errors.push("commit_sha must be a full 40-hex resolved SHA (mutable refs are not identities)");
  }
  const scanner = m.scanner as Record<string, unknown> | undefined;
  if (!scanner || typeof scanner !== "object") {
    errors.push("scanner identity is required");
  } else {
    if (typeof scanner.engine_id !== "string" || !scanner.engine_id) errors.push("scanner.engine_id required");
    if (!["pattern", "ast", "ml", "saas"].includes(String(scanner.engine_type))) {
      errors.push("scanner.engine_type must be pattern|ast|ml|saas");
    }
    if (typeof scanner.engine_version !== "string" || !scanner.engine_version) {
      errors.push("scanner.engine_version required");
    }
    if (scanner.config_hash !== null && !(typeof scanner.config_hash === "string" && SHA256_RE.test(scanner.config_hash))) {
      errors.push("scanner.config_hash must be null or sha256 hex");
    }
    if (scanner.model_id !== null && typeof scanner.model_id !== "string") {
      errors.push("scanner.model_id must be null or a string");
    }
    if (scanner.engine_type !== "ml" && scanner.model_id !== null) {
      errors.push("model_id may be set only when engine_type is ml (deterministic engines ran no model)");
    }
  }
  if (typeof m.assessment_policy !== "string" || !m.assessment_policy) errors.push("assessment_policy required");
  if (!["source", "manifests", "full", "snippet"].includes(String(m.scan_type))) {
    errors.push("scan_type invalid");
  }
  if (typeof m.findings_count !== "number" || !Number.isInteger(m.findings_count) || m.findings_count < 0) {
    errors.push("findings_count must be a non-negative integer");
  }
  if (typeof m.findings_digest !== "string" || !SHA256_RE.test(m.findings_digest)) {
    errors.push("findings_digest must be sha256 hex");
  }
  if (typeof m.evidence_digest !== "string" || !SHA256_RE.test(m.evidence_digest)) {
    errors.push("evidence_digest must be sha256 hex");
  }
  if (typeof m.created_at !== "string" || Number.isNaN(Date.parse(m.created_at))) {
    errors.push("created_at must be an ISO timestamp");
  }
  if (m.supersedes !== null && !(typeof m.supersedes === "string" && SHA256_RE.test(m.supersedes))) {
    errors.push("supersedes must be null or an assessment id (sha256 hex)");
  }
  if (typeof m.assessment_id !== "string" || !SHA256_RE.test(m.assessment_id)) {
    errors.push("assessment_id must be sha256 hex");
  } else if (errors.length === 0) {
    const recomputed = computeAssessmentId(m as unknown as Omit<AssessmentManifest, "assessment_id" | "created_at">);
    if (recomputed !== m.assessment_id) errors.push("assessment_id does not match identity fields (tampered or stale)");
  }
  return { valid: errors.length === 0, errors };
}

/**
 * Digest over a findings summary: algorithm+severity+location per finding,
 * canonicalized. Binds the manifest to the evidence without embedding it.
 * Callers pass lightweight finding projections (never raw source).
 */
export function computeFindingsDigest(
  findings: Array<{ algorithm?: string; severity?: string; file?: string; line?: number }>,
): string {
  const projection = findings.map((f) => ({
    algorithm: String(f.algorithm ?? ""),
    severity: String(f.severity ?? ""),
    file: String(f.file ?? ""),
    line: typeof f.line === "number" ? f.line : 0,
  }));
  return createHash("sha256")
    .update(JSON.stringify(canonicalizeManifestValue(projection)))
    .digest("hex");
}

/** Assemble a complete manifest (id computed; created_at supplied by caller for determinism in tests). */
export function buildManifest(
  input: Omit<AssessmentManifest, "assessment_id">,
): AssessmentManifest {
  const assessment_id = computeAssessmentId(input);
  return { ...input, assessment_id };
}
