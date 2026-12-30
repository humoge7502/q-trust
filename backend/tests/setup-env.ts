import os from "node:os";
import path from "node:path";

// Vitest runs setup files inside each worker before the test module imports
// its dependencies. Give every test file its own evidence chain so the JSONL
// fallback never reads or appends to a host artifact left by another run.
process.env.QTRUST_EVIDENCE_DB_PATH = path.join(
  os.tmpdir(),
  `qtrust-vitest-evidence-${process.pid}-${Date.now()}.jsonl`,
);
