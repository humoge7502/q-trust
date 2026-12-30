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

  it("leaves migration 018 to the versioned migration runner in Compose", async () => {
    const [compose, guide] = await Promise.all([
      readFile(new URL("../../docker-compose.yml", import.meta.url), "utf-8"),
      readFile(
        new URL("../../docs/production/DEPLOYMENT_GUIDE.md", import.meta.url),
        "utf-8",
      ),
    ]);
    // initdb runs before the one-shot migrate service; pre-applying 018 would
    // add indexer-owned tables the QT-85 baseline adoption does not expect, so
    // fresh Compose volumes must let the runner adopt then apply 018.
    expect(compose).not.toContain(
      "018_indexer_dead_letters.sql:/docker-entrypoint-initdb.d",
    );
    expect(compose).toContain("dist/db/migrate.js");
    expect(guide).toContain("018_indexer_dead_letters.sql");
    expect(guide).toMatch(/migration runner/i);
  });
});
