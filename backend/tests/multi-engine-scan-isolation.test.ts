import { afterEach, describe, expect, it, vi } from "vitest";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { spawnSyncMock } = vi.hoisted(() => ({ spawnSyncMock: vi.fn() }));

vi.mock("node:child_process", () => ({ spawnSync: spawnSyncMock }));

const { semgrepInput, trivyInput, runCli } = await import(
  "../src/scripts/multi-engine-scan.js"
);

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function enginesUnavailable() {
  return [
    { engine_id: "semgrep", sarif: null, unavailable_reason: "test stub" },
    { engine_id: "trivy", sarif: null, unavailable_reason: "test stub" },
  ];
}

describe("multi-engine scan analyzer outputs stay out of the target tree (QT-95)", () => {
  afterEach(() => {
    spawnSyncMock.mockReset();
  });

  it("writes the semgrep JSON into the private work dir, never the target", () => {
    const target = tempDir("qt-target-");
    const workDir = tempDir("qt-work-");

    spawnSyncMock.mockImplementation((_cmd: string, args: string[]) => {
      const i = args.indexOf("--output");
      if (i >= 0) writeFileSync(args[i + 1]!, JSON.stringify({ results: [] }));
      return { status: 0, stdout: "", stderr: "" };
    });

    const input = semgrepInput(target, workDir);
    expect(input.engine_id).toBe("semgrep");
    expect(existsSync(join(target, ".qt-semgrep.json"))).toBe(false);

    const args = spawnSyncMock.mock.calls[0]![1] as string[];
    expect(args).toContain(join(workDir, "semgrep.json"));
  });

  it("writes the trivy SARIF into the private work dir, never the target", () => {
    const target = tempDir("qt-target-");
    const workDir = tempDir("qt-work-");

    spawnSyncMock.mockImplementation((_cmd: string, args: string[]) => {
      const i = args.indexOf("--output");
      if (i >= 0) {
        writeFileSync(args[i + 1]!, JSON.stringify({ version: "2.1.0", runs: [] }));
      }
      return { status: 0, stdout: "", stderr: "" };
    });

    const input = trivyInput(target, workDir);
    expect(input.engine_id).toBe("trivy");
    expect(existsSync(join(target, ".qt-trivy.sarif.json"))).toBe(false);
  });

  it("refuses the default output when the scanned target is the current directory", () => {
    const cwd = tempDir("qt-cwd-");
    const stderr: string[] = [];

    const code = runCli([], {
      cwd,
      runEngines: enginesUnavailable,
      stdout: () => {},
      stderr: (line) => stderr.push(line),
    });

    expect(code).toBe(1);
    expect(stderr.join("\n")).toMatch(/outside the target/i);
    expect(existsSync(join(cwd, "multi-engine-evidence.json"))).toBe(false);
  });

  it("rejects an explicit output path inside the scanned tree", () => {
    const target = tempDir("qt-target-");
    const output = join(target, "evidence.json");
    const stderr: string[] = [];

    const code = runCli([target, output], {
      cwd: target,
      runEngines: enginesUnavailable,
      stdout: () => {},
      stderr: (line) => stderr.push(line),
    });

    expect(code).toBe(1);
    expect(stderr.join("\n")).toMatch(/outside the target/i);
    expect(existsSync(output)).toBe(false);
  });

  it("writes evidence when scanning the current directory to an external output", () => {
    const target = tempDir("qt-target-");
    const outputDir = tempDir("qt-output-");
    const output = join(outputDir, "evidence.json");
    const stdout: string[] = [];

    const code = runCli([".", output], {
      cwd: target,
      runEngines: enginesUnavailable,
      stdout: (line) => stdout.push(line),
      stderr: () => {},
    });

    expect(code).toBe(0);
    const merged = JSON.parse(readFileSync(output, "utf8")) as {
      schema_version: string;
      multi_engine: boolean;
      engines_unavailable: unknown[];
    };
    expect(merged.schema_version).toBe("merged-1");
    expect(merged.multi_engine).toBe(false);
    expect(merged.engines_unavailable).toHaveLength(2);
    expect(stdout.join("\n")).toContain("multi_engine=false");
    expect(existsSync(join(target, "multi-engine-evidence.json"))).toBe(false);
  });

  it("rejects an output path that reaches the target through a symlink", () => {
    const target = tempDir("qt-target-");
    const linkRoot = tempDir("qt-link-");
    const link = join(linkRoot, "target-link");
    symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
    const stderr: string[] = [];

    const code = runCli([target, join(link, "evidence.json")], {
      cwd: linkRoot,
      runEngines: enginesUnavailable,
      stdout: () => {},
      stderr: (line) => stderr.push(line),
    });

    expect(code).toBe(1);
    expect(stderr.join("\n")).toMatch(/outside the target/i);
    expect(existsSync(join(target, "evidence.json"))).toBe(false);
  });
});
