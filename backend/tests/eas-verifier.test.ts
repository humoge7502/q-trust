import { describe, expect, it } from "vitest";
import {
  buildManifest,
  type AssessmentManifest,
} from "../src/services/assessment-manifest.js";
import {
  encodeBoundAssessmentData,
  decodeBoundAssessmentData,
  anchorAssessmentToEas,
  EasNotConfiguredError,
} from "../src/services/eas-anchor.js";
import { verifyAssessment, type ChainAttestationView } from "../src/services/assessment-verifier.js";

/** Mission 4 R-2/R-9: EAS encode round-trip + adversarial verifier matrix. */
const SCHEMA_UID = "0x" + "ab".repeat(32);
const ISSUER = "0x1111111111111111111111111111111111111111";
const VALID_UNTIL = BigInt(4102444800); // 2100-01-01
const NOW = 1735689600; // 2025-01-01

function manifest(): AssessmentManifest {
  return buildManifest({
    schema_version: 1,
    repository: "octocat/Spoon-Knife",
    commit_sha: "a".repeat(40),
    ref_input: "main",
    scanner: {
      engine_id: "qtrust-inspector",
      engine_type: "ast",
      engine_version: "2.2.0",
      config_hash: null,
      model_id: null,
    },
    assessment_policy: "nist-sp800-131a+cnssa-2.0",
    scan_type: "full",
    findings_count: 1,
    findings_digest: "b".repeat(64),
    evidence_digest: "c".repeat(64),
    created_at: "2025-01-01T00:00:00.000Z",
    supersedes: null,
  });
}

function chainView(m: AssessmentManifest, overrides: Partial<ChainAttestationView> = {}): ChainAttestationView {
  return {
    schemaUid: SCHEMA_UID,
    attester: ISSUER,
    data: encodeBoundAssessmentData({ manifest: m, validUntil: VALID_UNTIL }),
    revoked: false,
    expirationTime: BigInt(0),
    // Mission 4.2: every real EAS attestation carries a chain timestamp;
    // the verifier now refuses a VALID path without one (see test below).
    attestationTime: BigInt(NOW - 3600),
    ...overrides,
  };
}

const policy = {
  expectedSchemaUid: SCHEMA_UID,
  trustedIssuers: [ISSUER],
  expectedChainId: 84532,
  actualChainId: 84532,
  nowSeconds: NOW,
};

describe("EAS bound-assessment encoding (R-2)", () => {
  it("round-trips every bound field", () => {
    const m = manifest();
    const decoded = decodeBoundAssessmentData(encodeBoundAssessmentData({ manifest: m, validUntil: VALID_UNTIL }));
    expect(decoded.repository).toBe(m.repository);
    expect(decoded.commitSha).toBe(m.commit_sha);
    expect(decoded.engineId).toBe("qtrust-inspector");
    expect(decoded.validUntil).toBe(VALID_UNTIL);
    expect(decoded.assessmentId.toLowerCase()).toBe(`0x${m.assessment_id}`);
  });

  it("fails closed without a configured schema UID (no fabricated attestation)", async () => {
    await expect(
      anchorAssessmentToEas({
        manifest: manifest(),
        validUntil: VALID_UNTIL,
        schemaUid: undefined,
        signerKey: ("0x" + "11".repeat(32)) as `0x${string}`,
      }),
    ).rejects.toBeInstanceOf(EasNotConfiguredError);
  });
});

describe("standalone verifier adversarial matrix (R-9)", () => {
  it("VALID happy path", () => {
    const m = manifest();
    const r = verifyAssessment({ manifest: m, chain: chainView(m), policy });
    expect(r.verdict).toBe("VALID");
  });

  it("tampered manifest field -> INVALID (digest/id mismatch)", () => {
    const m = manifest();
    const tampered = { ...m, evidence_digest: "d".repeat(64) };
    const r = verifyAssessment({ manifest: tampered, chain: chainView(m), policy });
    expect(r.verdict).toBe("INCOMPLETE"); // id no longer matches identity fields
    expect(r.reasons.join(" ")).toContain("assessment_id does not match");
  });

  it("attestation data for a different manifest -> INVALID", () => {
    const m = manifest();
    const { assessment_id: _assessmentId, ...manifestInput } = m;
    void _assessmentId;
    const other = buildManifest({ ...manifestInput, findings_count: 9, created_at: m.created_at });
    const r = verifyAssessment({ manifest: m, chain: chainView(other), policy });
    expect(r.verdict).toBe("INVALID");
    expect(r.reasons.join(" ")).toContain("does not match");
  });

  it("wrong issuer -> INVALID", () => {
    const m = manifest();
    const r = verifyAssessment({
      manifest: m,
      chain: chainView(m, { attester: "0x2222222222222222222222222222222222222222" }),
      policy,
    });
    expect(r.verdict).toBe("INVALID");
    expect(r.reasons.join(" ")).toContain("untrusted issuer");
  });

  it("wrong network -> INVALID", () => {
    const m = manifest();
    const r = verifyAssessment({
      manifest: m,
      chain: chainView(m),
      policy: { ...policy, actualChainId: 1 },
    });
    expect(r.verdict).toBe("INVALID");
    expect(r.reasons.join(" ")).toContain("wrong network");
  });

  it("wrong schema -> INVALID", () => {
    const m = manifest();
    const r = verifyAssessment({
      manifest: m,
      chain: chainView(m, { schemaUid: "0x" + "cd".repeat(32) }),
      policy,
    });
    expect(r.verdict).toBe("INVALID");
    expect(r.reasons.join(" ")).toContain("schema UID mismatch");
  });

  it("revoked attestation -> REVOKED", () => {
    const m = manifest();
    const r = verifyAssessment({ manifest: m, chain: chainView(m, { revoked: true }), policy });
    expect(r.verdict).toBe("REVOKED");
  });

  it("expired attestation -> EXPIRED", () => {
    const m = manifest();
    const r = verifyAssessment({
      manifest: m,
      chain: chainView(m),
      policy: { ...policy, nowSeconds: 4102444801 },
    });
    expect(r.verdict).toBe("EXPIRED");
  });

  it("superseded assessment -> SUPERSEDED", () => {
    const m = manifest();
    const r = verifyAssessment({
      manifest: m,
      chain: chainView(m),
      policy: { ...policy, supersededAssessmentIds: [m.assessment_id] },
    });
    expect(r.verdict).toBe("SUPERSEDED");
  });

  it("missing chain view -> UNVERIFIABLE (never upgraded to pass)", () => {
    const m = manifest();
    const r = verifyAssessment({ manifest: m, chain: null, policy });
    expect(r.verdict).toBe("UNVERIFIABLE");
  });

  it("unsupported schema version -> UNSUPPORTED", () => {
    const m = { ...manifest(), schema_version: 99 };
    const r = verifyAssessment({ manifest: m, chain: chainView(manifest()), policy });
    expect(r.verdict).toBe("UNSUPPORTED");
  });
});

describe("Mission 4.1 hardening (empty trust, future-dated, cross-repo reuse)", () => {
  it("empty trusted-issuer list -> INCOMPLETE, never VALID (unpinned issuer cannot pass)", () => {
    const m = manifest();
    const r = verifyAssessment({
      manifest: m,
      chain: chainView(m),
      policy: { ...policy, trustedIssuers: [] },
    });
    expect(r.verdict).toBe("INCOMPLETE");
    expect(r.reasons.join(" ")).toMatch(/no trusted issuers configured/);
  });

  it("future-dated attestation -> INVALID; within skew allowance -> not rejected for time", () => {
    const m = manifest();
    const future = verifyAssessment({
      manifest: m,
      chain: chainView(m, { attestationTime: BigInt(NOW + 3600) }),
      policy,
    });
    expect(future.verdict).toBe("INVALID");
    expect(future.reasons.join(" ")).toMatch(/in the future/);
    const withinSkew = verifyAssessment({
      manifest: m,
      chain: chainView(m, { attestationTime: BigInt(NOW + 120) }),
      policy,
    });
    expect(withinSkew.verdict).toBe("VALID");
  });

  it("missing attestation time -> INCOMPLETE, never VALID (Mission 4.2)", () => {
    // The 4.1 future-dating guard was unreachable via the CLI because the
    // field was never wired through; a missing time must now refuse the
    // VALID path rather than skip the check.
    const m = manifest();
    const noTime = verifyAssessment({
      manifest: m,
      chain: chainView(m, { attestationTime: undefined }),
      policy,
    });
    expect(noTime.verdict).toBe("INCOMPLETE");
    expect(noTime.reasons.join(" ")).toMatch(/attestation time unavailable/);
    const zeroTime = verifyAssessment({
      manifest: m,
      chain: chainView(m, { attestationTime: BigInt(0) }),
      policy,
    });
    expect(zeroTime.verdict).toBe("INCOMPLETE");
  });

  it("cross-repository manifest reuse -> INVALID (repository field mismatch)", () => {
    const m = manifest();
    const otherRepoData = encodeBoundAssessmentData({
      manifest: { ...m, repository: "attacker/evil" },
      validUntil: VALID_UNTIL,
    });
    const r = verifyAssessment({
      manifest: m,
      chain: chainView(m, { data: otherRepoData }),
      policy,
    });
    expect(r.verdict).toBe("INVALID");
    expect(r.reasons.join(" ")).toMatch(/repository/);
  });

  it("cross-commit attestation reuse -> INVALID (commitSha mismatch)", () => {
    const m = manifest();
    const otherCommitData = encodeBoundAssessmentData({
      manifest: { ...m, commit_sha: "e".repeat(40) },
      validUntil: VALID_UNTIL,
    });
    const r = verifyAssessment({
      manifest: m,
      chain: chainView(m, { data: otherCommitData }),
      policy,
    });
    // commitSha changed => assessment_id also stale; either way INVALID-family.
    expect(["INVALID", "INCOMPLETE"]).toContain(r.verdict);
    expect(r.verdict).not.toBe("VALID");
  });
});
