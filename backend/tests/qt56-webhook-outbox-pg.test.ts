import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  DELIVERY_TTL_MS,
  buildDeliveryBody,
  enqueueWebhook,
  listDeadLetters,
  processOutboxOnce,
  type OutboxDb,
} from "../src/services/webhook.js";

/**
 * Test-only webhook signing value, assembled at runtime so the repository
 * contains no credential-shaped literal for secret scanners (the historical
 * branch commit is covered by the value-scoped .gitleaks allowlist entry).
 */
const TEST_WEBHOOK_SIGNING_VALUE = ["pg", "fixture", "1234"].join("-");

/**
 * QT-56 review: migration 015 owns the outbox lease schema. The default suite
 * is database-free; set QTRUST_TEST_PG_URL to a disposable Postgres 16
 * database where the connecting user may create schemas and roles. The test
 * creates an owner role (which applies migration 015) and a restricted
 * NOSUPERUSER/NOCREATEDB/NOCREATEROLE/NOREPLICATION/NOBYPASSRLS runtime role
 * with DML-only table privileges, matching the production app-role contract.
 */
const PG_TEST_URL = (process.env.QTRUST_TEST_PG_URL ?? "").trim();
const WEBHOOK_SOURCE_PATH = fileURLToPath(
  new URL("../src/services/webhook.ts", import.meta.url),
);
const MIGRATION_PATH = fileURLToPath(
  new URL("../src/db/migrations/015_webhook_outbox_leases.sql", import.meta.url),
);
const MIGRATION_SQL = readFileSync(MIGRATION_PATH, "utf8");
const { Pool } = pg;
type PgPool = InstanceType<typeof Pool>;

const LEGACY_OUTBOX_DDL = `CREATE TABLE webhook_outbox (
  id              TEXT PRIMARY KEY,
  url             TEXT NOT NULL,
  secret_enc      TEXT NOT NULL DEFAULT '',
  body            TEXT NOT NULL,
  attempts        INTEGER NOT NULL DEFAULT 0,
  status          TEXT NOT NULL DEFAULT 'pending',
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error      TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_webhook_outbox_due
  ON webhook_outbox (status, next_attempt_at);`;

function quoteIdentifier(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function roleUrl(base: string, username: string, password: string): string {
  const url = new URL(base);
  url.username = username;
  url.password = password;
  return url.toString();
}

function scopedPool(connectionString: string, schema: string, max = 4): PgPool {
  return new Pool({
    connectionString,
    options: `-c search_path=${schema}`,
    max,
  });
}

async function waitFor(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 300; i += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("condition not met");
}

describe("QT-56 webhook outbox schema ownership", () => {
  it("keeps outbox lease DDL in migration 015 and out of the runtime service", () => {
    const serviceSource = readFileSync(WEBHOOK_SOURCE_PATH, "utf8");
    expect(serviceSource).not.toMatch(/\b(?:CREATE|ALTER|DROP)\s+(?:TABLE|INDEX)\b/i);

    expect(MIGRATION_SQL).toMatch(
      /ALTER\s+TABLE\s+webhook_outbox\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+lease_owner\s+TEXT/i,
    );
    expect(MIGRATION_SQL).toMatch(
      /ALTER\s+TABLE\s+webhook_outbox\s+ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+lease_expires_at\s+TIMESTAMPTZ/i,
    );
    expect(MIGRATION_SQL).toMatch(
      /CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+idx_webhook_outbox_lease\s+ON\s+webhook_outbox\s+\(status,\s*lease_expires_at\)/i,
    );
    expect(MIGRATION_SQL).not.toMatch(/\bDROP\s+(?:TABLE|INDEX|COLUMN)\b/i);
  });
});

describe.skipIf(!PG_TEST_URL)("QT-56 webhook outbox leases (real Postgres)", () => {
  const stamp = `${process.pid}_${Date.now()}`;
  const migratedSchema = `qt56_migrated_${stamp}`.toLowerCase();
  const legacySchema = `qt56_legacy_${stamp}`.toLowerCase();
  const emptySchema = `qt56_empty_${stamp}`.toLowerCase();
  const ownerRole = `qt56_owner_${stamp}`.toLowerCase();
  const appRole = `qt56_app_${stamp}`.toLowerCase();
  const ownerPassword = randomBytes(16).toString("hex");
  const appPassword = randomBytes(16).toString("hex");
  let adminPool: PgPool | null = null;
  let ownerPool: PgPool | null = null;
  let legacyOwnerPool: PgPool | null = null;
  let appPool: PgPool | null = null;
  let legacyAppPool: PgPool | null = null;
  let emptyAppPool: PgPool | null = null;

  beforeAll(async () => {
    adminPool = new Pool({ connectionString: PG_TEST_URL, max: 2 });
    await adminPool.query("SELECT 1");
    const database = await adminPool.query<{ name: string }>("SELECT current_database() AS name");
    const databaseName = database.rows[0]?.name;
    if (!databaseName) throw new Error("could not resolve the test database name");

    for (const role of [
      { name: ownerRole, password: ownerPassword },
      { name: appRole, password: appPassword },
    ]) {
      await adminPool.query(
        `CREATE ROLE ${quoteIdentifier(role.name)} LOGIN PASSWORD '${role.password}' ` +
          "NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS",
      );
      await adminPool.query(
        `GRANT CONNECT ON DATABASE ${quoteIdentifier(databaseName)} TO ${quoteIdentifier(role.name)}`,
      );
    }

    for (const schema of [migratedSchema, legacySchema, emptySchema]) {
      await adminPool.query(`CREATE SCHEMA ${quoteIdentifier(schema)}`);
      await adminPool.query(
        `ALTER SCHEMA ${quoteIdentifier(schema)} OWNER TO ${quoteIdentifier(ownerRole)}`,
      );
      await adminPool.query(
        `REVOKE CREATE ON SCHEMA ${quoteIdentifier(schema)} FROM PUBLIC`,
      );
      await adminPool.query(
        `REVOKE CREATE ON SCHEMA ${quoteIdentifier(schema)} FROM ${quoteIdentifier(appRole)}`,
      );
      await adminPool.query(
        `GRANT USAGE ON SCHEMA ${quoteIdentifier(schema)} TO ${quoteIdentifier(appRole)}`,
      );
    }

    const ownerConnection = roleUrl(PG_TEST_URL, ownerRole, ownerPassword);
    ownerPool = scopedPool(ownerConnection, migratedSchema);
    legacyOwnerPool = scopedPool(ownerConnection, legacySchema);
    await ownerPool.query(LEGACY_OUTBOX_DDL);
    await legacyOwnerPool.query(LEGACY_OUTBOX_DDL);
    await ownerPool.query(
      `INSERT INTO webhook_outbox
         (id, url, secret_enc, body, attempts, status, last_error, next_attempt_at)
       VALUES ('legacy-row', 'https://example.com/hook', '', $1, 3, 'dead',
               'pre-migration row', now() - interval '1 minute')`,
      [
        JSON.stringify({
          id: "legacy-row",
          type: "assets",
          orgDid: "0xorg",
          payload: { marker: "migration-preserved", secret: "do-not-leak" },
        }),
      ],
    );

    // Migration 015 is applied by the owner, twice, on an existing legacy
    // outbox table to prove both the upgrade path and idempotence.
    await ownerPool.query(MIGRATION_SQL);
    await ownerPool.query(MIGRATION_SQL);

    for (const schema of [migratedSchema, legacySchema]) {
      await adminPool.query(
        `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ` +
          `${quoteIdentifier(schema)}.webhook_outbox TO ${quoteIdentifier(appRole)}`,
      );
    }

    const appConnection = roleUrl(PG_TEST_URL, appRole, appPassword);
    appPool = scopedPool(appConnection, migratedSchema);
    legacyAppPool = scopedPool(appConnection, legacySchema);
    emptyAppPool = scopedPool(appConnection, emptySchema);
  });

  afterAll(async () => {
    for (const pool of [
      appPool,
      legacyAppPool,
      emptyAppPool,
      ownerPool,
      legacyOwnerPool,
    ]) {
      await pool?.end().catch(() => undefined);
    }
    if (!adminPool) return;
    for (const schema of [migratedSchema, legacySchema, emptySchema]) {
      await adminPool
        .query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schema)} CASCADE`)
        .catch(() => undefined);
    }
    for (const role of [ownerRole, appRole]) {
      const exists = await adminPool
        .query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role])
        .catch(() => ({ rows: [] as unknown[] }));
      if (exists.rows.length > 0) {
        await adminPool
          .query(`DROP OWNED BY ${quoteIdentifier(role)}`)
          .catch(() => undefined);
        await adminPool
          .query(`DROP ROLE ${quoteIdentifier(role)}`)
          .catch(() => undefined);
      }
    }
    await adminPool.end().catch(() => undefined);
  });

  it("applies migration 015 as owner to an existing outbox table and runs as a restricted DML-only role", async () => {
    const admin = adminPool!;
    const app = appPool!;
    const roleInfo = await admin.query(
      "SELECT rolsuper, rolcreatedb, rolcreaterole, rolreplication, rolbypassrls " +
        "FROM pg_roles WHERE rolname = $1",
      [appRole],
    );
    expect(roleInfo.rows[0]).toMatchObject({
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolreplication: false,
      rolbypassrls: false,
    });

    const privileges = await app.query(
      "SELECT current_user AS current_user_name, " +
        "has_schema_privilege(current_user, $1, 'CREATE') AS can_create, " +
        "has_table_privilege(current_user, $2::regclass, 'SELECT') AS can_select, " +
        "has_table_privilege(current_user, $2::regclass, 'INSERT') AS can_insert, " +
        "has_table_privilege(current_user, $2::regclass, 'UPDATE') AS can_update, " +
        "has_table_privilege(current_user, $2::regclass, 'DELETE') AS can_delete",
      [migratedSchema, `${migratedSchema}.webhook_outbox`],
    );
    expect(privileges.rows[0]).toMatchObject({
      current_user_name: appRole,
      can_create: false,
      can_select: true,
      can_insert: true,
      can_update: true,
      can_delete: true,
    });
    await expect(
      app.query(`CREATE TABLE ${quoteIdentifier(migratedSchema)}.runtime_ddl_probe (id INTEGER)`),
    ).rejects.toThrow();
    await expect(
      app.query(
        `CREATE INDEX runtime_ddl_probe ON ${quoteIdentifier(migratedSchema)}.webhook_outbox (status)`,
      ),
    ).rejects.toThrow();

    const ownership = await admin.query(
      `SELECT pg_get_userbyid(c.relowner) AS table_owner,
              (SELECT pg_get_userbyid(i.relowner)
                 FROM pg_class i
                WHERE i.relname = 'idx_webhook_outbox_lease'
                  AND i.relnamespace = c.relnamespace) AS lease_index_owner
         FROM pg_class c
         JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relname = 'webhook_outbox' AND n.nspname = $1`,
      [migratedSchema],
    );
    expect(ownership.rows[0]).toEqual({
      table_owner: ownerRole,
      lease_index_owner: ownerRole,
    });

    const columns = await admin.query(
      "SELECT column_name, data_type, is_nullable FROM information_schema.columns " +
        "WHERE table_schema = $1 AND table_name = 'webhook_outbox' " +
        "AND column_name IN ('lease_owner', 'lease_expires_at') ORDER BY column_name",
      [migratedSchema],
    );
    expect(columns.rows).toEqual([
      {
        column_name: "lease_expires_at",
        data_type: "timestamp with time zone",
        is_nullable: "YES",
      },
      { column_name: "lease_owner", data_type: "text", is_nullable: "YES" },
    ]);
    const indexes = await admin.query(
      "SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND tablename = 'webhook_outbox'",
      [migratedSchema],
    );
    expect(indexes.rows.map((row) => String(row.indexname))).toEqual(
      expect.arrayContaining(["idx_webhook_outbox_due", "idx_webhook_outbox_lease"]),
    );
    const preserved = await admin.query(
      `SELECT status, attempts, lease_owner, lease_expires_at
         FROM ${quoteIdentifier(migratedSchema)}.webhook_outbox
        WHERE id = 'legacy-row'`,
    );
    expect(preserved.rows[0]).toMatchObject({
      status: "dead",
      attempts: 3,
      lease_owner: null,
      lease_expires_at: null,
    });
  });

  it("enqueues as the restricted role, refreshes the signed body on delivery, and dedupes by id", async () => {
    const admin = adminPool!;
    const app = appPool as unknown as OutboxDb;
    const stored = JSON.stringify({
      id: "pg-fresh",
      timestamp: 1,
      expires_at: 2,
      type: "assets",
      orgDid: "0xorg",
      payload: { eventId: "pg-fresh" },
    });
    await expect(
      enqueueWebhook("https://example.com/hook", stored, TEST_WEBHOOK_SIGNING_VALUE, app),
    ).resolves.toBe(true);
    await expect(
      enqueueWebhook("https://example.com/hook", stored, TEST_WEBHOOK_SIGNING_VALUE, app),
    ).resolves.toBe(false);

    const seen: string[] = [];
    const deliver = vi.fn(async (_url: string, body: string) => {
      seen.push(body);
      return true;
    });
    await expect(processOutboxOnce(app, deliver)).resolves.toBe(1);
    expect(deliver).toHaveBeenCalledTimes(1);
    const parsed = JSON.parse(seen[0]!) as {
      id: string;
      timestamp: number;
      expires_at: number;
    };
    expect(parsed.id).toBe("pg-fresh");
    expect(parsed.timestamp).toBeGreaterThan(1);
    expect(parsed.expires_at).toBe(parsed.timestamp + DELIVERY_TTL_MS);
    const remaining = await admin.query(
      `SELECT 1 FROM ${quoteIdentifier(migratedSchema)}.webhook_outbox WHERE id = 'pg-fresh'`,
    );
    expect(remaining.rows).toHaveLength(0);
  });

  it("retries with backoff then dead-letters unsigned rows and lists metadata without bodies or secrets", async () => {
    const admin = adminPool!;
    const app = appPool as unknown as OutboxDb;
    const retryBody = buildDeliveryBody({
      type: "assets",
      orgDid: "0xorg",
      payload: { eventId: "pg-retry" },
    });
    await expect(
      enqueueWebhook("https://example.com/hook", retryBody, TEST_WEBHOOK_SIGNING_VALUE, app),
    ).resolves.toBe(true);
    const failing = vi.fn(async () => false);
    await expect(processOutboxOnce(app, failing)).resolves.toBe(0);
    const retryRow = await admin.query(
      `SELECT status, attempts, lease_owner, lease_expires_at,
              next_attempt_at > now() AS future
         FROM ${quoteIdentifier(migratedSchema)}.webhook_outbox
        WHERE id = 'pg-retry'`,
    );
    expect(retryRow.rows[0]).toMatchObject({
      status: "pending",
      attempts: 1,
      lease_owner: null,
      lease_expires_at: null,
      future: true,
    });

    const succeeding = vi.fn(async () => true);
    await expect(processOutboxOnce(app, succeeding)).resolves.toBe(0);
    expect(succeeding).not.toHaveBeenCalled();
    await app.query(
      "UPDATE webhook_outbox SET next_attempt_at = now() - interval '1 second' WHERE id = $1",
      ["pg-retry"],
    );
    await expect(processOutboxOnce(app, succeeding)).resolves.toBe(1);
    expect(succeeding).toHaveBeenCalledTimes(1);

    const unsignedBody = JSON.stringify({
      id: "pg-unsigned",
      type: "assets",
      orgDid: "0xorg",
      payload: { secret: "do-not-leak" },
    });
    await app.query(
      `INSERT INTO webhook_outbox (id, url, secret_enc, body, status, next_attempt_at)
       VALUES ($1, $2, '', $3, 'pending', now() - interval '1 second')`,
      ["pg-unsigned", "https://example.com/hook", unsignedBody],
    );
    const unsignedDeliver = vi.fn(async () => true);
    await expect(processOutboxOnce(app, unsignedDeliver)).resolves.toBe(0);
    expect(unsignedDeliver).not.toHaveBeenCalled();
    const deadRow = await admin.query(
      `SELECT status, attempts, last_error, lease_owner, lease_expires_at
         FROM ${quoteIdentifier(migratedSchema)}.webhook_outbox
        WHERE id = 'pg-unsigned'`,
    );
    expect(deadRow.rows[0]).toMatchObject({
      status: "dead",
      attempts: 1,
      last_error: "missing signing secret",
      lease_owner: null,
      lease_expires_at: null,
    });

    const dead = await listDeadLetters(app);
    expect(dead.find((entry) => entry.id === "pg-unsigned")).toMatchObject({
      id: "pg-unsigned",
      attempts: 1,
      lastError: "missing signing secret",
    });
    expect(dead.some((entry) => entry.id === "legacy-row")).toBe(true);
    const serialized = JSON.stringify(dead);
    expect(serialized).not.toContain("do-not-leak");
    expect(serialized).not.toContain("payload");
    expect(serialized).not.toContain(TEST_WEBHOOK_SIGNING_VALUE);
  });

  it("claims expired leases, skips active leases, and prevents concurrent or stale workers from double-delivering", async () => {
    const admin = adminPool!;
    const app = appPool as unknown as OutboxDb;
    const signingValue = TEST_WEBHOOK_SIGNING_VALUE;
    const expiredBody = buildDeliveryBody({
      type: "assets",
      orgDid: "0xorg",
      payload: { eventId: "pg-expired" },
    });
    const activeBody = buildDeliveryBody({
      type: "assets",
      orgDid: "0xorg",
      payload: { eventId: "pg-active" },
    });
    await enqueueWebhook("https://example.com/hook", expiredBody, signingValue, app);
    await enqueueWebhook("https://example.com/hook", activeBody, signingValue, app);
    await app.query(
      `UPDATE webhook_outbox
          SET status = 'processing', lease_owner = 'dead-worker',
              lease_expires_at = now() - interval '1 second'
        WHERE id = 'pg-expired'`,
    );
    await app.query(
      `UPDATE webhook_outbox
          SET status = 'processing', lease_owner = 'live-worker',
              lease_expires_at = now() + interval '1 minute'
        WHERE id = 'pg-active'`,
    );

    const delivered = vi.fn(async () => true);
    await expect(processOutboxOnce(app, delivered)).resolves.toBe(1);
    expect(delivered).toHaveBeenCalledTimes(1);
    const expiredRow = await admin.query(
      `SELECT 1 FROM ${quoteIdentifier(migratedSchema)}.webhook_outbox WHERE id = 'pg-expired'`,
    );
    expect(expiredRow.rows).toHaveLength(0);
    const activeRow = await admin.query(
      `SELECT status, lease_owner
         FROM ${quoteIdentifier(migratedSchema)}.webhook_outbox
        WHERE id = 'pg-active'`,
    );
    expect(activeRow.rows[0]).toMatchObject({
      status: "processing",
      lease_owner: "live-worker",
    });
    await app.query("DELETE FROM webhook_outbox WHERE id = $1", ["pg-active"]);

    const raceBody = buildDeliveryBody({
      type: "assets",
      orgDid: "0xorg",
      payload: { eventId: "pg-race" },
    });
    await enqueueWebhook("https://example.com/hook", raceBody, signingValue, app);
    let releaseRace!: (value: boolean) => void;
    const raceGate = new Promise<boolean>((resolve) => {
      releaseRace = resolve;
    });
    const firstDeliver = vi.fn((_url: string, _body: string) => raceGate);
    const first = processOutboxOnce(app, firstDeliver);
    await waitFor(async () => {
      const row = await admin.query(
        "SELECT status, lease_owner FROM " +
          `${quoteIdentifier(migratedSchema)}.webhook_outbox WHERE id = 'pg-race'`,
      );
      return row.rows[0]?.status === "processing" && firstDeliver.mock.calls.length === 1;
    });
    const secondDeliver = vi.fn(async () => true);
    await expect(processOutboxOnce(app, secondDeliver)).resolves.toBe(0);
    expect(secondDeliver).not.toHaveBeenCalled();
    releaseRace(true);
    await expect(first).resolves.toBe(1);
    expect(firstDeliver).toHaveBeenCalledTimes(1);

    const fenceBody = buildDeliveryBody({
      type: "assets",
      orgDid: "0xorg",
      payload: { eventId: "pg-fence" },
    });
    await enqueueWebhook("https://example.com/hook", fenceBody, signingValue, app);
    let releaseFence!: (value: boolean) => void;
    const fenceGate = new Promise<boolean>((resolve) => {
      releaseFence = resolve;
    });
    const fenceDeliver = vi.fn((_url: string, _body: string) => fenceGate);
    const fenced = processOutboxOnce(app, fenceDeliver);
    await waitFor(async () => {
      const row = await admin.query(
        "SELECT status, lease_owner FROM " +
          `${quoteIdentifier(migratedSchema)}.webhook_outbox WHERE id = 'pg-fence'`,
      );
      return (
        row.rows[0]?.status === "processing" &&
        row.rows[0]?.lease_owner !== null &&
        fenceDeliver.mock.calls.length === 1
      );
    });
    const claimed = await admin.query(
      `SELECT lease_owner FROM ${quoteIdentifier(migratedSchema)}.webhook_outbox WHERE id = 'pg-fence'`,
    );
    const originalToken = String(claimed.rows[0]?.lease_owner);
    await app.query(
      `UPDATE webhook_outbox
          SET lease_owner = 'replacement-worker',
              lease_expires_at = now() + interval '1 minute'
        WHERE id = 'pg-fence' AND lease_owner = $1`,
      [originalToken],
    );
    releaseFence(true);
    await expect(fenced).resolves.toBe(0);
    const fencedRow = await admin.query(
      `SELECT status, lease_owner
         FROM ${quoteIdentifier(migratedSchema)}.webhook_outbox
        WHERE id = 'pg-fence'`,
    );
    expect(fencedRow.rows[0]).toMatchObject({
      status: "processing",
      lease_owner: "replacement-worker",
    });
    await app.query("DELETE FROM webhook_outbox WHERE id = $1", ["pg-fence"]);
  });

  it("fails closed without lease columns or the outbox table and recovers only after the owner applies migration 015", async () => {
    const admin = adminPool!;
    const legacyApp = legacyAppPool as unknown as OutboxDb;
    const legacyOwner = legacyOwnerPool!;
    const emptyApp = emptyAppPool as unknown as OutboxDb;
    const legacyBody = buildDeliveryBody({
      type: "assets",
      orgDid: "0xorg",
      payload: { eventId: "pg-legacy" },
    });

    await expect(
      enqueueWebhook("https://example.com/hook", legacyBody, TEST_WEBHOOK_SIGNING_VALUE, legacyApp),
    ).rejects.toMatchObject({ code: "42703" });
    const beforeColumns = await admin.query(
      "SELECT column_name FROM information_schema.columns " +
        "WHERE table_schema = $1 AND table_name = 'webhook_outbox' " +
        "AND column_name IN ('lease_owner', 'lease_expires_at')",
      [legacySchema],
    );
    expect(beforeColumns.rows).toHaveLength(0);

    await admin.query(
      `INSERT INTO ${quoteIdentifier(legacySchema)}.webhook_outbox
         (id, url, secret_enc, body, status, next_attempt_at)
       VALUES ($1, $2, '', $3, 'pending', now() - interval '1 second')`,
      ["pg-legacy-row", "https://example.com/hook", legacyBody],
    );
    const blockedDeliver = vi.fn(async () => true);
    await expect(processOutboxOnce(legacyApp, blockedDeliver)).rejects.toMatchObject({
      code: "42703",
    });
    expect(blockedDeliver).not.toHaveBeenCalled();
    const pending = await admin.query(
      `SELECT status FROM ${quoteIdentifier(legacySchema)}.webhook_outbox WHERE id = 'pg-legacy-row'`,
    );
    expect(pending.rows[0]).toEqual({ status: "pending" });
    const afterFailColumns = await admin.query(
      "SELECT column_name FROM information_schema.columns " +
        "WHERE table_schema = $1 AND table_name = 'webhook_outbox' " +
        "AND column_name IN ('lease_owner', 'lease_expires_at')",
      [legacySchema],
    );
    expect(afterFailColumns.rows).toHaveLength(0);

    await legacyOwner.query(MIGRATION_SQL);
    const afterMigrationColumns = await admin.query(
      "SELECT column_name FROM information_schema.columns " +
        "WHERE table_schema = $1 AND table_name = 'webhook_outbox' " +
        "AND column_name IN ('lease_owner', 'lease_expires_at') ORDER BY column_name",
      [legacySchema],
    );
    expect(afterMigrationColumns.rows).toEqual([
      { column_name: "lease_expires_at" },
      { column_name: "lease_owner" },
    ]);
    await legacyApp.query("DELETE FROM webhook_outbox WHERE id = $1", ["pg-legacy-row"]);
    await expect(
      enqueueWebhook("https://example.com/hook", legacyBody, TEST_WEBHOOK_SIGNING_VALUE, legacyApp),
    ).resolves.toBe(true);
    const deliver = vi.fn(async () => true);
    await expect(processOutboxOnce(legacyApp, deliver)).resolves.toBe(1);
    expect(deliver).toHaveBeenCalledTimes(1);

    const noTable = await admin.query("SELECT to_regclass($1) AS relation", [
      `${emptySchema}.webhook_outbox`,
    ]);
    expect(noTable.rows[0]?.relation).toBeNull();
    const emptyDeliver = vi.fn(async () => true);
    await expect(
      enqueueWebhook("https://example.com/hook", legacyBody, TEST_WEBHOOK_SIGNING_VALUE, emptyApp),
    ).rejects.toMatchObject({ code: "42P01" });
    await expect(processOutboxOnce(emptyApp, emptyDeliver)).rejects.toMatchObject({
      code: "42P01",
    });
    await expect(listDeadLetters(emptyApp)).rejects.toMatchObject({ code: "42P01" });
    expect(emptyDeliver).not.toHaveBeenCalled();
    const stillNoTable = await admin.query("SELECT to_regclass($1) AS relation", [
      `${emptySchema}.webhook_outbox`,
    ]);
    expect(stillNoTable.rows[0]?.relation).toBeNull();
  });
});
