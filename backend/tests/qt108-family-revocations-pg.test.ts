import { afterAll, describe, expect, it } from "vitest";
import pg from "pg";
import { createFamilyRevocationStore } from "../src/services/family-revocations.js";

/**
 * QT-108 review: verify the authoritative family-revocation record against a
 * real Postgres instance. Gated on QTRUST_TEST_PG_URL (disposable database).
 */
const PG_TEST_URL = process.env.QTRUST_TEST_PG_URL ?? "";
const { Pool } = pg;
const table = "enterprise_family_revocations";

afterAll(async () => {
  if (!PG_TEST_URL) return;
  const pool = new Pool({ connectionString: PG_TEST_URL });
  try {
    await pool.query(`DELETE FROM ${table} WHERE family_id LIKE 'qt108-pg-%'`);
  } finally {
    await pool.end();
  }
});

describe.skipIf(!PG_TEST_URL)("QT-108 durable family revocations (real Postgres)", () => {
  it("records an authoritative revocation visible to another store instance and ignores expired rows", async () => {
    const pool = new Pool({ connectionString: PG_TEST_URL });
    try {
      const first = createFamilyRevocationStore(pool);
      const second = createFamilyRevocationStore(pool);
      const nowSec = Math.floor(Date.now() / 1000);
      const family = `qt108-pg-live-${process.pid}-${Date.now()}`;
      const expired = `qt108-pg-expired-${process.pid}-${Date.now()}`;

      await first.record(family, nowSec + 60);
      expect(await second.isRevoked(family)).toBe(true);

      await first.record(expired, nowSec - 1);
      expect(await second.isRevoked(expired)).toBe(false);
    } finally {
      await pool.end();
    }
  });
});
