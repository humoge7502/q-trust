import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  TenantPersistenceConflictError,
  TenantStore,
  type TenantPersistenceClient,
  type TenantPersistencePool,
  type TenantPersistenceResult,
} from "../src/services/tenant-store.js";

/**
 * QT-47 (Critical) — an acknowledged write must be durable.
 *
 * `TenantStore.flush()` already throws on conflict and on SQL failure; that
 * behaviour is covered by tenant-persistence-lock.test.ts. The defect this file
 * guards is one level up: the `onSend` hook in server.ts caught every flush
 * error and only logged it, so the client still received the handler's 2xx for
 * a signup, API-key creation or role change that never reached Postgres.
 *
 * The integration cases below boot the real server and inject requests through
 * Fastify so reverting the production onSend hook makes the 503, read, 4xx,
 * duplicate-retry and recovery assertions fail.
 */

process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";
process.env.QTRUST_TENANT_PERSISTENCE = "0";
process.env.QTRUST_PG_URL = "";

/**
 * A pool whose transaction always fails, standing in for a database that is
 * down, misconfigured, or has not had migration 004 applied.
 */
class FailingDb implements TenantPersistencePool {
  connectCalls = 0;
  releases = 0;

  private fail(): never {
    throw new Error("connection refused");
  }

  async query(): Promise<TenantPersistenceResult> {
    return { rows: [], rowCount: 0 };
  }

  async connect(): Promise<TenantPersistenceClient> {
    this.connectCalls += 1;
    return {
      query: async () => this.fail(),
      release: () => {
        this.releases += 1;
      },
    };
  }
}

/** A pool that rejects the write because another replica advanced the row. */
class ConflictingDb implements TenantPersistencePool {
  version = 5;

  private run(text: string, params?: unknown[]): TenantPersistenceResult {
    const upper = text.toUpperCase();
    if (upper === "BEGIN" || upper === "COMMIT" || upper === "ROLLBACK") {
      return { rows: [], rowCount: 0 };
    }
    if (text.includes("pg_advisory_xact_lock")) return { rows: [], rowCount: 0 };
    if (upper.startsWith("CREATE TABLE") || upper.startsWith("ALTER TABLE")) {
      return { rows: [], rowCount: 0 };
    }
    if (text.includes("SELECT version FROM tenant_state_snapshots")) {
      return { rows: [{ version: String(this.version) }], rowCount: 1 };
    }
    if (text.includes("SELECT state, version")) {
      return { rows: [{ state: {}, version: String(this.version) }], rowCount: 1 };
    }
    if (/UPDATE tenant_state_snapshots SET state/.test(text)) {
      return { rows: [{ version: String(this.version) }], rowCount: 1 };
    }
    if (text.includes("INSERT INTO tenant_state_snapshots")) {
      void params;
      return { rows: [{ version: String(this.version) }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }

  async query(text: string, params?: unknown[]): Promise<TenantPersistenceResult> {
    return this.run(text, params);
  }

  async connect(): Promise<TenantPersistenceClient> {
    return {
      query: async (text, params) => this.run(text, params),
      release: () => {},
    };
  }
}

describe("QT-47 — flush failures are surfaced, not swallowed", () => {
  it("rejects when the database is unreachable, so the caller can fail the request", async () => {
    const db = new FailingDb();
    const store = new TenantStore({ pool: db });
    store.createOrganization("DoorDash");

    await expect(store.flush()).rejects.toThrow(/connection refused/);
    // The connection is still released; a failure must not leak pool clients.
    expect(db.releases).toBe(db.connectCalls);
  });

  it("rejects a stale writer with the typed conflict error", async () => {
    const db = new ConflictingDb();
    const store = new TenantStore({ pool: db });
    // Store believes it is at version 0; the row is already at 5.
    store.createOrganization("Stale Writer");

    await expect(store.flush()).rejects.toBeInstanceOf(TenantPersistenceConflictError);
  });

  it("does not reject when no persistence pool is configured", async () => {
    // Unit tests run without Postgres; the hook must stay a no-op there.
    const store = new TenantStore({ pool: null });
    store.createOrganization("In Memory Only");
    await expect(store.flush()).resolves.toBeUndefined();
  });
});

describe("QT-47 — production onSend hook fails closed for ambiguous mutations", () => {
  let app: FastifyInstance;
  let tenantStore: typeof import("../src/services/tenant-store.js").tenantStore;
  let sequence = 0;

  beforeAll(async () => {
    const serverModule = await import("../src/server.js");
    const storeModule = await import("../src/services/tenant-store.js");
    tenantStore = storeModule.tenantStore;
    app = await serverModule.buildServer();
    await app.ready();
  });

  afterAll(async () => {
    if (app) await app.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function onboardPayload() {
    sequence += 1;
    const unique = `${Date.now()}-${sequence}`;
    return {
      organizationName: `Qt47 Org ${unique}`,
      ownerEmail: `qt47-${unique}@durable.example`,
      ownerName: "Durability Owner",
      password: "StrongPassword2026!",
      initialProjectName: "Durability",
    };
  }

  it.each([
    ["database failure", new Error("connection refused")],
    ["persistence conflict", new TenantPersistenceConflictError(0, 5)],
  ])("returns 503 JSON for a successful mutation after %s", async (_label, error) => {
    vi.spyOn(tenantStore, "flush").mockRejectedValue(error);
    const payload = onboardPayload();
    const res = await app.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload,
    });
    expect(res.statusCode).toBe(503);
    expect(res.headers["content-type"]).toContain("application/json");
    expect(res.json()).toEqual({
      error: "state_not_durable",
      message:
        "The request was processed, but the outcome is ambiguous: the resulting state could not be confirmed durable. Verify the resource before retrying; do not retry automatically.",
    });
    // The handler's mutation remains visible in memory: this is why the
    // response says the outcome is ambiguous rather than "not applied".
    expect(tenantStore.getUserByEmail(payload.ownerEmail)).not.toBeNull();
  });

  it("preserves a safe read response when flush fails", async () => {
    const flush = vi.spyOn(tenantStore, "flush").mockRejectedValue(new Error("connection refused"));
    const res = await app.inject({ method: "GET", url: "/v1/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("ok");
    expect(flush).toHaveBeenCalled();
  });

  it("skips tenant persistence for the liveness /health probe", async () => {
    const flush = vi.spyOn(tenantStore, "flush").mockRejectedValue(new Error("connection refused"));
    const res = await app.inject({ method: "GET", url: "/health" });
    expect(res.statusCode).toBe(200);
    expect(res.json().status).toBe("ok");
    expect(flush).not.toHaveBeenCalled();
  });

  it("preserves a pre-existing 4xx response when flush fails", async () => {
    vi.spyOn(tenantStore, "flush").mockRejectedValue(new Error("connection refused"));
    const res = await app.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: { organizationName: "x" },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).not.toBe("state_not_durable");
  });

  it("keeps the edited state visible and rejects a blind retry as a duplicate", async () => {
    vi.spyOn(tenantStore, "flush").mockRejectedValue(new Error("connection refused"));
    const payload = onboardPayload();
    const first = await app.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload,
    });
    expect(first.statusCode).toBe(503);
    expect(tenantStore.getUserByEmail(payload.ownerEmail)).not.toBeNull();

    const retry = await app.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload,
    });
    expect(retry.statusCode).toBe(409);
    expect(retry.json()).toEqual({ error: "An account with this email already exists" });
  });

  it("allows a subsequent mutation to succeed after flush recovers", async () => {
    const flush = vi
      .spyOn(tenantStore, "flush")
      .mockRejectedValueOnce(new Error("connection refused"))
      .mockResolvedValue(undefined);
    const first = onboardPayload();
    const failed = await app.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: first,
    });
    expect(failed.statusCode).toBe(503);

    const second = onboardPayload();
    const succeeded = await app.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: second,
    });
    expect(succeeded.statusCode).toBe(201);
    expect(flush.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(tenantStore.getUserByEmail(second.ownerEmail)).not.toBeNull();
  });
});
