import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import pg from "pg";
import {
  createSecurityEventSink,
  createSecurityEventStore,
  type SecurityEventRecord,
  type SecurityEventStoreOptions,
} from "../src/services/security-events.js";

/**
 * QT-91 review: exercise the durable security-event sink against a real
 * Postgres instance. Gated on QTRUST_TEST_PG_URL so the default unit suite
 * stays database-free; run with a disposable database in CI/local validation.
 *
 * QTRUST_TEST_PG_URL is the owner/admin connection used only to create test
 * schemas and apply migration 008. QTRUST_TEST_PG_APP_URL is an optional
 * restricted runtime role (no schema CREATE); when provided, the store runs as
 * that role. The production migration runner uses the owner URL while the API
 * runtime uses the restricted role.
 */
const PG_TEST_URL = (process.env.QTRUST_TEST_PG_URL ?? "").trim();
const PG_APP_URL = (process.env.QTRUST_TEST_PG_APP_URL ?? "").trim() || PG_TEST_URL;
const MIGRATION_SQL = readFileSync(
  new URL("../src/db/migrations/008_security_events.sql", import.meta.url),
  "utf8",
);
const { Pool } = pg;

let adminPool: pg.Pool | null = null;
let appRoleName: string | null | undefined;
const schemas: string[] = [];
let schemaCounter = 0;

function quoteIdentifier(value: string): string {
  return `"${value.replace(/"/g, '""')}"`;
}

function nextSchema(label: string): string {
  schemaCounter += 1;
  return `qt91_${label}_${process.pid}_${Date.now()}_${schemaCounter}`.toLowerCase();
}

function scopedConnectionString(connectionString: string, schema: string): string {
  const url = new URL(connectionString);
  const existing = url.searchParams.get("options");
  const option = `-c search_path=${schema}`;
  url.searchParams.set("options", existing ? `${existing} ${option}` : option);
  return url.toString();
}

function storeFor(schema: string, options: SecurityEventStoreOptions = {}) {
  return createSecurityEventStore(
    scopedConnectionString(PG_APP_URL, schema),
    "security_events",
    options,
  );
}

async function resolveAppRole(admin: pg.Pool): Promise<string | null> {
  if (PG_APP_URL === PG_TEST_URL) return null;
  if (appRoleName !== undefined) return appRoleName;
  const app = new Pool({ connectionString: PG_APP_URL, max: 1 });
  try {
    const { rows } = await app.query<{ current_user: string }>("SELECT current_user");
    appRoleName = rows[0]?.current_user ?? null;
    if (!appRoleName) throw new Error("could not determine the restricted app role");
    return appRoleName;
  } finally {
    await app.end();
  }
}

async function grantSchemaUsage(admin: pg.Pool, schema: string): Promise<void> {
  const role = await resolveAppRole(admin);
  if (!role) return;
  await admin.query(`GRANT USAGE ON SCHEMA ${quoteIdentifier(schema)} TO ${quoteIdentifier(role)}`);
}

async function grantTableDml(admin: pg.Pool, schema: string): Promise<void> {
  const role = await resolveAppRole(admin);
  if (!role) return;
  await admin.query(
    `GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE ` +
      `${quoteIdentifier(schema)}.${quoteIdentifier("security_events")} TO ${quoteIdentifier(role)}`,
  );
}

async function applyMigration(schema: string): Promise<void> {
  const pool = new Pool({
    connectionString: PG_TEST_URL,
    options: `-c search_path=${schema}`,
    max: 1,
  });
  try {
    await pool.query(MIGRATION_SQL);
  } finally {
    await pool.end();
  }
}

async function prepareSchema(admin: pg.Pool, label: string): Promise<string> {
  const schema = nextSchema(label);
  await admin.query(`CREATE SCHEMA ${quoteIdentifier(schema)}`);
  schemas.push(schema);
  await grantSchemaUsage(admin, schema);
  await applyMigration(schema);
  await grantTableDml(admin, schema);
  return schema;
}

const record = (id: string, over: Partial<SecurityEventRecord> = {}): SecurityEventRecord => ({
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
  ...over,
});

beforeAll(async () => {
  if (!PG_TEST_URL) return;
  adminPool = new Pool({ connectionString: PG_TEST_URL, max: 4 });
  await adminPool.query("SELECT 1");
});

afterAll(async () => {
  if (adminPool) {
    for (const schema of schemas) {
      await adminPool
        .query(`DROP SCHEMA IF EXISTS ${quoteIdentifier(schema)} CASCADE`)
        .then(
          () => undefined,
          () => undefined,
        );
    }
    await adminPool.end();
  }
});

describe.skipIf(!PG_TEST_URL)("QT-91 security events (real Postgres)", () => {
  it("persists events via migration 008 and reopens a fresh pool after close", async () => {
    const schema = await prepareSchema(adminPool!, "persist");
    const store = storeFor(schema);
    expect(store.mode).toBe("postgres");
    try {
      await store.append(
        record("pg-a", { timestamp: "2026-01-01T00:00:00.000Z", org: "did:qtrust:org:acme" }),
      );
      await store.append(record("pg-b", { timestamp: "2026-01-01T00:01:00.000Z" }));

      expect(await store.count()).toBe(2);
      const listed = await store.list();
      expect(listed.map((e) => e.id)).toEqual(["pg-a", "pg-b"]);
      expect(listed[0]?.org).toBe("did:qtrust:org:acme");
      await store.close();

      // The close ended the dedicated pool; a new store instance must see the
      // committed rows and obtain a fresh pool.
      const reopened = storeFor(schema);
      try {
        expect(await reopened.count()).toBe(2);
      } finally {
        await reopened.close();
      }
    } finally {
      await store.close();
    }
  });

  it("prunes retention deterministically by (created_at, id)", async () => {
    const schema = await prepareSchema(adminPool!, "prune");
    const store = storeFor(schema, { maxEvents: 3, pruneEvery: 1 });
    try {
      // Same timestamp exercises the id tie-breaker; insertion order differs
      // from the final deterministic order.
      for (const id of ["c", "a", "e", "b", "d"]) await store.append(record(id));

      expect(await store.count()).toBe(3);
      expect((await store.list()).map((e) => e.id)).toEqual(["c", "d", "e"]);
    } finally {
      await store.close();
    }
  });

  it("drains the bounded sink and closes its Postgres pool", async () => {
    const schema = await prepareSchema(adminPool!, "sink");
    const store = storeFor(schema, { maxEvents: 10, pruneEvery: 2 });
    const sink = createSecurityEventSink(store, { maxPending: 10 });
    try {
      const records = Array.from({ length: 5 }, (_, i) =>
        record(`sink-${i}`, { timestamp: `2026-01-01T00:0${i}:00.000Z` }),
      );
      for (const entry of records) expect(sink.submit(entry)).toBe(true);
      await sink.close();
      expect(sink.stats()).toMatchObject({ pending: 0, dropped: 0, written: 5, failed: 0 });

      const reader = storeFor(schema);
      try {
        expect(await reader.count()).toBe(5);
        expect((await reader.list()).map((e) => e.id)).toEqual(records.map((e) => e.id));
      } finally {
        await reader.close();
      }
    } finally {
      await sink.close();
    }
  });

  it("fails safely when migration 008 has not been applied and recovers after it runs", async () => {
    const schema = nextSchema("missing");
    await adminPool!.query(`CREATE SCHEMA ${quoteIdentifier(schema)}`);
    schemas.push(schema);
    await grantSchemaUsage(adminPool!, schema);
    const store = storeFor(schema);
    try {
      await expect(store.append(record("missing-schema"))).rejects.toThrow(
        /schema is missing; apply migration 008_security_events\.sql/,
      );
      const relation = await adminPool!.query<{ reg: string | null }>(
        "SELECT to_regclass($1) AS reg",
        [`${schema}.security_events`],
      );
      expect(relation.rows[0]?.reg).toBeNull();

      await applyMigration(schema);
      await grantTableDml(adminPool!, schema);
      await store.append(record("after-migration"));
      expect(await store.count()).toBe(1);
    } finally {
      await store.close();
    }
  });

  it.skipIf(PG_APP_URL === PG_TEST_URL)(
    "runs as a restricted app role without schema CREATE privileges",
    async () => {
      const schema = await prepareSchema(adminPool!, "restricted");
      const app = new Pool({
        connectionString: scopedConnectionString(PG_APP_URL, schema),
        max: 1,
      });
      try {
        const privileges = await app.query<{ can_create: boolean; current_user: string }>(
          "SELECT has_schema_privilege(current_user, current_schema(), 'CREATE') AS can_create, current_user",
        );
        expect(privileges.rows[0]?.can_create).toBe(false);
      } finally {
        await app.end();
      }

      const store = storeFor(schema);
      try {
        await store.append(record("restricted-app"));
        expect(await store.count()).toBe(1);
      } finally {
        await store.close();
      }
    },
  );
});
