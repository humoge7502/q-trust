import { existsSync } from "node:fs";
import { describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";
import { allocateEvidenceChainFixture } from "./evidence-test-env.js";

describe("QT-317 backend test harness", () => {
  it("pins standalone mode off so no test binds port 3001", () => {
    expect(process.env.QTRUST_STANDALONE).toBe("0");
  });

  it("isolates the JSONL evidence chain from host state", () => {
    const evidencePath = process.env.QTRUST_EVIDENCE_DB_PATH;
    expect(evidencePath).toBeTruthy();
    const directory = path.dirname(evidencePath!);
    expect(path.dirname(directory)).toBe(os.tmpdir());
    expect(path.basename(directory)).toMatch(/^qtrust-vitest-evidence-/);
    expect(path.basename(evidencePath!)).toBe("chain.jsonl");
  });

  it("allocates independent evidence chains and cleans each one up", () => {
    const first = allocateEvidenceChainFixture();
    const second = allocateEvidenceChainFixture();
    expect(first.directory).not.toBe(second.directory);
    expect(first.path).not.toBe(second.path);
    expect(existsSync(first.directory)).toBe(true);
    expect(existsSync(second.directory)).toBe(true);

    first.cleanup();
    expect(existsSync(first.directory)).toBe(false);
    expect(existsSync(second.directory)).toBe(true);

    second.cleanup();
    expect(existsSync(second.directory)).toBe(false);
  });
});
