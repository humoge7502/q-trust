import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

// KMS state is master-key-bound. Tests with different masters (for example the
// runtime-config boot test) must not share the process default state file, or
// a fail-closed unwrap can run before the test reaches its intended assertion.
if (!process.env.QTRUST_KMS_STATE_PATH) {
  const dir = mkdtempSync(path.join(tmpdir(), "qtrust-kms-test-"));
  process.env.QTRUST_KMS_STATE_PATH = path.join(dir, "kms-state.json");
  process.once("exit", () => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort temp cleanup after the worker exits.
    }
  });
}

// A fresh per-file temp state is a fresh deployment for the single-host file
// store. Production uses the shared PostgreSQL store and never this file
// backend; tests that exercise fail-closed missing-state behaviour override
// this explicitly.
if (!process.env.QTRUST_KMS_INIT_MODE) {
  process.env.QTRUST_KMS_INIT_MODE = "bootstrap";
}
