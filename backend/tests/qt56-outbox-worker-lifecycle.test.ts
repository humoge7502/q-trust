import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/services/indexer.js", () => ({
  pool: { query: vi.fn(async () => ({ rows: [], rowCount: 0 })) },
}));

import { startOutboxWorker, stopOutboxWorker } from "../src/services/webhook.js";

describe("QT-56 outbox worker shutdown lifecycle", () => {
  afterEach(async () => {
    await stopOutboxWorker();
    vi.restoreAllMocks();
  });

  it("does not restart an interval once shutdown has begun", async () => {
    await stopOutboxWorker();
    const interval = vi.spyOn(globalThis, "setInterval");
    startOutboxWorker();
    expect(interval).not.toHaveBeenCalled();
    startOutboxWorker({ resetStopping: true });
    expect(interval).toHaveBeenCalledTimes(1);
  });
});
