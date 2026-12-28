import { isMainThread, threadId } from "node:worker_threads";

export function runPqcBenchmarkSuite(message = "") {
  const end = Date.now() + 250;
  while (Date.now() < end) {
    // Deliberate busy wait to model CPU-bound PQC work in the worker.
  }
  return {
    message_bytes: String(message).length,
    message_sha256: `0x${"00".repeat(32)}`,
    generated_at: new Date().toISOString(),
    scope_boundary: "test-fixture",
    results: [],
    worker: { isMainThread, threadId },
  };
}

export function runPqcVerifyDemo(params) {
  return {
    algorithm: params.algorithm ?? "unknown",
    worker: { isMainThread, threadId },
  };
}
