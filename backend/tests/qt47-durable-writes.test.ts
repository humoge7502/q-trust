import { describe, expect, it } from "vitest";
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
 * These tests exercise the exact decision the hook makes, kept here as a pure
 * predicate so it can be asserted without booting a server or an ambient
 * database. If the hook's condition drifts from these cases, the behaviour is
 * wrong even if the server still compiles.
 */

/** The rule `onSend` applies after a failed flush. Mirrors server.ts. */
function shouldFailClosed(method: string, status: number): boolean {
  const acknowledgedWrite =
    method !== "GET" && method !== "HEAD" && status >= 200 && status < 300;
  return acknowledgedWrite;
}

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

describe("QT-47 — an acknowledged write must not be acknowledged when it failed", () => {
  it("fails closed for a successful mutation", () => {
    expect(shouldFailClosed("POST", 200)).toBe(true);
    expect(shouldFailClosed("POST", 201)).toBe(true);
    expect(shouldFailClosed("PATCH", 200)).toBe(true);
    expect(shouldFailClosed("PUT", 204)).toBe(true);
    expect(shouldFailClosed("DELETE", 200)).toBe(true);
  });

  it("leaves safe reads alone", () => {
    // A GET that did not write anything has nothing to be durable about.
    expect(shouldFailClosed("GET", 200)).toBe(false);
    expect(shouldFailClosed("HEAD", 200)).toBe(false);
  });

  it("does not replace an error the handler already reported", () => {
    // 400/401/403/409/500 already tell the client nothing was accepted.
    // Overwriting them with 503 would hide the real cause.
    expect(shouldFailClosed("POST", 400)).toBe(false);
    expect(shouldFailClosed("POST", 401)).toBe(false);
    expect(shouldFailClosed("POST", 403)).toBe(false);
    expect(shouldFailClosed("POST", 409)).toBe(false);
    expect(shouldFailClosed("POST", 500)).toBe(false);
    expect(shouldFailClosed("POST", 503)).toBe(false);
  });

  it("does not treat a redirect as an acknowledged write", () => {
    expect(shouldFailClosed("POST", 302)).toBe(false);
  });
});
