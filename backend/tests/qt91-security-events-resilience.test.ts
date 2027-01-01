import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { SecurityEventRecord, SecurityEventStore } from "../src/services/security-events.js";

const state = vi.hoisted(() => ({
  pools: [] as Array<{
    config: Record<string, unknown>;
    handlers: Record<string, Array<(...args: any[]) => void>>;
    emit: (event: string, ...args: any[]) => void;
    queries: Array<{ sql: string; values?: unknown[] }>;
    client: {
      destroyed: boolean;
      destroyedWith?: unknown;
      endCalls: number;
      connection: { stream: { destroy: (error?: Error) => void } };
      end: () => Promise<void>;
    };
    queryImpl: (sql: string, values?: unknown[]) => Promise<any>;
    endImpl: () => Promise<void>;
  }>,
  nextQueryImpl: null as null | ((sql: string, values?: unknown[]) => Promise<any>),
  nextEndImpl: null as null | (() => Promise<void>),
}));

vi.mock("pg", () => {
  class FakePool {
    config: Record<string, unknown>;
    handlers: Record<string, Array<(...args: any[]) => void>> = {};
    queries: Array<{ sql: string; values?: unknown[] }> = [];
    queryImpl: (sql: string, values?: unknown[]) => Promise<any>;
    endImpl: () => Promise<void>;
    client: {
      destroyed: boolean;
      destroyedWith?: unknown;
      endCalls: number;
      connection: { stream: { destroy: (error?: Error) => void } };
      end: () => Promise<void>;
    };

    constructor(config: Record<string, unknown>) {
      this.config = config;
      this.queryImpl =
        state.nextQueryImpl ?? (async () => ({ rows: [], rowCount: 0 }));
      this.endImpl = state.nextEndImpl ?? (async () => {});
      const client = {
        destroyed: false,
        destroyedWith: undefined as unknown,
        endCalls: 0,
        connection: {
          stream: {
            destroy: (error?: Error) => {
              client.destroyed = true;
              client.destroyedWith = error;
            },
          },
        },
        end: async () => {
          client.endCalls += 1;
        },
      };
      this.client = client;
      state.pools.push(this);
    }

    on(event: string, handler: (...args: any[]) => void) {
      (this.handlers[event] ??= []).push(handler);
      return this;
    }

    emit(event: string, ...args: any[]) {
      for (const handler of this.handlers[event] ?? []) handler(...args);
    }

    async query(sql: string, values?: unknown[]) {
      this.queries.push({ sql, values });
      this.emit("connect", this.client);
      return this.queryImpl(sql, values);
    }

    async end() {
      return this.endImpl();
    }
  }
  return { default: { Pool: FakePool } };
});

const PG_TEST_URL = "postgres://qt91:qt91@127.0.0.1:5432/qt91";
const record = (id: string): SecurityEventRecord => ({
  id,
  category: "credential_rejected",
  severity: "warning",
  method: "POST",
  route: "/v1/verify",
  status: 401,
  auth: "rejected",
  ip: "198.51.100.7",
  requestId: `req-${id}`,
  timestamp: "2026-01-01T00:00:00.000Z",
});

let createSecurityEventStore: typeof import("../src/services/security-events.js")["createSecurityEventStore"];

beforeAll(async () => {
  process.env.QTRUST_PG_URL = "";
  const mod = await import("../src/services/security-events.js");
  createSecurityEventStore = mod.createSecurityEventStore;
});

beforeEach(() => {
  state.pools.length = 0;
  state.nextQueryImpl = null;
  state.nextEndImpl = null;
});

describe("QT-91 Postgres store resilience", () => {
  it("configures bounded connection and client/server query timeouts", async () => {
    state.nextQueryImpl = async () => ({ rows: [{ total: "0" }], rowCount: 1 });
    const store = createSecurityEventStore(PG_TEST_URL, "security_events", {
      queryTimeoutMs: 1234,
      connectionTimeoutMs: 2345,
      closeTimeoutMs: 345,
    });
    await store.count();
    expect(state.pools[0].config).toMatchObject({
      connectionTimeoutMillis: 2345,
      query_timeout: 1234,
      statement_timeout: 1234,
      idle_in_transaction_session_timeout: 1234,
    });
    await store.close();

    const defaults = createSecurityEventStore(PG_TEST_URL);
    await defaults.count();
    expect(state.pools[1].config.connectionTimeoutMillis).toBeLessThanOrEqual(5000);
    expect(state.pools[1].config.query_timeout).toBeLessThanOrEqual(5000);
    expect(state.pools[1].config.statement_timeout).toBeLessThanOrEqual(5000);
    await defaults.close();
  });

  it("fails safely without DDL when migration 008 has not been applied", async () => {
    const secret = "qt91-db-password-value";
    state.nextQueryImpl = async () => {
      throw Object.assign(
        new Error(
          `relation "security_events" does not exist at postgres://qtuser:${secret}@db.internal:5432/qtrust`,
        ),
        { code: "42P01" },
      );
    };
    const store = createSecurityEventStore(PG_TEST_URL);
    try {
      for (const operation of [
        () => store.append(record("missing-schema")),
        () => store.list(),
        () => store.count(),
      ]) {
        const error = await operation().catch((err: unknown) => err);
        expect(error).toBeInstanceOf(Error);
        expect((error as Error).message).toMatch(
          /schema is missing; apply migration 008_security_events\.sql/,
        );
        expect((error as Error).message).not.toContain(secret);
        expect((error as Error).message).not.toContain("db.internal");
      }
      const pool = state.pools[0];
      expect(pool.queries.length).toBeGreaterThan(0);
      expect(pool.queries.some((entry) => /CREATE\s+(?:TABLE|INDEX)|ALTER\s+TABLE/i.test(entry.sql))).toBe(false);
    } finally {
      await store.close();
    }
  });

  it("sanitizes and bounds pool-error and prune-failure logs", async () => {
    const secret = "qt91-db-secret-value";
    const raw =
      `db failure postgres://qtuser:${secret}@db.internal:5432/qtrust ` +
      `password=${secret} ` +
      "B".repeat(20_000);
    const logs: string[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logs.push(args.map((arg) => String(arg)).join(" "));
    });
    state.nextQueryImpl = async (sql: string) => {
      if (sql.trimStart().startsWith("DELETE")) throw new Error(raw);
      return { rows: [], rowCount: 1 };
    };
    const store = createSecurityEventStore(PG_TEST_URL, "security_events", {
      pruneEvery: 1,
      closeTimeoutMs: 100,
    });
    try {
      await store.append(record("prune-failure"));
      const pool = state.pools[0];
      pool.emit("error", new Error(raw));
      const joined = logs.join("\n");
      expect(joined).toContain("prune failed");
      expect(joined).toContain("pool recycled an idle client");
      expect(joined).not.toContain(secret);
      expect(joined).not.toContain("db.internal");
      expect(joined).not.toContain("postgres://");
      for (const line of logs) expect(line.length).toBeLessThan(2500);
      await store.close();
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("destroys stuck connections when pool.end never settles", async () => {
    const logs: string[] = [];
    const errorSpy = vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
      logs.push(args.map((arg) => String(arg)).join(" "));
    });
    state.nextQueryImpl = () => new Promise(() => {});
    state.nextEndImpl = () => new Promise(() => {});
    const store: SecurityEventStore = createSecurityEventStore(PG_TEST_URL, "security_events", {
      closeTimeoutMs: 50,
      queryTimeoutMs: 25,
      connectionTimeoutMs: 25,
    });
    try {
      const pending = store.append(record("stuck-query"));
      // The fake query never settles; observe the rejection path in case a
      // future implementation adds one.
      void pending.catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 5));
      const pool = state.pools[0];
      expect(pool).toBeDefined();
      const started = Date.now();
      await store.close();
      expect(Date.now() - started).toBeLessThan(500);
      expect(pool.client.destroyed).toBe(true);
      expect(pool.client.destroyedWith).toBeInstanceOf(Error);
      expect(pool.queries.some((entry) => entry.sql.trimStart().startsWith("INSERT"))).toBe(true);
      expect(logs.join("\n")).toContain("database pool close timed out");
    } finally {
      errorSpy.mockRestore();
    }
  });
});
