import { describe, expect, it } from "vitest";
import {
  TenantStore,
  type TenantPersistenceClient,
  type TenantPersistencePool,
  type TenantPersistenceResult,
  type TenantStoreSnapshot,
} from "../src/services/tenant-store.js";
import { hashPassword } from "../src/services/enterprise-auth.js";

const PASSWORD = "SerializationPassword2026!";
const NEW_PASSWORD = "ReplacementSerialization2027!";

class FakeGatedSnapshotDb implements TenantPersistencePool {
  row: { state: TenantStoreSnapshot; version: number } | null = null;
  pause: {
    match: (sql: string) => boolean;
    skip: number;
    promise: Promise<void>;
    onHit?: () => void;
  } | null = null;

  private run(text: string, params?: unknown[]): TenantPersistenceResult {
    const trimmed = text.trim();
    const upper = trimmed.toUpperCase();
    if (upper === "BEGIN" || upper === "COMMIT" || upper === "ROLLBACK") {
      return { rows: [], rowCount: 0 };
    }
    if (trimmed.includes("pg_advisory_xact_lock")) return { rows: [], rowCount: 0 };
    if (upper.startsWith("CREATE TABLE") || upper.startsWith("ALTER TABLE")) {
      return { rows: [], rowCount: 0 };
    }
    if (trimmed.includes("to_regclass")) {
      return { rows: [{ reg: null }], rowCount: 1 };
    }
    if (trimmed.includes("SELECT state, version")) {
      return this.row
        ? {
            rows: [
              {
                state: structuredClone(this.row.state),
                version: String(this.row.version),
              },
            ],
            rowCount: 1,
          }
        : { rows: [], rowCount: 0 };
    }
    if (trimmed.includes("SELECT version FROM tenant_state_snapshots")) {
      return this.row
        ? { rows: [{ version: String(this.row.version) }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    }
    if (trimmed.includes("UPDATE tenant_state_snapshots SET state")) {
      if (!this.row) return { rows: [], rowCount: 0 };
      this.row = {
        state: JSON.parse(String(params?.[0])) as TenantStoreSnapshot,
        version: this.row.version + 1,
      };
      return { rows: [{ version: String(this.row.version) }], rowCount: 1 };
    }
    if (trimmed.includes("INSERT INTO tenant_state_snapshots")) {
      if (this.row) throw new Error("duplicate key value violates unique constraint");
      this.row = {
        state: JSON.parse(String(params?.[0])) as TenantStoreSnapshot,
        version: 1,
      };
      return { rows: [{ version: "1" }], rowCount: 1 };
    }
    return { rows: [], rowCount: 0 };
  }

  async query(text: string, params?: unknown[]): Promise<TenantPersistenceResult> {
    return this.run(text, params);
  }

  async connect(): Promise<TenantPersistenceClient> {
    return {
      query: async (text, params) => {
        if (this.pause && this.pause.match(text)) {
          if (this.pause.skip > 0) {
            this.pause.skip -= 1;
          } else {
            const active = this.pause;
            this.pause = null;
            active.onHit?.();
            await active.promise;
          }
        }
        return this.run(text, params);
      },
      release: () => {
        // no-op fake client
      },
    };
  }
}

async function seedFlushedStore() {
  const db = new FakeGatedSnapshotDb();
  const store = new TenantStore({ pool: db });
  expect(await store.hydrateFromPostgres()).toBe(false);
  const org = store.createOrganization("Serialization Co");
  const user = store.createUser({
    email: "serialize@example.com",
    fullName: "Serialize Owner",
    passwordHash: hashPassword(PASSWORD),
  });
  store.addMembership(org.id, user.id, "owner");
  await store.flush();
  expect(db.row?.version).toBe(1);
  return { db, store, org, user };
}

describe("QT-86 lifecycle commit serialization", () => {
  it("does not let a queued flush overwrite a lifecycle commit or drop pending local work", async () => {
    const { db, store, org, user } = await seedFlushedStore();
    const project = store.createProject({
      orgId: org.id,
      name: "Pending Project",
      createdBy: user.id,
    });
    const newHash = hashPassword(NEW_PASSWORD);
    let releaseGate!: () => void;
    let markPaused!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const paused = new Promise<void>((resolve) => {
      markPaused = resolve;
    });
    db.pause = {
      match: (sql) => sql.includes("UPDATE tenant_state_snapshots SET state"),
      skip: 1, // first UPDATE is the pre-commit flush of pending local work
      promise: gate,
      onHit: markPaused,
    };

    const resetPromise = store.resetPasswordAuthoritatively({
      userId: user.id,
      email: user.email,
      credentialVersion: user.credentialVersion!,
      passwordHash: newHash,
    });
    await paused;
    // This flush waits behind the lifecycle transaction in the same replica.
    const queuedFlush = store.flush();
    releaseGate();
    const reset = await resetPromise;
    expect(reset.ok).toBe(true);
    await queuedFlush;

    const persisted = db.row!.state;
    expect(persisted.projects.map((item) => item.id)).toContain(project.id);
    expect(persisted.users.find((item) => item.id === user.id)?.passwordHash).toBe(newHash);
    expect(store.listProjects(org.id).map((item) => item.id)).toContain(project.id);
    expect(store.getUserById(user.id)?.passwordHash).toBe(newHash);
  });

  it("rebases local mutations made while a lifecycle transaction awaits the database", async () => {
    const { db, store, org, user } = await seedFlushedStore();
    const newHash = hashPassword(NEW_PASSWORD);
    let releaseGate!: () => void;
    let markPaused!: () => void;
    const gate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const paused = new Promise<void>((resolve) => {
      markPaused = resolve;
    });
    db.pause = {
      match: (sql) => sql.includes("UPDATE tenant_state_snapshots SET state"),
      skip: 0,
      promise: gate,
      onHit: markPaused,
    };

    const resetPromise = store.resetPasswordAuthoritatively({
      userId: user.id,
      email: user.email,
      credentialVersion: user.credentialVersion!,
      passwordHash: newHash,
    });
    await paused;
    const duringTx = store.createProject({
      orgId: org.id,
      name: "During Transaction",
      createdBy: user.id,
    });
    releaseGate();
    const reset = await resetPromise;
    expect(reset.ok).toBe(true);

    // Local mutation survives state replacement and is persisted by the next flush.
    expect(store.listProjects(org.id).map((item) => item.id)).toContain(duringTx.id);
    expect(store.getUserById(user.id)?.passwordHash).toBe(newHash);
    await store.flush();
    const persisted = db.row!.state;
    expect(persisted.projects.map((item) => item.id)).toContain(duringTx.id);
    expect(persisted.users.find((item) => item.id === user.id)?.passwordHash).toBe(newHash);
  });

  it("retains persisted consumed invitation ids past 10k entries until expiry", async () => {
    const seed = new TenantStore();
    const org = seed.createOrganization("Retention Co");
    const expiresAt = Date.now() + 3600_000;
    const snapshot = seed.exportState();
    snapshot.consumedInvitations = Array.from({ length: 10_000 }, (_, index) => ({
      id: `old-invite-${index}`,
      expiresAt,
    }));
    const db = new FakeGatedSnapshotDb();
    db.row = { state: snapshot, version: 1 };
    const store = new TenantStore({ pool: db });
    expect(await store.hydrateFromPostgres()).toBe(true);

    const accepted = await store.acceptInvitationAuthoritatively({
      jti: "new-invite",
      orgId: org.id,
      email: "new-invitee@example.com",
      fullName: "New Invitee",
      role: "viewer",
      passwordHash: hashPassword(PASSWORD),
      expiresAt,
    });
    expect(accepted.status).toBe("accepted");
    const persisted = db.row!.state.consumedInvitations ?? [];
    expect(persisted.some((record) => record.id === "old-invite-0")).toBe(true);
    expect(persisted.some((record) => record.id === "new-invite")).toBe(true);
    expect(persisted).toHaveLength(10_001);
  });
});
