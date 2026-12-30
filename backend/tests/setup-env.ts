import { afterAll } from "vitest";
import { allocateEvidenceChainFixture } from "./evidence-test-env.js";

// Vitest runs setup files inside each worker before the test module imports
// its dependencies. Give every test file its own evidence chain so the JSONL
// fallback never reads or appends to a host artifact left by another run or a
// sibling test file sharing the same worker process.
const fixture = allocateEvidenceChainFixture();
process.env.QTRUST_EVIDENCE_DB_PATH = fixture.path;
afterAll(() => {
  fixture.cleanup();
});
