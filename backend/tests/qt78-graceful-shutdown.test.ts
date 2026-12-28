import { describe, expect, it, vi, afterEach } from "vitest";
import type { FastifyInstance } from "fastify";
import { gracefulShutdown } from "../src/middleware/auth.js";

describe("QT-78 graceful shutdown", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function fakeServer(closeImpl?: () => Promise<void>) {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() };
    const close = vi.fn(closeImpl ?? (async () => {}));
    return { server: { close, log } as unknown as FastifyInstance, close, log };
  }

  function detach(handler: () => Promise<void>) {
    process.removeListener("SIGTERM", handler);
    process.removeListener("SIGINT", handler);
  }

  it("closes the server (draining requests) before running cleanup and exits 0", async () => {
    const calls: string[] = [];
    const { server, close } = fakeServer(async () => {
      calls.push("close");
    });
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const handler = gracefulShutdown(server, "SIGTERM", async () => {
      calls.push("cleanup");
    });
    detach(handler);
    await handler();
    expect(calls).toEqual(["close", "cleanup"]);
    expect(close).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledWith(0);
  });

  it("ignores a repeated signal instead of re-entering shutdown", async () => {
    const { server, close } = fakeServer();
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const handler = gracefulShutdown(server, "SIGTERM", async () => {});
    detach(handler);
    await Promise.all([handler(), handler()]);
    expect(close).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
  });

  it("exits 1 when cleanup fails", async () => {
    const { server } = fakeServer();
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const handler = gracefulShutdown(server, "SIGTERM", async () => {
      throw new Error("cleanup failed");
    });
    detach(handler);
    await handler();
    expect(exit).toHaveBeenCalledWith(1);
  });

  it("forces exit when shutdown exceeds the timeout", async () => {
    const { server } = fakeServer(() => new Promise<void>(() => {}));
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
    const handler = gracefulShutdown(server, "SIGTERM", async () => {}, { timeoutMs: 10 });
    detach(handler);
    void handler();
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(exit).toHaveBeenCalledWith(1);
  });
});
