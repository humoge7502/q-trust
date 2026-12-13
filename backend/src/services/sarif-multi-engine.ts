/**
 * Multi-engine SARIF evidence normalization (Mission 4, Phase 7; R-10).
 *
 * Merges SARIF 2.1.0 runs from independent engines (semgrep, trivy, the
 * built-in qtrust-inspector) into one evidence document while PRESERVING
 * engine identity: every finding keeps its originating tool's `engine_id`,
 * driver version, and rule id (prefixed with the tool name in the merged
 * rule index so ids from different tools can never collide or be confused).
 *
 * Honesty invariants (Mission 4):
 *   - A single-engine result is NEVER labeled multi-engine. The merged
 *     document records exactly which engines ran (`engines_run`) and which
 *     were requested but unavailable (`engines_unavailable`).
 *   - An engine that failed to run contributes zero findings and an explicit
 *     unavailable entry — never a silent omission.
 *   - `multi_engine` is true only when >= 2 engines actually produced runs.
 *
 * This module is pure (no I/O, no process execution): callers run the tools
 * and pass their SARIF documents in. The runner helpers live in
 * `scripts/multi-engine-scan.ts` so tests stay hermetic.
 */

import { createHash } from "node:crypto";

export interface NormalizedFinding {
  /** Originating tool name, verbatim from the SARIF driver (e.g. "semgrep"). */
  engine_id: string;
  /** Tool version verbatim from the driver, or "unknown" when absent. */
  engine_version: string;
  /** Rule id prefixed with the engine name (e.g. "semgrep:qtrust-weak-hash-md5"). */
  rule_id: string;
  /** Raw rule id as reported by the engine. */
  raw_rule_id: string;
  /** SARIF level mapped to a severity word: error | warning | note | none. */
  severity: "critical" | "high" | "medium" | "low" | "info";
  file: string;
  line: number;
  message: string;
}

export interface EngineRunSummary {
  engine_id: string;
  engine_version: string;
  finding_count: number;
  /** True when the document's driver name differed from the expected engine
   *  (identity preserved verbatim; mismatch also listed in
   *  engines_unavailable). Callers must check this, not only multi_engine. */
  identity_mismatch?: boolean;
}

export interface MergedSarifEvidence {
  schema_version: "merged-1";
  /** True ONLY when at least two engines produced runs. */
  multi_engine: boolean;
  engines_run: EngineRunSummary[];
  /** Engines requested but unavailable/failed, with the reason. */
  engines_unavailable: Array<{ engine_id: string; reason: string }>;
  findings: NormalizedFinding[];
  total_findings: number;
  /** sha256 (hex) over the canonical findings projection — binds evidence. */
  findings_digest: string;
  /** Count of engines whose SARIF driver identity mismatched the expected
   *  engine (Mission 4.2: surfaced here so a `multi_engine: true` result
   *  with a mismatch cannot be mistaken for fully verified identity). */
  identity_mismatches: number;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function toSeverity(level: unknown, ruleMeta: Record<string, unknown> | undefined): NormalizedFinding["severity"] {
  // SARIF level on the result wins; fall back to the rule's defaultConfiguration.
  let lvl = typeof level === "string" ? level : undefined;
  if (!lvl && isRecord(ruleMeta?.defaultConfiguration)) {
    const dc = ruleMeta.defaultConfiguration as Record<string, unknown>;
    if (typeof dc.level === "string") lvl = dc.level;
  }
  switch (lvl) {
    case "error":
      return "high";
    case "warning":
      return "medium";
    case "note":
      return "low";
    default:
      return "info";
  }
}

/**
 * Normalize ONE parsed SARIF document (one or more runs) from a single
 * engine. Engine identity comes from the run's tool driver verbatim — the
 * caller-supplied `expectedEngineId` is only a cross-check: if the document
 * says a different tool, the DOCUMENT wins and the mismatch is surfaced by
 * the caller (identity is never rewritten to match expectation).
 */
export function normalizeSarifRun(
  sarif: unknown,
  options: { expectedEngineId?: string } = {},
): { engine_id: string; engine_version: string; findings: NormalizedFinding[]; identity_mismatch: boolean } {
  if (!isRecord(sarif) || !Array.isArray(sarif.runs)) {
    throw new Error("not a SARIF document (missing runs array)");
  }
  const findings: NormalizedFinding[] = [];
  let engineId = options.expectedEngineId ?? "unknown";
  let engineVersion = "unknown";
  let identityMismatch = false;

  for (const rawRun of sarif.runs as unknown[]) {
    if (!isRecord(rawRun)) continue;
    const tool = isRecord(rawRun.tool) ? rawRun.tool : {};
    const driver = isRecord(tool.driver) ? tool.driver : {};
    const name = typeof driver.name === "string" && driver.name ? driver.name : engineId;
    const version = typeof driver.version === "string" && driver.version ? driver.version : "unknown";
    if (options.expectedEngineId && name.toLowerCase() !== options.expectedEngineId.toLowerCase()) {
      identityMismatch = true;
    }
    engineId = name;
    engineVersion = version;

    const rulesById = new Map<string, Record<string, unknown>>();
    if (Array.isArray(driver.rules)) {
      for (const r of driver.rules as unknown[]) {
        if (isRecord(r) && typeof r.id === "string") rulesById.set(r.id, r);
      }
    }

    const results = Array.isArray(rawRun.results) ? (rawRun.results as unknown[]) : [];
    for (const rawResult of results) {
      if (!isRecord(rawResult)) continue;
      const rawRuleId = typeof rawResult.ruleId === "string" ? rawResult.ruleId : "unknown-rule";
      const locations = Array.isArray(rawResult.locations) ? rawResult.locations : [];
      const loc0 = locations.length > 0 && isRecord(locations[0]) ? (locations[0] as Record<string, unknown>) : {};
      const phys = isRecord(loc0.physicalLocation) ? (loc0.physicalLocation as Record<string, unknown>) : {};
      const artifact = isRecord(phys.artifactLocation) ? (phys.artifactLocation as Record<string, unknown>) : {};
      const region = isRecord(phys.region) ? (phys.region as Record<string, unknown>) : {};
      const file = typeof artifact.uri === "string" ? artifact.uri : "";
      const line = typeof region.startLine === "number" ? region.startLine : 0;
      let message = "";
      if (isRecord(rawResult.message) && typeof rawResult.message.text === "string") {
        message = rawResult.message.text;
      }
      findings.push({
        engine_id: name,
        engine_version: version,
        rule_id: `${name}:${rawRuleId}`,
        raw_rule_id: rawRuleId,
        severity: toSeverity(rawResult.level, rulesById.get(rawRuleId)),
        file,
        line,
        message,
      });
    }
  }
  return { engine_id: engineId, engine_version: engineVersion, findings, identity_mismatch: identityMismatch };
}

export interface EngineInput {
  /** Expected tool name (cross-check only; document identity wins). */
  engine_id: string;
  /** Parsed SARIF document, or null when the engine was unavailable. */
  sarif: unknown | null;
  /** Why unavailable (required when sarif is null). */
  unavailable_reason?: string;
}

/**
 * Merge per-engine SARIF inputs into one evidence document with honest
 * multi/single-engine labeling. Invalid documents count as unavailable
 * (with the parse error), never as zero-finding clean runs.
 */
export function mergeEngineEvidence(inputs: EngineInput[]): MergedSarifEvidence {
  const engines_run: EngineRunSummary[] = [];
  const engines_unavailable: MergedSarifEvidence["engines_unavailable"] = [];
  const findings: NormalizedFinding[] = [];

  for (const input of inputs) {
    if (input.sarif === null || input.sarif === undefined) {
      engines_unavailable.push({
        engine_id: input.engine_id,
        reason: input.unavailable_reason ?? "engine unavailable",
      });
      continue;
    }
    try {
      const normalized = normalizeSarifRun(input.sarif, { expectedEngineId: input.engine_id });
      engines_run.push({
        engine_id: normalized.engine_id,
        engine_version: normalized.engine_version,
        finding_count: normalized.findings.length,
        identity_mismatch: normalized.identity_mismatch,
      });
      if (normalized.identity_mismatch) {
        engines_unavailable.push({
          engine_id: input.engine_id,
          reason: `identity mismatch: document reports '${normalized.engine_id}', expected '${input.engine_id}' (document identity preserved)`,
        });
      }
      findings.push(...normalized.findings);
    } catch (err) {
      engines_unavailable.push({
        engine_id: input.engine_id,
        reason: `invalid SARIF: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  }

  // Deterministic order: engine, rule, file, line. Code-unit comparison
  // (< >), NOT localeCompare — locale-sensitive ordering can differ across
  // environments and change findings_digest for identical findings.
  const byCodeUnit = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  findings.sort(
    (a, b) =>
      byCodeUnit(a.engine_id, b.engine_id) ||
      byCodeUnit(a.rule_id, b.rule_id) ||
      byCodeUnit(a.file, b.file) ||
      a.line - b.line,
  );

  return {
    schema_version: "merged-1",
    multi_engine: engines_run.length >= 2,
    engines_run,
    engines_unavailable,
    findings,
    total_findings: findings.length,
    findings_digest: computeMergedFindingsDigest(findings),
    identity_mismatches: engines_run.filter((e) => e.identity_mismatch).length,
  };
}

/** Digest over the normalized projection (engine+rule+severity+file+line). */
export function computeMergedFindingsDigest(findings: NormalizedFinding[]): string {
  const projection = findings.map((f) => ({
    engine_id: f.engine_id,
    rule_id: f.rule_id,
    severity: f.severity,
    file: f.file,
    line: f.line,
  }));
  return sha256Hex(stableStringify(projection));
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>).sort();
    const parts: string[] = [];
    for (const k of keys) {
      const v = (value as Record<string, unknown>)[k];
      if (v !== undefined) parts.push(`${JSON.stringify(k)}:${stableStringify(v)}`);
    }
    return `{${parts.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}
