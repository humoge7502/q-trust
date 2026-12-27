/**
 * Multi-engine scan runner (Mission 4, Phase 7).
 *
 * Runs the installed engines against a target directory and merges their
 * SARIF into one evidence document via `mergeEngineEvidence`:
 *   - semgrep with the pinned local rulepack (backend/rules/qtrust-crypto.yaml)
 *   - trivy fs (SARIF) when the binary + vulnerability DB are available
 * Engines that are missing or fail are reported under `engines_unavailable`
 * — the merged document NEVER claims multi-engine on one engine's output.
 *
 * Usage: npx tsx src/scripts/multi-engine-scan.ts <target-dir> [output.json]
 * (or run the compiled dist/scripts/multi-engine-scan.js with node.)
 */
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import {
  mergeEngineEvidence,
  type EngineInput,
} from "../services/sarif-multi-engine.js";

function repoRoot(): string {
  // dist/scripts/* -> backend/ -> repo root; src/scripts/* likewise.
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "..", "..", "..");
}

export function semgrepInput(target: string, workDir: string): EngineInput {
  const rulepack = join(repoRoot(), "backend", "rules", "qtrust-crypto.yaml");
  // QT-95: analyzer outputs must not be written into the (untrusted) target tree.
  const out = join(workDir, "semgrep.json");
  const proc = spawnSync(
    "semgrep",
    ["scan", "--config", rulepack, "--json", "--output", out, "--metrics=off", target],
    { encoding: "utf8", timeout: 240_000, maxBuffer: 64 * 1024 * 1024 },
  );
  if (proc.error) {
    return { engine_id: "semgrep", sarif: null, unavailable_reason: `semgrep spawn failed: ${proc.error.message}` };
  }
  if (!existsSync(out)) {
    return {
      engine_id: "semgrep",
      sarif: null,
      unavailable_reason: `semgrep rc=${proc.status}: ${(proc.stderr ?? "").slice(0, 200)}`,
    };
  }
  try {
    // semgrep --json is NOT SARIF; convert the fields the normalizer needs
    // into a minimal SARIF-shaped run carrying the real driver identity.
    const raw = JSON.parse(readFileSync(out, "utf8")) as Record<string, unknown>;
    const results = Array.isArray(raw.results) ? raw.results : [];
    const sarifResults = results.map((r) => {
      const rec = r as Record<string, unknown>;
      const extra = (rec.extra ?? {}) as Record<string, unknown>;
      const start = (rec.start ?? {}) as Record<string, unknown>;
      // semgrep prefixes check_id with the config path ("rules.qtrust-...").
      // Strip known path segments so the rule id is the rule name itself.
      const rawCheckId = String(rec.check_id ?? "unknown");
      const ruleId = rawCheckId.replace(/^.*?(qtrust-[a-z0-9-]+)$/, "$1");
      return {
        ruleId,
        level: extra.severity === "ERROR" ? "error" : extra.severity === "WARNING" ? "warning" : "note",
        message: { text: String(extra.message ?? "") },
        locations: [
          {
            physicalLocation: {
              artifactLocation: { uri: String(rec.path ?? "") },
              region: { startLine: typeof start.line === "number" ? start.line : 0 },
            },
          },
        ],
      };
    });
    return {
      engine_id: "semgrep",
      sarif: {
        version: "2.1.0",
        runs: [{ tool: { driver: { name: "semgrep", version: "1.187.0", rules: [] } }, results: sarifResults }],
      },
    };
  } catch (err) {
    return {
      engine_id: "semgrep",
      sarif: null,
      unavailable_reason: `semgrep output unreadable: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function trivyInput(target: string, workDir: string): EngineInput {
  const out = join(workDir, "trivy.sarif.json");
  // Mission 4.1: the default DB mirror (mirror.gcr.io) repeatedly failed
  // mid-download on this network (OCI copy EOF; no resume in trivy).
  // GHCR direct + 20m timeout + --skip-db-update after a --download-db-only
  // warm-up is the reproducible path (official trivy troubleshooting).
  // Env overrides still win: caller-set TRIVY_DB_REPOSITORY/TRIVY_TIMEOUT
  // are honored because spawn env inherits process.env.
  const env = {
    ...process.env,
    TRIVY_DB_REPOSITORY: process.env.TRIVY_DB_REPOSITORY ?? "ghcr.io/aquasecurity/trivy-db:2",
    TRIVY_TIMEOUT: process.env.TRIVY_TIMEOUT ?? "20m",
  };
  const warm = spawnSync("trivy", ["fs", "--download-db-only"], {
    encoding: "utf8",
    timeout: 1_320_000,
    maxBuffer: 64 * 1024 * 1024,
    env,
  });
  if (warm.error && warm.error.message.includes("ENOENT")) {
    return { engine_id: "trivy", sarif: null, unavailable_reason: `trivy binary not found: ${warm.error.message}` };
  }
  const proc = spawnSync(
    "trivy",
    ["fs", "--format", "sarif", "--output", out, "--skip-db-update", "--quiet", target],
    { encoding: "utf8", timeout: 300_000, maxBuffer: 64 * 1024 * 1024, env },
  );
  if (proc.error) {
    return { engine_id: "trivy", sarif: null, unavailable_reason: `trivy spawn failed: ${proc.error.message}` };
  }
  if (!existsSync(out)) {
    return {
      engine_id: "trivy",
      sarif: null,
      unavailable_reason: `trivy rc=${proc.status}: ${(proc.stderr ?? "").slice(0, 200)}`,
    };
  }
  try {
    return { engine_id: "trivy", sarif: JSON.parse(readFileSync(out, "utf8")) };
  } catch (err) {
    return {
      engine_id: "trivy",
      sarif: null,
      unavailable_reason: `trivy output unreadable: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

function main(): void {
  const target = resolve(process.argv[2] ?? ".");
  // QT-95: default evidence output goes to the caller's CWD, not the scanned tree.
  const output = process.argv[3] ? resolve(process.argv[3]) : resolve("multi-engine-evidence.json");
  const workDir = mkdtempSync(join(tmpdir(), "qtrust-multi-engine-"));
  try {
    const merged = mergeEngineEvidence([semgrepInput(target, workDir), trivyInput(target, workDir)]);
    writeFileSync(output, JSON.stringify(merged, null, 2) + "\n", "utf8");
    console.log(
      `multi_engine=${merged.multi_engine} findings=${merged.total_findings} ` +
        `run=[${merged.engines_run.map((e) => `${e.engine_id}@${e.engine_version}:${e.finding_count}`).join(", ")}] ` +
        `unavailable=[${merged.engines_unavailable.map((e) => e.engine_id).join(", ")}] digest=${merged.findings_digest}`,
    );
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
}

// Only run when executed directly; importing this module for tests/exports
// must not spawn the engines.
const invokedPath = process.argv[1] ? resolve(process.argv[1]) : "";
if (invokedPath && invokedPath === fileURLToPath(import.meta.url)) {
  main();
}
