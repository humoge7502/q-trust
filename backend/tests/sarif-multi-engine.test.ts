import { describe, it, expect } from "vitest";
import {
  mergeEngineEvidence,
  normalizeSarifRun,
} from "../src/services/sarif-multi-engine.js";

/**
 * Mission 4 Phase 7: multi-engine identity honesty.
 * The merger must never relabel engines, never call single-engine
 * multi-engine, and never hide an unavailable engine.
 */

function sarifDoc(driverName: string, driverVersion: string, results: unknown[], rules: unknown[] = []) {
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: { driver: { name: driverName, version: driverVersion, rules } },
        results,
      },
    ],
  };
}

function result(ruleId: string, uri: string, line: number, level?: string, message = "msg") {
  return {
    ruleId,
    level,
    message: { text: message },
    locations: [
      {
        physicalLocation: {
          artifactLocation: { uri },
          region: { startLine: line },
        },
      },
    ],
  };
}

describe("normalizeSarifRun", () => {
  it("preserves driver identity and prefixes rule ids with the engine name", () => {
    const out = normalizeSarifRun(
      sarifDoc("semgrep", "1.187.0", [result("qtrust-weak-hash-md5", "src/a.py", 2, "warning")]),
      { expectedEngineId: "semgrep" },
    );
    expect(out.engine_id).toBe("semgrep");
    expect(out.engine_version).toBe("1.187.0");
    expect(out.identity_mismatch).toBe(false);
    expect(out.findings).toHaveLength(1);
    expect(out.findings[0].rule_id).toBe("semgrep:qtrust-weak-hash-md5");
    expect(out.findings[0].raw_rule_id).toBe("qtrust-weak-hash-md5");
    expect(out.findings[0].severity).toBe("medium");
    expect(out.findings[0].file).toBe("src/a.py");
    expect(out.findings[0].line).toBe(2);
  });

  it("maps SARIF levels to severities and falls back to rule defaultConfiguration", () => {
    const out = normalizeSarifRun(
      sarifDoc(
        "trivy",
        "0.76.2",
        [
          result("CVE-1", "requirements.txt", 1, "error"),
          result("CVE-2", "requirements.txt", 2),
          result("CVE-3", "requirements.txt", 3, "note"),
        ],
        [{ id: "CVE-2", defaultConfiguration: { level: "warning" } }],
      ),
      { expectedEngineId: "trivy" },
    );
    expect(out.findings.map((f) => f.severity)).toEqual(["high", "medium", "low"]);
    expect(out.findings.map((f) => f.rule_id)).toEqual(["trivy:CVE-1", "trivy:CVE-2", "trivy:CVE-3"]);
  });

  it("surfaces identity mismatch but keeps document identity (never rewrites)", () => {
    const out = normalizeSarifRun(
      sarifDoc("trivy", "0.76.2", [result("CVE-9", "x.lock", 1)]),
      { expectedEngineId: "semgrep" },
    );
    expect(out.identity_mismatch).toBe(true);
    expect(out.engine_id).toBe("trivy");
    expect(out.findings[0].engine_id).toBe("trivy");
  });

  it("rejects non-SARIF input", () => {
    expect(() => normalizeSarifRun({ hello: "world" })).toThrow(/not a SARIF/);
    expect(() => normalizeSarifRun(null)).toThrow(/not a SARIF/);
  });
});

describe("mergeEngineEvidence honesty", () => {
  const semgrepDoc = sarifDoc("semgrep", "1.187.0", [result("qtrust-weak-hash-md5", "src/a.py", 2, "warning")]);
  const trivyDoc = sarifDoc("trivy", "0.76.2", [result("CVE-2024-1234", "requirements.txt", 1, "error")]);

  it("labels single-engine results as NOT multi-engine", () => {
    const merged = mergeEngineEvidence([{ engine_id: "semgrep", sarif: semgrepDoc }]);
    expect(merged.multi_engine).toBe(false);
    expect(merged.engines_run).toEqual([
      { engine_id: "semgrep", engine_version: "1.187.0", finding_count: 1, identity_mismatch: false },
    ]);
    expect(merged.identity_mismatches).toBe(0);
    expect(merged.total_findings).toBe(1);
  });

  it("labels two real engines as multi-engine and keeps identities distinct", () => {
    const merged = mergeEngineEvidence([
      { engine_id: "semgrep", sarif: semgrepDoc },
      { engine_id: "trivy", sarif: trivyDoc },
    ]);
    expect(merged.multi_engine).toBe(true);
    expect(merged.engines_run.map((e) => e.engine_id)).toEqual(["semgrep", "trivy"]);
    expect(merged.findings.map((f) => f.engine_id)).toEqual(["semgrep", "trivy"]);
    expect(merged.findings_digest).toMatch(/^[0-9a-f]{64}$/);
  });

  it("records unavailable engines explicitly instead of omitting them", () => {
    const merged = mergeEngineEvidence([
      { engine_id: "semgrep", sarif: semgrepDoc },
      { engine_id: "trivy", sarif: null, unavailable_reason: "trivy binary not found" },
    ]);
    expect(merged.multi_engine).toBe(false);
    expect(merged.engines_unavailable).toEqual([
      { engine_id: "trivy", reason: "trivy binary not found" },
    ]);
  });

  it("treats invalid SARIF as unavailable, not as a clean zero-finding run", () => {
    const merged = mergeEngineEvidence([{ engine_id: "semgrep", sarif: { nope: true } }]);
    expect(merged.multi_engine).toBe(false);
    expect(merged.engines_run).toEqual([]);
    expect(merged.engines_unavailable[0].reason).toMatch(/invalid SARIF/);
    expect(merged.total_findings).toBe(0);
  });

  it("is deterministic: input order does not change the digest", () => {
    const a = mergeEngineEvidence([
      { engine_id: "semgrep", sarif: semgrepDoc },
      { engine_id: "trivy", sarif: trivyDoc },
    ]);
    const b = mergeEngineEvidence([
      { engine_id: "trivy", sarif: trivyDoc },
      { engine_id: "semgrep", sarif: semgrepDoc },
    ]);
    expect(a.findings_digest).toBe(b.findings_digest);
    expect(a.findings).toEqual(b.findings);
  });
});
