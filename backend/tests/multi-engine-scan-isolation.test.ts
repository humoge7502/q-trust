import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { spawnSyncMock } = vi.hoisted(() => ({ spawnSyncMock: vi.fn() }));

vi.mock("node:child_process", () => ({ spawnSync: spawnSyncMock }));

const { semgrepInput, trivyInput } = await import(
  "../src/scripts/multi-engine-scan.js"
);

function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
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
});
