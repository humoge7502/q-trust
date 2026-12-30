import pg from "pg";
import { afterAll, describe, expect, it } from "vitest";
import { createEvidenceStore } from "../src/services/evidence-store.js";
import { applyEvidenceMigration, dropEvidenceTable } from "./helpers/evidence-migration.js";

const PG_TEST_URL = process.env.QTRUST_TEST_PG_URL ?? "";

describe.skipIf(!PG_TEST_URL)("QT-60 evidence bounds (PostgreSQL)", () => {
  const table = `qt60_evidence_${process.pid}_${Date.now()}`;
  const saved = {
    quota: process.env.QTRUST_EVIDENCE_ORG_QUOTA,
    daily: process.env.QTRUST_EVIDENCE_ORG_DAILY_QUOTA,
  };

  afterAll(async () => {
    const pool = new pg.Pool({ connectionString: PG_TEST_URL });
    await dropEvidenceTable(pool, table);
    await pool.end();
    if (saved.quota === undefined) delete process.env.QTRUST_EVIDENCE_ORG_QUOTA;
    else process.env.QTRUST_EVIDENCE_ORG_QUOTA = saved.quota;
    if (saved.daily === undefined) delete process.env.QTRUST_EVIDENCE_ORG_DAILY_QUOTA;
    else process.env.QTRUST_EVIDENCE_ORG_DAILY_QUOTA = saved.daily;
  });

  it("enforces per-org total/daily quotas and verifies in SQL batches", async () => {
    const admin = new pg.Pool({ connectionString: PG_TEST_URL });
    await dropEvidenceTable(admin, table);
    await applyEvidenceMigration(admin, table);
    await admin.end();

    const orgA = "did:qtrust:org:qt60-pg-a";
    const orgB = "did:qtrust:org:qt60-pg-b";
    const orgC = "did:qtrust:org:qt60-pg-c";
    const store = createEvidenceStore(PG_TEST_URL, table);

    process.env.QTRUST_EVIDENCE_ORG_QUOTA = "2";
    process.env.QTRUST_EVIDENCE_ORG_DAILY_QUOTA = "10";
    await store.append(
      { scanTarget: "a1", timestamp: new Date().toISOString() },
      { orgId: orgA },
    );
    await store.append(
      { scanTarget: "a2", timestamp: new Date().toISOString() },
      { orgId: orgA },
    );
    await expect(
      store.append(
        { scanTarget: "a3", timestamp: new Date().toISOString() },
        { orgId: orgA },
      ),
    ).rejects.toMatchObject({ scope: "org_total", limit: 2 });
    await store.append(
      { scanTarget: "b1", timestamp: new Date().toISOString() },
      { orgId: orgB },
    );
    expect(await store.countForOrg(orgA)).toBe(2);
    expect(await store.countForOrg(orgB)).toBe(1);

    process.env.QTRUST_EVIDENCE_ORG_QUOTA = "10";
    process.env.QTRUST_EVIDENCE_ORG_DAILY_QUOTA = "1";
    await store.append(
      { scanTarget: "c1", timestamp: new Date().toISOString() },
      { orgId: orgC },
    );
    await expect(
      store.append(
        { scanTarget: "c2", timestamp: new Date().toISOString() },
        { orgId: orgC },
      ),
    ).rejects.toMatchObject({ scope: "org_daily", limit: 1 });

    const verified = await store.verifyBatched({ batchSize: 2 });
    expect(verified).toMatchObject({ valid: true, chainLength: 4 });
    expect(verified.head?.chainIndex).toBe(3);

    const snapshotHead = await store.head();
    expect(snapshotHead?.chainIndex).toBe(3);
    const [pinned, appended] = await Promise.all([
      store.verifyBatched({ batchSize: 1, throughChainIndex: snapshotHead?.chainIndex }),
      store.append({ scanTarget: "concurrent-pg", timestamp: new Date().toISOString() }),
    ]);
    expect(appended.chainIndex).toBe(4);
    expect(pinned).toMatchObject({
      valid: true,
      chainLength: 4,
      head: { chainIndex: 3 },
      snapshotThroughIndex: 3,
      verifiedThroughIndex: 3,
    });

    const emptyRange = await store.verifyBatched({ throughChainIndex: null });
    expect(emptyRange).toMatchObject({
      valid: true,
      chainLength: 0,
      head: null,
      snapshotThroughIndex: null,
      verifiedThroughIndex: null,
    });

    const nextPass = await store.verifyBatched({ batchSize: 2 });
    expect(nextPass).toMatchObject({
      valid: true,
      chainLength: 5,
      head: { chainIndex: 4 },
      snapshotThroughIndex: 4,
      verifiedThroughIndex: 4,
    });

    const truncated = await store.verifyBatched({ batchSize: 2, throughChainIndex: 9 });
    expect(truncated).toMatchObject({
      valid: false,
      reason: "chain_index_mismatch",
      failedIndex: 9,
      chainLength: 5,
      head: { chainIndex: 4 },
      snapshotThroughIndex: 9,
      verifiedThroughIndex: 4,
    });
  });
});
