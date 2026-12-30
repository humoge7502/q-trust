import { describe, expect, it } from "vitest";
import os from "node:os";
import path from "node:path";

describe("QT-317 backend test harness", () => {
  it("pins standalone mode off so no test binds port 3001", () => {
    expect(process.env.QTRUST_STANDALONE).toBe("0");
  });

  it("isolates the JSONL evidence chain from host state", () => {
    const evidencePath = process.env.QTRUST_EVIDENCE_DB_PATH;
    expect(evidencePath).toBeTruthy();
    expect(path.dirname(evidencePath!)).toBe(os.tmpdir());
    expect(path.basename(evidencePath!)).toMatch(
      /^qtrust-vitest-evidence-\d+-\d+\.jsonl$/,
    );
  });
});
