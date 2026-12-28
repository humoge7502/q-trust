import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { EnterpriseKmsManager } from "../src/services/kms-provider.js";

const { Pool } = pg;

/**
 * QT-64 shared KMS custody against a real PostgreSQL server.
 *
 * Skipped unless QTRUST_TEST_PG_URL points at a disposable database (the
 * repo's evidence-store/scan-history integration tests use the same switch).
 * Each test boots the global ring, then uses independent manager instances
 * (independent pg pools) to exercise replica concurrency and restart.
 */

const PG_TEST_URL = process.env.QTRUST_TEST_PG_URL ?? "";
const MASTER = "7".repeat(64);

describe.skipIf(!PG_TEST_URL)("QT-64 KMS custody (PostgreSQL integration)", () => {
  let admin: InstanceType<typeof Pool>;
  const managers: EnterpriseKmsManager[] = [];

  function replica(
    initMode: "bootstrap" | "existing",
    master: string = MASTER,
  ): EnterpriseKmsManager {
    const manager = new EnterpriseKmsManager({
      env: {
        NODE_ENV: "test",
        QTRUST_KMS_MASTER_KEY: master,
        QTRUST_PG_URL: PG_TEST_URL,
        QTRUST_KMS_INIT_MODE: initMode,
      },
    });
    managers.push(manager);
    return manager;
  }

  async function closeReplica(manager: EnterpriseKmsManager): Promise<void> {
    const index = managers.indexOf(manager);
    if (index >= 0) managers.splice(index, 1);
    await manager.close();
  }

  async function closeAllReplicas(): Promise<void> {
    for (const manager of managers.splice(0)) {
      await manager.close();
    }
  }

  beforeAll(async () => {
    admin = new Pool({ connectionString: PG_TEST_URL, max: 2 });
    // Minimal stand-in for the organizations table migration 002 creates;
    // the KMS store only checks whether it is non-empty on an empty database.
    await admin.query(`
      CREATE TABLE IF NOT EXISTS organizations (
        id TEXT PRIMARY KEY,
        slug TEXT UNIQUE NOT NULL,
        name TEXT NOT NULL,
        plan_tier TEXT NOT NULL DEFAULT 'free',
        status TEXT NOT NULL DEFAULT 'active',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    const migration = readFileSync(
      new URL("../src/db/migrations/006_kms_key_state.sql", import.meta.url),
      "utf8",
    );
    // Apply twice: migration 006 is idempotent and is the actual DDL the app
    // relies on (runtime code performs no DDL).
    await admin.query(migration);
    await admin.query(migration);
  });

  beforeEach(async () => {
    await closeAllReplicas();
    await admin.query("TRUNCATE TABLE kms_key_versions, kms_key_rings");
  });

  afterEach(async () => {
    await closeAllReplicas();
  });

  afterAll(async () => {
    await closeAllReplicas();
    await admin.end();
  });

  it("applies migration 006 with its tables and uniqueness constraints", async () => {
    const tables = await admin.query(
      `SELECT to_regclass('public.kms_key_rings') AS rings,
              to_regclass('public.kms_key_versions') AS versions`,
    );
    expect(tables.rows[0]).toEqual({
      rings: "kms_key_rings",
      versions: "kms_key_versions",
    });
    const indexes = await admin.query(
      `SELECT indexname FROM pg_indexes
       WHERE schemaname = 'public' AND tablename = 'kms_key_versions'`,
    );
    expect(indexes.rows.map((row) => row.indexname)).toEqual(
      expect.arrayContaining([
        "kms_key_versions_ring_version_key",
        "uq_kms_key_versions_one_active",
      ]),
    );
  });

  it("two independent pools concurrently allocate one key version for the same ring", async () => {
    const boot = replica("bootstrap");
    await boot.ready();
    const org = `org-pg-alloc-${Date.now()}-${process.pid}`;
    const replicaA = replica("existing");
    const replicaB = replica("existing");
    await Promise.all([replicaA.ready(), replicaB.ready()]);

    const [signatureA, signatureB] = await Promise.all([
      replicaA.signHybridForOrg(org, "same-payload"),
      replicaB.signHybridForOrg(org, "same-payload"),
    ]);
    expect(signatureA.keyId).toBe(`qtrust-kms-org-${org}-v1`);
    expect(signatureB.keyId).toBe(signatureA.keyId);
    expect(signatureB.ed25519PublicKeyHex).toBe(signatureA.ed25519PublicKeyHex);
    expect(signatureB.mlDsa65PublicKeyHex).toBe(signatureA.mlDsa65PublicKeyHex);

    const rows = await admin.query(
      `SELECT key_id, version, status FROM kms_key_versions
       WHERE ring_id = $1 ORDER BY version`,
      [org],
    );
    expect(rows.rows).toEqual([
      { key_id: signatureA.keyId, version: 1, status: "active" },
    ]);
    const ring = await admin.query(
      "SELECT active_key_id, next_version FROM kms_key_rings WHERE ring_id = $1",
      [org],
    );
    expect(ring.rows[0]).toMatchObject({
      active_key_id: signatureA.keyId,
      next_version: 2,
    });
    expect((await replicaB.verifyHybridForOrg(org, "same-payload", signatureA)).valid).toBe(
      true,
    );
  });

  it("two independent pools concurrently rotate to distinct sequential versions", async () => {
    const boot = replica("bootstrap");
    await boot.ready();
    const org = `org-pg-rotate-${Date.now()}-${process.pid}`;
    const v1 = await boot.signHybridForOrg(org, "payload");
    const envelope = await boot.encryptForOrg(org, "secret");
    const replicaA = replica("existing");
    const replicaB = replica("existing");
    await Promise.all([replicaA.ready(), replicaB.ready()]);

    const rotated = await Promise.all([
      replicaA.rotateKeyForOrg(org),
      replicaB.rotateKeyForOrg(org),
    ]);
    expect(rotated.map((key) => key.keyId).sort()).toEqual([
      `qtrust-kms-org-${org}-v2`,
      `qtrust-kms-org-${org}-v3`,
    ]);

    const rows = await admin.query(
      `SELECT version, status FROM kms_key_versions
       WHERE ring_id = $1 ORDER BY version`,
      [org],
    );
    expect(rows.rows).toEqual([
      { version: 1, status: "decrypt-only" },
      { version: 2, status: "decrypt-only" },
      { version: 3, status: "active" },
    ]);
    const activeCount = await admin.query(
      `SELECT COUNT(*)::int AS count FROM kms_key_versions
       WHERE ring_id = $1 AND status = 'active'`,
      [org],
    );
    expect(activeCount.rows[0]).toEqual({ count: 1 });
    const ring = await admin.query(
      "SELECT active_key_id, next_version FROM kms_key_rings WHERE ring_id = $1",
      [org],
    );
    expect(ring.rows[0]).toMatchObject({
      active_key_id: `qtrust-kms-org-${org}-v3`,
      next_version: 4,
    });

    expect((await replicaA.signHybridForOrg(org, "after")).keyId).toBe(
      `qtrust-kms-org-${org}-v3`,
    );
    expect((await replicaB.signHybridForOrg(org, "after")).keyId).toBe(
      `qtrust-kms-org-${org}-v3`,
    );
    expect((await replicaA.verifyHybridForOrg(org, "payload", v1)).valid).toBe(true);
    expect(await replicaB.decryptEnvelope(envelope)).toBe("secret");
  });

  it("rolls back a failed PostgreSQL rotation and keeps the prior active pointer", async () => {
    const boot = replica("bootstrap");
    await boot.ready();
    const org = `org-pg-fail-${Date.now()}-${process.pid}`;
    const v1 = await boot.signHybridForOrg(org, "payload");
    const replicaA = replica("existing");
    await replicaA.ready();

    const functionName = `kms_fail_${process.pid}`;
    const triggerName = `kms_fail_trigger_${process.pid}`;
    await admin.query(`DROP TRIGGER IF EXISTS ${triggerName} ON kms_key_versions`);
    await admin.query(`
      CREATE OR REPLACE FUNCTION ${functionName}() RETURNS trigger AS $$
      BEGIN
        IF NEW.ring_id = '${org}' AND NEW.version >= 2 THEN
          RAISE EXCEPTION 'simulated KMS persistence failure';
        END IF;
        RETURN NEW;
      END;
      $$ LANGUAGE plpgsql
    `);
    await admin.query(
      `CREATE TRIGGER ${triggerName} BEFORE INSERT ON kms_key_versions
       FOR EACH ROW EXECUTE FUNCTION ${functionName}()`,
    );
    try {
      await expect(replicaA.rotateKeyForOrg(org)).rejects.toThrow(
        /simulated KMS persistence failure/,
      );
      const rows = await admin.query(
        `SELECT version, status FROM kms_key_versions
         WHERE ring_id = $1 ORDER BY version`,
        [org],
      );
      expect(rows.rows).toEqual([{ version: 1, status: "active" }]);
      const ring = await admin.query(
        "SELECT active_key_id, next_version FROM kms_key_rings WHERE ring_id = $1",
        [org],
      );
      expect(ring.rows[0]).toMatchObject({
        active_key_id: v1.keyId,
        next_version: 2,
      });
      expect((await replicaA.signHybridForOrg(org, "after-failure")).keyId).toBe(v1.keyId);
    } finally {
      await admin.query(`DROP TRIGGER IF EXISTS ${triggerName} ON kms_key_versions`);
      await admin.query(`DROP FUNCTION IF EXISTS ${functionName}()`);
    }

    const v2 = await replicaA.rotateKeyForOrg(org);
    expect(v2.keyId).toBe(`qtrust-kms-org-${org}-v2`);
    const rowsAfterRetry = await admin.query(
      `SELECT version, status FROM kms_key_versions
       WHERE ring_id = $1 ORDER BY version`,
      [org],
    );
    expect(rowsAfterRetry.rows).toEqual([
      { version: 1, status: "decrypt-only" },
      { version: 2, status: "active" },
    ]);
  });

  it("a new pool/restart reads the same persisted state and rejects a different master", async () => {
    const first = replica("bootstrap");
    await first.ready();
    const org = `org-pg-restart-${Date.now()}-${process.pid}`;
    const signature = await first.signHybridForOrg(org, "before");
    const envelope = await first.encryptForOrg(org, "before-secret");
    const rotated = await first.rotateKeyForOrg(org);
    await closeReplica(first);

    const restarted = replica("existing");
    await restarted.ready();
    const keys = await restarted.listKeysForOrg(org);
    expect(keys.find((key) => key.status === "active")?.keyId).toBe(rotated.keyId);
    expect((await restarted.verifyHybridForOrg(org, "before", signature)).valid).toBe(true);
    expect(await restarted.decryptEnvelope(envelope)).toBe("before-secret");
    expect((await restarted.signHybridForOrg(org, "after")).keyId).toBe(rotated.keyId);

    const wrongMaster = replica("existing", "8".repeat(64));
    await expect(wrongMaster.ready()).rejects.toThrow();
  });
});
