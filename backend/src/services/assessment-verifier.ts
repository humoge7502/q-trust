/**
 * Standalone assessment verifier (Mission 4, R-2/R-9).
 *
 * Validates a bound assessment WITHOUT trusting the Q-Trust backend:
 * given only the manifest JSON + the on-chain attestation fields
 * (fetched by the caller from EAS/chain, or supplied directly), it
 * recomputes every digest and returns a typed verdict with reasons.
 *
 * Verdicts: VALID | INVALID | EXPIRED | REVOKED | SUPERSEDED |
 * INCOMPLETE | UNSUPPORTED | UNVERIFIABLE (infrastructure unavailable —
 * never upgraded to a pass).
 *
 * This module performs NO network I/O and reads NO Q-Trust state: chain
 * reads are injected by the CLI wrapper so the core is testable offline
 * and usable from any environment with an RPC endpoint.
 */
import {
  manifestDigest,
  validateManifest,
  type AssessmentManifest,
} from "./assessment-manifest.js";
import { decodeBoundAssessmentData } from "./eas-anchor.js";
import type { Hex } from "viem";

export type VerificationVerdict =
  | "VALID"
  | "INVALID"
  | "EXPIRED"
  | "REVOKED"
  | "SUPERSEDED"
  | "INCOMPLETE"
  | "UNSUPPORTED"
  | "UNVERIFIABLE";

export interface ChainAttestationView {
  /** Schema UID the attestation was issued under. */
  schemaUid: string;
  /** Attester (issuer) address. */
  attester: string;
  /** Raw EAS data payload (hex). */
  data: Hex;
  /** True when the attestation has been revoked on-chain. */
  revoked: boolean;
  /** Expiration unix seconds, 0 = never (schema-level). */
  expirationTime: bigint;
  /**
   * Attestation creation time (unix seconds) from chain data
   * (EAS Attestation.time). Mission 4.1: when present, a time in the
   * future beyond a 5-minute clock-skew allowance is INVALID — a
   * future-dated attestation is not yet trustworthy evidence.
   */
  attestationTime?: bigint;
}

export interface VerificationPolicy {
  /** Expected schema UID (lowercase hex, with or without 0x). */
  expectedSchemaUid: string;
  /** Allowed issuer/attester addresses (lowercase). Empty = any (not recommended). */
  trustedIssuers: string[];
  /** Expected chain id the attestation must live on. */
  expectedChainId: number;
  /** Chain id the attestation was actually fetched from. */
  actualChainId: number;
  /** Assessment ids known to be superseded by a newer bound assessment. */
  supersededAssessmentIds?: string[];
  /** Injectable clock for deterministic tests. */
  nowSeconds?: number;
}

export interface VerificationReport {
  verdict: VerificationVerdict;
  reasons: string[];
  manifestDigest?: string;
  assessmentId?: string;
  repository?: string;
  commitSha?: string;
  checkedAt: string;
}

function normHex(v: string): string {
  return v.toLowerCase().replace(/^0x/, "");
}

export function verifyAssessment(input: {
  manifest: unknown;
  chain: ChainAttestationView | null;
  policy: VerificationPolicy;
}): VerificationReport {
  const reasons: string[] = [];
  const checkedAt = new Date().toISOString();
  const now = input.policy.nowSeconds ?? Math.floor(Date.now() / 1000);

  // 1. Manifest structure (schema version, SHA binding, id integrity).
  const structural = validateManifest(input.manifest);
  if (!structural.valid) {
    const unsupported = structural.errors.some((e) => e.includes("unsupported schema_version"));
    return {
      verdict: unsupported ? "UNSUPPORTED" : "INCOMPLETE",
      reasons: structural.errors,
      checkedAt,
    };
  }
  const manifest = input.manifest as AssessmentManifest;
  const digest = manifestDigest(manifest);
  const base = {
    manifestDigest: `0x${digest}`,
    assessmentId: manifest.assessment_id,
    repository: manifest.repository,
    commitSha: manifest.commit_sha,
    checkedAt,
  };

  // 2. Chain view must exist (infrastructure failure != valid).
  if (!input.chain) {
    return {
      verdict: "UNVERIFIABLE",
      reasons: ["on-chain attestation unavailable (RPC/explorer failure) — cannot confirm validity"],
      ...base,
    };
  }

  // 3. Network identity.
  if (input.policy.actualChainId !== input.policy.expectedChainId) {
    return {
      verdict: "INVALID",
      reasons: [
        `wrong network: attestation on chain ${input.policy.actualChainId}, expected ${input.policy.expectedChainId}`,
      ],
      ...base,
    };
  }

  // 4. Schema identity.
  if (normHex(input.chain.schemaUid) !== normHex(input.policy.expectedSchemaUid)) {
    return {
      verdict: "INVALID",
      reasons: ["schema UID mismatch: attestation was not issued under the expected bound-assessment schema"],
      ...base,
    };
  }

  // 5. Issuer trust. Mission 4.1 hardening: an EMPTY trust list is a policy
  // error, not a pass-with-warning — an unpinned issuer must never reach
  // VALID, because anyone could attest anything. Verdict INCOMPLETE (the
  // verifier was not configured to decide), never VALID.
  const trusted = input.policy.trustedIssuers.map((a) => a.toLowerCase());
  if (trusted.length === 0) {
    return {
      verdict: "INCOMPLETE",
      reasons: [
        "no trusted issuers configured — refusing to validate issuer (pin at least one trusted attester address)",
      ],
      ...base,
    };
  } else if (!trusted.includes(input.chain.attester.toLowerCase())) {
    return {
      verdict: "INVALID",
      reasons: [`untrusted issuer: ${input.chain.attester} is not in the configured trust policy`],
      ...base,
    };
  }

  // 6. Decode + match every bound field.
  let decoded: ReturnType<typeof decodeBoundAssessmentData>;
  try {
    decoded = decodeBoundAssessmentData(input.chain.data);
  } catch {
    return { verdict: "INCOMPLETE", reasons: ["attestation data payload does not decode"], ...base };
  }
  const mismatches: string[] = [];
  if (decoded.repository !== manifest.repository) mismatches.push("repository");
  if (decoded.commitSha !== manifest.commit_sha) mismatches.push("commitSha");
  if (decoded.engineId !== manifest.scanner.engine_id) mismatches.push("engineId");
  if (decoded.engineVersion !== manifest.scanner.engine_version) mismatches.push("engineVersion");
  if (normHex(decoded.manifestDigest) !== digest) mismatches.push("manifestDigest");
  if (normHex(decoded.evidenceDigest) !== manifest.evidence_digest) mismatches.push("evidenceDigest");
  if (normHex(decoded.assessmentId) !== manifest.assessment_id) mismatches.push("assessmentId");
  const expectedSupersedes = manifest.supersedes ? normHex(manifest.supersedes) : "0".repeat(64);
  if (normHex(decoded.supersedes) !== expectedSupersedes) mismatches.push("supersedes");
  if (mismatches.length > 0) {
    return {
      verdict: "INVALID",
      reasons: [`attestation does not match manifest fields: ${mismatches.join(", ")}`],
      ...base,
    };
  }

  // 7. Future-dated attestation (Mission 4.1): chain time beyond a
  // 5-minute skew allowance in the future cannot be trusted yet.
  // Mission 4.2: a MISSING attestation time must not skip this guard —
  // the CLI path previously dropped the field, making the check
  // unreachable. Refuse a VALID path without a chain timestamp.
  if (input.chain.attestationTime === undefined || input.chain.attestationTime === BigInt(0)) {
    return {
      verdict: "INCOMPLETE",
      reasons: [
        "attestation time unavailable — refusing to confirm freshness (supply the chain attestationTime)",
      ],
      ...base,
    };
  }
  {
    const attestedAt = Number(input.chain.attestationTime);
    if (Number.isFinite(attestedAt) && attestedAt > now + 300) {
      return {
        verdict: "INVALID",
        reasons: [
          `attestation time ${new Date(attestedAt * 1000).toISOString()} is in the future (now ${new Date(now * 1000).toISOString()})`,
        ],
        ...base,
      };
    }
  }

  // 8. Revocation (chain truth beats manifest optimism).
  if (input.chain.revoked) {
    return { verdict: "REVOKED", reasons: ["attestation has been revoked on-chain"], ...base };
  }

  // 8. Expiration (schema expirationTime wins; manifest field cross-checked).
  const expiresAt = input.chain.expirationTime > BigInt(0) ? Number(input.chain.expirationTime) : Number(decoded.validUntil);
  if (Number.isFinite(expiresAt) && expiresAt > 0 && now > expiresAt) {
    return {
      verdict: "EXPIRED",
      reasons: [`attestation expired at ${new Date(expiresAt * 1000).toISOString()}`],
      ...base,
    };
  }

  // 9. Supersession (a newer bound assessment exists for this lineage).
  if ((input.policy.supersededAssessmentIds ?? []).includes(manifest.assessment_id)) {
    return {
      verdict: "SUPERSEDED",
      reasons: ["a newer bound assessment supersedes this assessment"],
      ...base,
    };
  }

  reasons.push("manifest digest, fields, issuer, network, schema, revocation and freshness all verified");
  return { verdict: "VALID", reasons, ...base };
}
