import { describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";

describe("QT-84 indexer schema ownership", () => {
  it("keeps event claims and dead letters in the append-only migration", async () => {
    const [schema, migration] = await Promise.all([
      readFile(new URL("../src/db/schema.sql", import.meta.url), "utf-8"),
      readFile(
        new URL("../src/db/migrations/018_indexer_dead_letters.sql", import.meta.url),
        "utf-8",
      ),
    ]);

    expect(schema).not.toContain("CREATE TABLE IF NOT EXISTS indexer_events");
    expect(schema).not.toContain("CREATE TABLE IF NOT EXISTS indexer_dead_letters");
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS indexer_events");
    expect(migration).toContain("CREATE TABLE IF NOT EXISTS indexer_dead_letters");
    expect(migration).toContain("CREATE INDEX IF NOT EXISTS idx_indexer_events_block");
    expect(migration).toContain("CREATE INDEX IF NOT EXISTS idx_indexer_dead_letters_status");
    expect(migration).toMatch(/\bBEGIN;[\s\S]*\bCOMMIT;\s*$/);
  });
});

describe("QT-84 deployment wiring", () => {
  it("leaves migration 018 to the versioned migration runner", async () => {
    const [compose, guide] = await Promise.all([
      readFile(new URL("../../docker-compose.yml", import.meta.url), "utf-8"),
      readFile(
        new URL("../../docs/production/DEPLOYMENT_GUIDE.md", import.meta.url),
        "utf-8",
      ),
    ]);

    // initdb runs before the migrate service. Mounting 018 there would make a
    // fresh volume differ from the frozen legacy baseline and make the runner
    // refuse to adopt it.
    expect(compose).not.toContain(
      "018_indexer_dead_letters.sql:/docker-entrypoint-initdb.d",
    );
    expect(compose).toContain("dist/db/migrate.js");
    expect(guide).toContain("018_indexer_dead_letters.sql");
    expect(guide).toMatch(/migration runner/i);
    expect(guide).not.toContain("All 6 files are mounted");
  });
});
