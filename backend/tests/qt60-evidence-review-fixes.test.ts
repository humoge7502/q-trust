import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";

/**
 * QT-60 review regressions (PR #389, CodeRabbit threads on the JSONL store):
 * cached chainLength on failure, global cap vs next index, rolling daily usage
 * and lifetime `org_total` independent of the retained window, store-owned
 * append timestamps, and persisted options.orgId ownership.
 */

const TEST_DIR = mkdtempSync(path.join(tmpdir(), "qtrust-qt60-review-"));
process.env.QTRUST_EVIDENCE_DB_PATH = path.join(TEST_DIR, "placeholder.jsonl");

const {
  createEvidenceStore,
  computeIntegrityHash,
  CURRENT_LEDGER_VERSION,
  GENESIS_HASH,
  clearChainVerifyCacheForTests,
  evidenceStore,
  verifyChainCached,
} = await import("../src/services/evidence-store.js");

type LedgerEntry = Awaited<ReturnType<typeof evidenceStore.append>>;

const ENV_KEYS = [
  "QTRUST_EVIDENCE_DB_PATH",
  "QTRUST_EVIDENCE_ORG_QUOTA",
  "QTRUST_EVIDENCE_ORG_DAILY_QUOTA",
  "QTRUST_EVIDENCE_MAX_CHAIN_ENTRIES",
] as const;
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));

function restoreEnv() {
  for (const key of ENV_KEYS) {
    const value = savedEnv[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
}

function freshStore(name: string) {
  const file = path.join(TEST_DIR, `${name}.jsonl`);
  process.env.QTRUST_EVIDENCE_DB_PATH = file;
  return { store: createEvidenceStore(""), file };
}

function makeChain(
  startIndex: number,
  count: number,
  initialPreviousHash = startIndex === 0 ? GENESIS_HASH : "a".repeat(64),
): LedgerEntry[] {
  const entries: LedgerEntry[] = [];
  let previousHash = initialPreviousHash;
  for (let i = 0; i < count; i += 1) {
    const base: Omit<LedgerEntry, "integrityHash"> = {
      version: CURRENT_LEDGER_VERSION,
      data: { scanTarget: `retained-${startIndex + i}` },
      previousHash,
      chainIndex: startIndex + i,
    };
    const entry: LedgerEntry = { ...base, integrityHash: computeIntegrityHash(base) };
    entries.push(entry);
    previousHash = entry.integrityHash;
  }
  return entries;
}

function writeLines(file: string, entries: LedgerEntry[]): void {
  writeFileSync(file, `${entries.map((entry) => JSON.stringify(entry)).join("\n")}\n`);
}

afterEach(() => {
  restoreEnv();
  clearChainVerifyCacheForTests();
});

afterAll(() => {
  rmSync(TEST_DIR, { recursive: true, force: true });
  restoreEnv();
});

describe("QT-60 evidence-store review regressions", () => {
  it("keeps the retained chainLength on failed cached verification and reports progress separately", async () => {
    const file = path.join(TEST_DIR, "broken-cached.jsonl");
    const entries = makeChain(0, 2);
    writeLines(file, [{ ...entries[0], data: { scanTarget: "tampered" } }, entries[1]]);
    process.env.QTRUST_EVIDENCE_DB_PATH = file;
    const store = createEvidenceStore("");

    const progress = await store.verifyBatched({ batchSize: 1 });
    expect(progress).toMatchObject({
      valid: false,
      reason: "integrity_hash_mismatch",
      failedIndex: 0,
      chainLength: 0,
      verifiedThroughIndex: null,
    });

    const cached = await verifyChainCached(store);
    expect(cached).toMatchObject({
      valid: false,
      reason: "integrity_hash_mismatch",
      failedIndex: 0,
      chainLength: 2,
      snapshotThroughIndex: 1,
      verifiedThroughIndex: null,
    });
    expect(cached.chainLength).toBe(await store.count());
  });

  it("enforces the global cap against the next chain index once the memory window evicts", async () => {
    const file = path.join(TEST_DIR, "global-cap.jsonl");
    writeLines(file, makeChain(9_999, 2));
    process.env.QTRUST_EVIDENCE_DB_PATH = file;
    process.env.QTRUST_EVIDENCE_MAX_CHAIN_ENTRIES = "10001";
    const store = createEvidenceStore("");

    await expect(store.append({ scanTarget: "over-cap" })).rejects.toMatchObject({
      scope: "global",
      limit: 10_001,
    });
    expect(await store.count()).toBe(2);
    expect(readFileSync(file, "utf8").trim().split("\n")).toHaveLength(2);

    process.env.QTRUST_EVIDENCE_MAX_CHAIN_ENTRIES = "10002";
    const accepted = await store.append({ scanTarget: "at-boundary" });
    expect(accepted.chainIndex).toBe(10_001);
    await expect(store.append({ scanTarget: "over-boundary" })).rejects.toMatchObject({
      scope: "global",
      limit: 10_002,
    });
  });

  it("charges the daily quota from a store-owned append time", async () => {
    process.env.QTRUST_EVIDENCE_ORG_QUOTA = "100";
    process.env.QTRUST_EVIDENCE_ORG_DAILY_QUOTA = "1";
    const org = "did:qtrust:org:qt60-owned-time";

    const noTimestamp = freshStore("daily-no-timestamp").store;
    await noTimestamp.append({ orgDid: org, scanTarget: "no-timestamp" });
    await expect(
      noTimestamp.append({ orgDid: org, scanTarget: "no-timestamp-2" }),
    ).rejects.toMatchObject({ scope: "org_daily", limit: 1 });

    const oldTimestamp = freshStore("daily-old-timestamp").store;
    const oldTime = "2020-01-01T00:00:00.000Z";
    await oldTimestamp.append({ scanTarget: "old", timestamp: oldTime }, { orgId: org });
    await expect(
      oldTimestamp.append({ scanTarget: "old-2", timestamp: oldTime }, { orgId: org }),
    ).rejects.toMatchObject({ scope: "org_daily", limit: 1 });
  });

  it("keeps rolling daily usage and org_total after a tenant's entries are evicted from the memory window", async () => {
    process.env.QTRUST_EVIDENCE_ORG_QUOTA = "100";
    process.env.QTRUST_EVIDENCE_ORG_DAILY_QUOTA = "1";
    const org = "did:qtrust:org:qt60-evicted";
    const file = path.join(TEST_DIR, "daily-evicted.jsonl");
    const now = Date.now();
    const entries = makeChain(0, 10_001);
    const lines = entries.map((entry, i) =>
      JSON.stringify(
        i === 0
          ? { ...entry, meta: { orgId: org, appendedAt: now } }
          : { ...entry, meta: { appendedAt: now } },
      ),
    );
    writeFileSync(file, `${lines.join("\n")}\n`);
    process.env.QTRUST_EVIDENCE_DB_PATH = file;

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const store = createEvidenceStore("");
      // The current-day entry at index 0 was evicted from the retained window
      // and carries no payload orgDid/timestamp; only the persisted store
      // metadata still attributes it.
      expect(await store.count()).toBe(10_000);
      expect(await store.countForOrg(org)).toBe(1);
      await expect(
        store.append({ scanTarget: "after-eviction" }, { orgId: org }),
      ).rejects.toMatchObject({ scope: "org_daily", limit: 1 });
    } finally {
      warn.mockRestore();
    }
  });

  it("counts JSONL org_total across retained-window eviction and reload", async () => {
    process.env.QTRUST_EVIDENCE_ORG_QUOTA = "2";
    process.env.QTRUST_EVIDENCE_ORG_DAILY_QUOTA = "100";
    const org = "did:qtrust:org:qt60-lifetime-total";
    const file = path.join(TEST_DIR, "org-total-lifetime.jsonl");
    const entries = makeChain(0, 10_001);
    const lines = entries.map((entry, i) =>
      JSON.stringify(i === 0 ? { ...entry, meta: { orgId: org } } : entry),
    );
    writeFileSync(file, `${lines.join("\n")}\n`);
    process.env.QTRUST_EVIDENCE_DB_PATH = file;

    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const store = createEvidenceStore("");
      expect(await store.count()).toBe(10_000);
      // Index 0 is outside the retained window but still counts toward the
      // tenant's lifetime quota.
      expect(await store.countForOrg(org)).toBe(1);
      const appended = await store.append(
        { scanTarget: "second-lifetime-entry" },
        { orgId: org },
      );
      expect(appended.chainIndex).toBe(10_001);
      expect(await store.countForOrg(org)).toBe(2);
      await expect(
        store.append({ scanTarget: "third-lifetime-entry" }, { orgId: org }),
      ).rejects.toMatchObject({ scope: "org_total", limit: 2 });

      // Reloading must reconstruct the same lifetime total from every valid
      // persisted line, including the entry evicted from the memory window.
      const reloaded = createEvidenceStore("");
      expect(await reloaded.count()).toBe(10_000);
      expect(await reloaded.countForOrg(org)).toBe(2);
      await expect(
        reloaded.append({ scanTarget: "after-reload" }, { orgId: org }),
      ).rejects.toMatchObject({ scope: "org_total", limit: 2 });
    } finally {
      warn.mockRestore();
    }
  });

  it("expires rolling daily usage by time", async () => {
    process.env.QTRUST_EVIDENCE_ORG_QUOTA = "100";
    process.env.QTRUST_EVIDENCE_ORG_DAILY_QUOTA = "1";
    const { store } = freshStore("daily-expiry");
    const org = "did:qtrust:org:qt60-expiry";
    const realNow = Date.now;
    let fakeNow = realNow();
    const spy = vi.spyOn(Date, "now").mockImplementation(() => fakeNow);
    try {
      await store.append({ scanTarget: "t0" }, { orgId: org });
      await expect(store.append({ scanTarget: "t0-2" }, { orgId: org })).rejects.toMatchObject({
        scope: "org_daily",
        limit: 1,
      });
      fakeNow += 24 * 60 * 60 * 1000 + 1;
      const later = await store.append({ scanTarget: "t1" }, { orgId: org });
      expect(later.chainIndex).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("persists options.orgId ownership across reloads without changing the payload", async () => {
    process.env.QTRUST_EVIDENCE_ORG_QUOTA = "1";
    process.env.QTRUST_EVIDENCE_ORG_DAILY_QUOTA = "100";
    const { store, file } = freshStore("ownership");
    const org = "did:qtrust:org:qt60-owner";
    const payload = { scanTarget: "owned", timestamp: "2020-01-01T00:00:00.000Z" };
    const appended = await store.append(payload, { orgId: org });
    expect(appended.data).toEqual(payload);
    expect(await store.countForOrg(org)).toBe(1);

    const persisted = JSON.parse(readFileSync(file, "utf8").trim()) as {
      data: Record<string, unknown>;
      meta?: { orgId?: string; appendedAt?: number };
    };
    expect(persisted.data).toEqual(payload);
    expect(persisted.data.orgDid).toBeUndefined();
    expect(persisted.meta?.orgId).toBe(org);
    expect(typeof persisted.meta?.appendedAt).toBe("number");

    const reloaded = createEvidenceStore("");
    expect(await reloaded.list()).toEqual([appended]);
    expect(await reloaded.countForOrg(org)).toBe(1);
    await expect(
      reloaded.append({ scanTarget: "second" }, { orgId: org }),
    ).rejects.toMatchObject({ scope: "org_total", limit: 1 });
  });

  it("restores rolling daily usage from persisted metadata on reload", async () => {
    process.env.QTRUST_EVIDENCE_ORG_QUOTA = "100";
    process.env.QTRUST_EVIDENCE_ORG_DAILY_QUOTA = "1";
    const { store } = freshStore("daily-reload");
    const org = "did:qtrust:org:qt60-daily-reload";
    await store.append({ scanTarget: "persisted-daily" }, { orgId: org });

    const reloaded = createEvidenceStore("");
    await expect(
      reloaded.append({ scanTarget: "after-reload" }, { orgId: org }),
    ).rejects.toMatchObject({ scope: "org_daily", limit: 1 });
  });
});
