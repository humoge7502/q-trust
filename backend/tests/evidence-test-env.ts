import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface EvidenceChainFixture {
  readonly directory: string;
  readonly path: string;
  cleanup(): void;
}

export function allocateEvidenceChainFixture(): EvidenceChainFixture {
  const directory = mkdtempSync(path.join(os.tmpdir(), "qtrust-vitest-evidence-"));
  const chainPath = path.join(directory, "chain.jsonl");
  return {
    directory,
    path: chainPath,
    cleanup() {
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
