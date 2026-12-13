import { describe, expect, it } from "vitest";
import {
  buildManifest,
  computeAssessmentId,
  computeFindingsDigest,
  manifestDigest,
  validateManifest,
  type AssessmentManifest,
} from "../src/services/assessment-manifest.js";

/** Mission 4 R-1: bound-manifest determinism, tamper evidence, strictness. */
const BASE: Omit<AssessmentManifest, "assessment_id"> = {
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
  findings_count: 2,
  findings_digest: "b".repeat(64),
  evidence_digest: "c".repeat(64),
  created_at: "2026-12-12T00:00:00.000Z",
  supersedes: null,
};

describe("assessment manifest (R-1)", () => {
  it("is deterministic: same identity inputs -> same id and digest", () => {
    const a = buildManifest(BASE);
    const b = buildManifest({ ...BASE });
    expect(a.assessment_id).toBe(b.assessment_id);
    expect(manifestDigest(a)).toBe(manifestDigest(b));
    expect(validateManifest(a)).toEqual({ valid: true, errors: [] });
  });

  it("changing the commit changes the binding", () => {
    const a = buildManifest(BASE);
    const b = buildManifest({ ...BASE, commit_sha: "d".repeat(40) });
    expect(b.assessment_id).not.toBe(a.assessment_id);
    expect(manifestDigest(b)).not.toBe(manifestDigest(a));
  });

  it("changing evidence changes the digest + id", () => {
    const a = buildManifest(BASE);
    const b = buildManifest({ ...BASE, evidence_digest: "e".repeat(64) });
    expect(b.assessment_id).not.toBe(a.assessment_id);
    expect(manifestDigest(b)).not.toBe(manifestDigest(a));
  });

  it("tampering with any bound field breaks id validation", () => {
    const m = buildManifest(BASE);
    const tampered = { ...m, findings_count: 99 };
    const v = validateManifest(tampered);
    expect(v.valid).toBe(false);
    expect(v.errors.join(" ")).toContain("assessment_id does not match");
  });

  it("rejects mutable refs as commit identity", () => {
    const m = buildManifest(BASE);
    const v = validateManifest({ ...m, commit_sha: "main" });
    expect(v.valid).toBe(false);
    expect(v.errors.join(" ")).toContain("40-hex");
  });

  it("rejects model_id on deterministic engines", () => {
    const m = buildManifest({
      ...BASE,
      scanner: { ...BASE.scanner, model_id: "KRISHNAPURI/q-trust-crypto-detector" },
    });
    const v = validateManifest(m);
    expect(v.valid).toBe(false);
    expect(v.errors.join(" ")).toContain("only when engine_type is ml");
  });

  it("rejects unsupported schema versions clearly", () => {
    const m = buildManifest(BASE);
    const v = validateManifest({ ...m, schema_version: 99 });
    expect(v.valid).toBe(false);
    expect(v.errors.join(" ")).toContain("unsupported schema_version");
  });

  it("supersession links to a prior assessment id", () => {
    const prior = buildManifest(BASE);
    const next = buildManifest({
      ...BASE,
      commit_sha: "f".repeat(40),
      findings_count: 3,
      supersedes: prior.assessment_id,
    });
    expect(next.supersedes).toBe(prior.assessment_id);
    expect(validateManifest(next).valid).toBe(true);
    expect(next.assessment_id).not.toBe(prior.assessment_id);
  });

  it("findings digest is order-insensitive to object key order, sensitive to content", () => {
    const d1 = computeFindingsDigest([{ algorithm: "RSA-2048", severity: "high", file: "a.py", line: 3 }]);
    const d2 = computeFindingsDigest([{ line: 3, file: "a.py", severity: "high", algorithm: "RSA-2048" }]);
    const d3 = computeFindingsDigest([{ algorithm: "RSA-2048", severity: "critical", file: "a.py", line: 3 }]);
    expect(d1).toBe(d2);
    expect(d1).not.toBe(d3);
  });

  it("computeAssessmentId excludes created_at (re-assessment reproduces id)", () => {
    const id1 = computeAssessmentId({ ...BASE, created_at: "2026-01-01T00:00:00.000Z" } as never);
    const withId = buildManifest(BASE);
    expect(withId.assessment_id).toBe(id1);
  });
});
