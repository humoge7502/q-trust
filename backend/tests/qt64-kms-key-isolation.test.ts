import { afterEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { EnterpriseKmsManager } from "../src/services/kms-provider.js";
import type {
  KmsPgClient,
  KmsPgPool,
  KmsPgResult,
} from "../src/services/kms-state-store.js";

function fileManager(
  statePath: string,
  master: string,
  initMode: "bootstrap" | "existing" = "bootstrap",
): EnterpriseKmsManager {
  return new EnterpriseKmsManager({
    env: {
      NODE_ENV: "test",
      QTRUST_KMS_MASTER_KEY: master,
      QTRUST_KMS_STATE_PATH: statePath,
      QTRUST_KMS_INIT_MODE: initMode,
      QTRUST_PG_URL: "",
    },
  });
}

describe("QT-64 durable tenant KMS key material", () => {
  const dirs: string[] = [];
  const children: Array<ReturnType<typeof spawn>> = [];

  afterEach(() => {
    for (const child of children.splice(0)) {
      if (!child.killed) child.kill();
    }
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function tempState(name = "kms-state.json"): string {
    const dir = mkdtempSync(path.join(tmpdir(), "qtrust-kms-qt64-"));
    dirs.push(dir);
    return path.join(dir, name);
  }

  it("uses random tenant key material that survives restart and preserves rotation history", async () => {
    const master = "c".repeat(64);
    const stateA = tempState("a.json");
    const stateB = tempState("b.json");
    const org = "org-qt64-restart";

    const managerA = fileManager(stateA, master);
    const v1Signature = await managerA.signHybridForOrg(org, "payload-v1");
    const v1Envelope = await managerA.encryptForOrg(org, "secret-v1");
    const rotated = await managerA.rotateKeyForOrg(org);
    expect(rotated.keyId).toBe(`qtrust-kms-org-${org}-v2`);
    const v2Signature = await managerA.signHybridForOrg(org, "payload-v2");
    const v2Envelope = await managerA.encryptForOrg(org, "secret-v2");

    const state = JSON.parse(readFileSync(stateA, "utf8")) as {
      version: number;
      activeKeyId: string;
      orgActiveKeyIds: Record<string, string>;
      versions: Array<{ keyId: string; wrapped?: Record<string, string> }>;
    };
    expect(state.version).toBe(2);
    expect(state.activeKeyId).toBe("qtrust-kms-v1");
    expect(state.orgActiveKeyIds[org]).toBe(rotated.keyId);
    expect(state.versions.length).toBeGreaterThanOrEqual(2);
    for (const version of state.versions) {
      expect(Object.keys(version.wrapped ?? {}).sort()).toEqual(["ciphertext", "iv", "tag"]);
    }

    // Simulate a fresh process with the same master and state file.
    const restarted = fileManager(stateA, master);
    const restartedKeys = await restarted.listKeysForOrg(org);
    expect(restartedKeys.find((key) => key.status === "active")?.keyId).toBe(rotated.keyId);
    expect((await restarted.verifyHybridForOrg(org, "payload-v1", v1Signature)).valid).toBe(true);
    expect((await restarted.verifyHybridForOrg(org, "payload-v2", v2Signature)).valid).toBe(true);
    expect(await restarted.decryptEnvelope(v1Envelope)).toBe("secret-v1");
    expect(await restarted.decryptEnvelope(v2Envelope)).toBe("secret-v2");

    // Same master, fresh state: a tenant's v1 must not be derivable from keyId
    // + master alone. A different independent file therefore has different material.
    const managerB = fileManager(stateB, master);
    const otherSignature = await managerB.signHybridForOrg(org, "payload-v1");
    expect(otherSignature.keyId).toBe(`qtrust-kms-org-${org}-v1`);
    expect(otherSignature.ed25519PublicKeyHex).not.toBe(v1Signature.ed25519PublicKeyHex);
    expect(otherSignature.mlDsa65PublicKeyHex).not.toBe(v1Signature.mlDsa65PublicKeyHex);
  });

  it("loads legacy version-1 deterministic state and migrates it on next persistence", async () => {
    const master = "d".repeat(64);
    const statePath = tempState("legacy.json");
    writeFileSync(
      statePath,
      JSON.stringify({
        version: 1,
        versions: [
          {
            keyId: "qtrust-kms-v1",
            createdAt: "2026-01-01T00:00:00.000Z",
            status: "active",
          },
        ],
      }),
    );

    const manager = fileManager(statePath, master);
    const signature = await manager.signHybrid("legacy-payload");
    const envelope = await manager.encryptEnvelope("legacy-secret");
    expect(signature.keyId).toBe("qtrust-kms-v1");
    await manager.rotateKey();

    const migrated = JSON.parse(readFileSync(statePath, "utf8")) as {
      version: number;
      activeKeyId: string;
      versions: Array<{ keyId: string; wrapped?: unknown }>;
    };
    expect(migrated.version).toBe(2);
    expect(migrated.activeKeyId).toBe("qtrust-kms-v2");
    expect(migrated.versions.find((v) => v.keyId === "qtrust-kms-v1")?.wrapped).toBeTruthy();

    const restarted = fileManager(statePath, master);
    expect(await restarted.decryptEnvelope(envelope)).toBe("legacy-secret");
    expect((await restarted.verifyHybrid("legacy-payload", signature)).valid).toBe(true);
  });

  it("fails closed when wrapped key material is tampered with", async () => {
    const master = "e".repeat(64);
    const statePath = tempState("tampered.json");
    const manager = fileManager(statePath, master);
    await manager.signHybridForOrg("org-qt64-tamper", "payload");

    const state = JSON.parse(readFileSync(statePath, "utf8")) as {
      versions: Array<{ wrapped: { ciphertext: string } }>;
    };
    const wrapped = state.versions[0].wrapped.ciphertext;
    state.versions[0].wrapped.ciphertext =
      (wrapped[0] === "A" ? "B" : "A") + wrapped.slice(1);
    writeFileSync(statePath, JSON.stringify(state));

    const tampered = fileManager(statePath, master);
    await expect(tampered.ready()).rejects.toThrow();
  });

  it("rolls back a tenant rotation when state persistence fails", async () => {
    const master = "f".repeat(64);
    const statePath = tempState("rollback.json");
    const org = "org-qt64-rollback";
    const manager = fileManager(statePath, master);
    const v1 = await manager.signHybridForOrg(org, "payload");
    const stateDir = path.dirname(statePath);

    // Replace the state directory with a regular file so the next mkdir/write
    // fails after the in-memory rotation candidate has been created.
    rmSync(stateDir, { recursive: true, force: true });
    writeFileSync(stateDir, "not a directory");

    await expect(manager.rotateKeyForOrg(org)).rejects.toThrow(/Unable to persist KMS state/);
    expect((await manager.listKeysForOrg(org)).map((key) => key.keyId)).toEqual([v1.keyId]);
    expect((await manager.listKeysForOrg(org))[0].status).toBe("active");
    expect((await manager.signHybridForOrg(org, "payload-after")).keyId).toBe(v1.keyId);
  });

  it("refuses to replace a missing state file in an established file deployment", async () => {
    const master = "1".repeat(64);
    const statePath = tempState("established.json");
    const manager = fileManager(statePath, master, "bootstrap");
    await manager.signHybridForOrg("org-qt64-established", "payload");
    expect(existsSync(`${statePath}.initialized`)).toBe(true);

    // Deleting only the state file (a volume restore glitch, operator mistake,
    // or wrong mount) must not silently generate fresh random keys.
    rmSync(statePath);
    for (const mode of ["bootstrap", "existing"] as const) {
      const restarted = fileManager(statePath, master, mode);
      await expect(restarted.ready()).rejects.toThrow(
        /missing for an established deployment/,
      );
      expect(existsSync(statePath)).toBe(false);
    }
  });

  it("requires explicit bootstrap for a fresh file-backed state", async () => {
    const master = "2".repeat(64);
    const statePath = tempState("fresh-existing.json");
    const manager = fileManager(statePath, master, "existing");
    await expect(manager.ready()).rejects.toThrow(/QTRUST_KMS_INIT_MODE=bootstrap/);
    expect(existsSync(statePath)).toBe(false);
  });

  it("refuses a second process sharing a file-backed state volume", async () => {
    const master = "3".repeat(64);
    const statePath = tempState("locked.json");
    mkdirSync(path.dirname(statePath), { recursive: true });
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      stdio: "ignore",
    });
    children.push(child);
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", () => resolve());
      child.once("error", reject);
    });
    writeFileSync(
      `${statePath}.lock`,
      JSON.stringify({ pid: child.pid, startedAt: new Date().toISOString() }),
    );

    const manager = fileManager(statePath, master, "bootstrap");
    await expect(manager.ready()).rejects.toThrow(/locked by another process/);
    expect(existsSync(statePath)).toBe(false);
  });
});

interface FakeRingRow {
  ring_id: string;
  active_key_id: string | null;
  next_version: number;
}

interface FakeKeyRow {
  key_id: string;
  ring_id: string;
  version: number;
  status: "active" | "decrypt-only";
  created_at: string;
  wrapped_material: { iv: string; tag: string; ciphertext: string };
}

interface FakeState {
  rings: Map<string, FakeRingRow>;
  keys: Map<string, FakeKeyRow>;
}

function cloneState(state: FakeState): FakeState {
  return {
    rings: new Map(
      Array.from(state.rings.entries()).map(([id, ring]) => [id, { ...ring }]),
    ),
    keys: new Map(
      Array.from(state.keys.entries()).map(([id, key]) => [
        id,
        {
          ...key,
          wrapped_material: { ...key.wrapped_material },
        },
      ]),
    ),
  };
}

function result(rows: Array<Record<string, unknown>>): KmsPgResult {
  return { rows, rowCount: rows.length };
}

function keyRow(row: FakeKeyRow): Record<string, unknown> {
  return { ...row, wrapped_material: { ...row.wrapped_material } };
}

/**
 * Deterministic in-memory stand-in for the small PostgreSQL surface the KMS
 * store uses. Transactions are serialized like a row lock, operate on a
 * snapshot, and publish only on COMMIT; COMMIT can be made to fail to prove
 * persistence rollback.
 */
class FakeKmsDatabase implements KmsPgPool {
  state: FakeState = { rings: new Map(), keys: new Map() };
  organizations = 0;
  missingTables = new Set<string>();
  failOnCommit = false;
  private lockTail: Promise<void> = Promise.resolve();
  private releaseTransaction: (() => void) | null = null;

  private tableMissing(sql: string): boolean {
    if (sql.includes("kms_key_rings") && this.missingTables.has("kms_key_rings")) return true;
    if (sql.includes("kms_key_versions") && this.missingTables.has("kms_key_versions")) {
      return true;
    }
    if (sql.includes("organizations") && this.missingTables.has("organizations")) return true;
    return false;
  }

  private run(
    state: FakeState,
    text: string,
    params: unknown[] = [],
  ): KmsPgResult {
    const sql = text.replace(/\s+/g, " ").trim();
    if (this.tableMissing(sql)) {
      throw new Error('relation does not exist (simulated: missing migration)');
    }
    if (sql === "SELECT ring_id FROM kms_key_rings LIMIT 1") {
      const first = state.rings.values().next().value as FakeRingRow | undefined;
      return result(first ? [{ ring_id: first.ring_id }] : []);
    }
    if (sql === "SELECT ring_id FROM kms_key_rings") {
      return result(
        Array.from(state.rings.values()).map((ring) => ({ ring_id: ring.ring_id })),
      );
    }
    if (sql === "SELECT key_id FROM kms_key_versions LIMIT 1") {
      const first = state.keys.values().next().value as FakeKeyRow | undefined;
      return result(first ? [{ key_id: first.key_id }] : []);
    }
    if (sql === "SELECT 1 FROM organizations LIMIT 1") {
      return result(this.organizations > 0 ? [{ "?column?": 1 }] : []);
    }
    if (sql === "SELECT pg_advisory_xact_lock($1::int, hashtext($2)::int)") {
      return result([]);
    }
    if (sql === "SELECT active_key_id, next_version FROM kms_key_rings WHERE ring_id = $1 FOR UPDATE") {
      const ring = state.rings.get(String(params[0]));
      return result(
        ring
          ? [{ active_key_id: ring.active_key_id, next_version: ring.next_version }]
          : [],
      );
    }
    if (sql === "SELECT active_key_id FROM kms_key_rings WHERE ring_id = $1") {
      const ring = state.rings.get(String(params[0]));
      return result(ring ? [{ active_key_id: ring.active_key_id }] : []);
    }
    if (
      sql.startsWith(
        "SELECT k.key_id, k.ring_id, k.version, k.status, k.created_at, k.wrapped_material FROM kms_key_rings r JOIN kms_key_versions k",
      )
    ) {
      const ring = state.rings.get(String(params[0]));
      if (!ring || !ring.active_key_id) return result([]);
      const key = state.keys.get(ring.active_key_id);
      if (!key || key.ring_id !== ring.ring_id) return result([]);
      return result([keyRow(key)]);
    }
    if (sql === "SELECT key_id, ring_id, version, status, created_at, wrapped_material FROM kms_key_versions WHERE key_id = $1") {
      const key = state.keys.get(String(params[0]));
      return result(key ? [keyRow(key)] : []);
    }
    if (sql === "SELECT key_id, ring_id, version, status, created_at, wrapped_material FROM kms_key_versions WHERE ring_id = $1 ORDER BY version ASC") {
      return result(
        Array.from(state.keys.values())
          .filter((key) => key.ring_id === String(params[0]))
          .sort((a, b) => a.version - b.version)
          .map(keyRow),
      );
    }
    if (sql === "SELECT key_id, ring_id, version, status, created_at, wrapped_material FROM kms_key_versions ORDER BY ring_id ASC, version ASC") {
      return result(
        Array.from(state.keys.values())
          .sort((a, b) =>
            a.ring_id === b.ring_id ? a.version - b.version : a.ring_id.localeCompare(b.ring_id),
          )
          .map(keyRow),
      );
    }
    if (sql === "SELECT key_id FROM kms_key_versions WHERE ring_id = $1 LIMIT 1") {
      const key = Array.from(state.keys.values()).find(
        (candidate) => candidate.ring_id === String(params[0]),
      );
      return result(key ? [{ key_id: key.key_id }] : []);
    }
    if (sql === "SELECT COALESCE(MAX(version), 0)::int AS max_version FROM kms_key_versions WHERE ring_id = $1") {
      const max = Math.max(
        0,
        ...Array.from(state.keys.values())
          .filter((key) => key.ring_id === String(params[0]))
          .map((key) => key.version),
      );
      return result([{ max_version: max }]);
    }
    if (sql === "INSERT INTO kms_key_rings (ring_id, active_key_id, next_version) VALUES ($1, NULL, 1)") {
      const ringId = String(params[0]);
      if (state.rings.has(ringId)) throw new Error("duplicate ring");
      state.rings.set(ringId, {
        ring_id: ringId,
        active_key_id: null,
        next_version: 1,
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql.startsWith("INSERT INTO kms_key_versions (key_id, ring_id, version, status, created_at, wrapped_material)")) {
      const keyId = String(params[0]);
      const ringId = String(params[1]);
      const version = Number(params[2]);
      const status = String(params[3]) as FakeKeyRow["status"];
      if (!state.rings.has(ringId)) throw new Error("foreign key violation");
      if (state.keys.has(keyId)) throw new Error("duplicate key");
      if (
        Array.from(state.keys.values()).some(
          (key) => key.ring_id === ringId && key.version === version,
        )
      ) {
        throw new Error("duplicate ring version");
      }
      if (
        status === "active" &&
        Array.from(state.keys.values()).some(
          (key) => key.ring_id === ringId && key.status === "active",
        )
      ) {
        throw new Error("duplicate active key in ring");
      }
      state.keys.set(keyId, {
        key_id: keyId,
        ring_id: ringId,
        version,
        status,
        created_at: String(params[4]),
        wrapped_material: JSON.parse(String(params[5])) as FakeKeyRow["wrapped_material"],
      });
      return { rows: [], rowCount: 1 };
    }
    if (sql === "UPDATE kms_key_versions SET status = 'decrypt-only' WHERE ring_id = $1 AND status = 'active' AND key_id <> $2") {
      let count = 0;
      for (const key of state.keys.values()) {
        if (
          key.ring_id === String(params[0]) &&
          key.status === "active" &&
          key.key_id !== String(params[1])
        ) {
          key.status = "decrypt-only";
          count += 1;
        }
      }
      return { rows: [], rowCount: count };
    }
    if (sql === "UPDATE kms_key_rings SET active_key_id = $2, next_version = $3, updated_at = now() WHERE ring_id = $1") {
      const ring = state.rings.get(String(params[0]));
      if (!ring) return { rows: [], rowCount: 0 };
      ring.active_key_id = String(params[1]);
      ring.next_version = Number(params[2]);
      return { rows: [], rowCount: 1 };
    }
    throw new Error(`Unexpected SQL in fake KMS database: ${sql}`);
  }

  private async acquireTransaction(): Promise<void> {
    const previous = this.lockTail;
    let release!: () => void;
    this.lockTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    this.releaseTransaction = release;
  }

  private release(): void {
    const release = this.releaseTransaction;
    this.releaseTransaction = null;
    release?.();
  }

  async query(text: string, params?: unknown[]): Promise<KmsPgResult> {
    return this.run(this.state, text, params);
  }

  async connect(): Promise<KmsPgClient> {
    let txState: FakeState | null = null;
    let inTransaction = false;
    return {
      query: async (text: string, params?: unknown[]): Promise<KmsPgResult> => {
        const sql = text.trim();
        if (sql === "BEGIN") {
          await this.acquireTransaction();
          txState = cloneState(this.state);
          inTransaction = true;
          return result([]);
        }
        if (sql === "COMMIT") {
          if (!inTransaction) return result([]);
          if (this.failOnCommit) {
            inTransaction = false;
            txState = null;
            this.release();
            throw new Error("simulated commit failure");
          }
          this.state = txState ?? this.state;
          inTransaction = false;
          txState = null;
          this.release();
          return result([]);
        }
        if (sql === "ROLLBACK") {
          if (inTransaction) {
            inTransaction = false;
            txState = null;
            this.release();
          }
          return result([]);
        }
        return this.run(inTransaction && txState ? txState : this.state, text, params);
      },
      release: (): void => {
        if (inTransaction) {
          inTransaction = false;
          txState = null;
          this.release();
        }
      },
    };
  }
}

describe("QT-64 shared PostgreSQL KMS custody", () => {
  const master = "9".repeat(64);
  const postgresDirs: string[] = [];

  afterEach(() => {
    for (const dir of postgresDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function pgManager(db: FakeKmsDatabase, initMode: "bootstrap" | "existing" = "existing", key = master) {
    return new EnterpriseKmsManager({
      env: {
        NODE_ENV: "test",
        QTRUST_KMS_MASTER_KEY: key,
        QTRUST_KMS_INIT_MODE: initMode,
        QTRUST_PG_URL: "postgres://unused",
      },
      pool: db,
    });
  }

  async function bootstrapped(db: FakeKmsDatabase): Promise<EnterpriseKmsManager> {
    db.organizations = 0;
    const manager = pgManager(db, "bootstrap");
    await manager.ready();
    db.organizations = 1;
    return manager;
  }

  it("concurrent first-use allocation on two replicas converges on one key version", async () => {
    const db = new FakeKmsDatabase();
    await bootstrapped(db);
    const org = "org-qt64-concurrent";
    const replicaA = pgManager(db);
    const replicaB = pgManager(db);
    await Promise.all([replicaA.ready(), replicaB.ready()]);

    const [sigA, sigB] = await Promise.all([
      replicaA.signHybridForOrg(org, "same-payload"),
      replicaB.signHybridForOrg(org, "same-payload"),
    ]);
    expect(sigA.keyId).toBe(`qtrust-kms-org-${org}-v1`);
    expect(sigB.keyId).toBe(sigA.keyId);
    expect(sigA.ed25519PublicKeyHex).toBe(sigB.ed25519PublicKeyHex);
    expect(sigA.mlDsa65PublicKeyHex).toBe(sigB.mlDsa65PublicKeyHex);
    expect((await replicaA.listKeysForOrg(org)).map((key) => key.keyId)).toEqual([
      `qtrust-kms-org-${org}-v1`,
    ]);
    expect(
      Array.from(db.state.keys.values()).filter((key) => key.ring_id === org),
    ).toHaveLength(1);
    expect((await replicaB.verifyHybridForOrg(org, "same-payload", sigA)).valid).toBe(true);
  });

  it("concurrent rotations serialize and never overwrite newer versions", async () => {
    const db = new FakeKmsDatabase();
    const boot = await bootstrapped(db);
    const org = "org-qt64-rotate";
    const v1 = await boot.signHybridForOrg(org, "payload");
    const v1Envelope = await boot.encryptForOrg(org, "secret");
    const replicaA = pgManager(db);
    const replicaB = pgManager(db);
    await Promise.all([replicaA.ready(), replicaB.ready()]);

    const rotated = await Promise.all([
      replicaA.rotateKeyForOrg(org),
      replicaB.rotateKeyForOrg(org),
    ]);
    expect(rotated.map((key) => key.keyId).sort()).toEqual([
      `qtrust-kms-org-${org}-v2`,
      `qtrust-kms-org-${org}-v3`,
    ]);
    const keys = await replicaA.listKeysForOrg(org);
    expect(keys.map((key) => key.keyId)).toEqual([
      `qtrust-kms-org-${org}-v1`,
      `qtrust-kms-org-${org}-v2`,
      `qtrust-kms-org-${org}-v3`,
    ]);
    expect(keys.find((key) => key.status === "active")?.keyId).toBe(
      `qtrust-kms-org-${org}-v3`,
    );
    expect(keys.filter((key) => key.status === "active")).toHaveLength(1);
    expect((await replicaA.signHybridForOrg(org, "after")).keyId).toBe(
      `qtrust-kms-org-${org}-v3`,
    );
    expect((await replicaB.signHybridForOrg(org, "after")).keyId).toBe(
      `qtrust-kms-org-${org}-v3`,
    );
    expect((await replicaA.verifyHybridForOrg(org, "payload", v1)).valid).toBe(true);
    expect(await replicaB.decryptEnvelope(v1Envelope)).toBe("secret");
  });

  it("reloads shared state after restart and rejects a different master", async () => {
    const db = new FakeKmsDatabase();
    const first = await bootstrapped(db);
    const org = "org-qt64-shared-restart";
    const signature = await first.signHybridForOrg(org, "before");
    const envelope = await first.encryptForOrg(org, "before-secret");
    const rotated = await first.rotateKeyForOrg(org);

    const restarted = pgManager(db);
    await restarted.ready();
    expect((await restarted.listKeysForOrg(org)).find((key) => key.status === "active")?.keyId).toBe(
      rotated.keyId,
    );
    expect((await restarted.verifyHybridForOrg(org, "before", signature)).valid).toBe(true);
    expect(await restarted.decryptEnvelope(envelope)).toBe("before-secret");
    expect((await restarted.signHybridForOrg(org, "after")).keyId).toBe(rotated.keyId);

    const wrongMaster = pgManager(db, "existing", "8".repeat(64));
    await expect(wrongMaster.ready()).rejects.toThrow();
  });

  it("imports an existing file-backed tenant state once into shared PostgreSQL custody", async () => {
    const stateDir = mkdtempSync(path.join(tmpdir(), "qtrust-kms-qt64-import-"));
    postgresDirs.push(stateDir);
    const statePath = path.join(stateDir, "kms-state.json");
    const org = "org-qt64-file-import";
    const file = fileManager(statePath, master);
    const legacySignature = await file.signHybridForOrg(org, "imported-payload");
    const legacyEnvelope = await file.encryptForOrg(org, "imported-secret");
    await file.rotateKeyForOrg(org);

    const db = new FakeKmsDatabase();
    db.organizations = 1;
    const imported = new EnterpriseKmsManager({
      env: {
        NODE_ENV: "test",
        QTRUST_KMS_MASTER_KEY: master,
        QTRUST_KMS_INIT_MODE: "existing",
        QTRUST_PG_URL: "postgres://unused",
        QTRUST_KMS_STATE_PATH: statePath,
      },
      pool: db,
    });
    await imported.ready();
    expect((await imported.listKeysForOrg(org)).map((key) => key.status)).toEqual([
      "decrypt-only",
      "active",
    ]);
    expect((await imported.verifyHybridForOrg(org, "imported-payload", legacySignature)).valid).toBe(
      true,
    );
    expect(await imported.decryptEnvelope(legacyEnvelope)).toBe("imported-secret");
    expect((await imported.signHybridForOrg(org, "after-import")).keyId).toBe(
      `qtrust-kms-org-${org}-v2`,
    );
    expect((await imported.rotateKeyForOrg(org)).keyId).toBe(`qtrust-kms-org-${org}-v3`);

    // The file is not the authority any more: a fresh replica reads only the
    // shared DB and continues at v3.
    const replica = pgManager(db);
    await replica.ready();
    expect((await replica.listKeysForOrg(org)).map((key) => key.keyId)).toEqual([
      `qtrust-kms-org-${org}-v1`,
      `qtrust-kms-org-${org}-v2`,
      `qtrust-kms-org-${org}-v3`,
    ]);
    expect((await replica.signHybridForOrg(org, "after-restart")).keyId).toBe(
      `qtrust-kms-org-${org}-v3`,
    );
  });

  it("imports a legacy v1 deterministic global state without losing old signatures", async () => {
    const stateDir = mkdtempSync(path.join(tmpdir(), "qtrust-kms-qt64-import-v1-"));
    postgresDirs.push(stateDir);
    const statePath = path.join(stateDir, "kms-state.json");
    writeFileSync(
      statePath,
      JSON.stringify({
        version: 1,
        versions: [
          {
            keyId: "qtrust-kms-v1",
            createdAt: "2026-01-01T00:00:00.000Z",
            status: "active",
          },
        ],
      }),
    );
    const legacyFile = fileManager(statePath, master, "existing");
    const signature = await legacyFile.signHybrid("global-v1");
    const envelope = await legacyFile.encryptEnvelope("global-secret");

    const db = new FakeKmsDatabase();
    db.organizations = 1;
    const imported = new EnterpriseKmsManager({
      env: {
        NODE_ENV: "test",
        QTRUST_KMS_MASTER_KEY: master,
        QTRUST_KMS_INIT_MODE: "existing",
        QTRUST_PG_URL: "postgres://unused",
        QTRUST_KMS_STATE_PATH: statePath,
      },
      pool: db,
    });
    await imported.ready();
    expect((await imported.verifyHybrid("global-v1", signature)).valid).toBe(true);
    expect(await imported.decryptEnvelope(envelope)).toBe("global-secret");
    expect((await imported.listKeys()).map((key) => key.keyId)).toEqual(["qtrust-kms-v1"]);
  });

  it("fails closed when shared state is missing for an established deployment", async () => {
    const db = new FakeKmsDatabase();
    db.organizations = 1;
    for (const mode of ["bootstrap", "existing"] as const) {
      const manager = pgManager(db, mode);
      await expect(manager.ready()).rejects.toThrow(
        /missing for an established deployment/,
      );
    }
    expect(db.state.rings.size).toBe(0);
    expect(db.state.keys.size).toBe(0);
  });

  it("requires explicit bootstrap for an empty shared deployment", async () => {
    const db = new FakeKmsDatabase();
    db.organizations = 0;
    const manager = pgManager(db, "existing");
    await expect(manager.ready()).rejects.toThrow(/QTRUST_KMS_INIT_MODE=bootstrap/);
    expect(db.state.rings.size).toBe(0);
  });

  it("fails closed when the KMS migration is not applied", async () => {
    const db = new FakeKmsDatabase();
    db.missingTables.add("kms_key_rings");
    const manager = pgManager(db, "bootstrap");
    await expect(manager.ready()).rejects.toThrow(/migration 005_kms_key_state.sql/);
  });

  it("rolls back a rotation when the PostgreSQL commit fails and retries at the next version", async () => {
    const db = new FakeKmsDatabase();
    const manager = await bootstrapped(db);
    const org = "org-qt64-failed-persist";
    const v1 = await manager.signHybridForOrg(org, "payload");

    db.failOnCommit = true;
    await expect(manager.rotateKeyForOrg(org)).rejects.toThrow(/simulated commit failure/);
    expect((await manager.listKeysForOrg(org)).map((key) => key.keyId)).toEqual([v1.keyId]);
    expect((await manager.listKeysForOrg(org))[0].status).toBe("active");
    expect((await manager.signHybridForOrg(org, "after-failure")).keyId).toBe(v1.keyId);
    expect(
      Array.from(db.state.keys.values()).filter((key) => key.ring_id === org),
    ).toHaveLength(1);
    expect(db.state.rings.get(org)?.next_version).toBe(2);
    db.failOnCommit = false;

    const v2 = await manager.rotateKeyForOrg(org);
    expect(v2.keyId).toBe(`qtrust-kms-org-${org}-v2`);
    expect((await manager.listKeysForOrg(org)).map((key) => key.status)).toEqual([
      "decrypt-only",
      "active",
    ]);
  });
});
