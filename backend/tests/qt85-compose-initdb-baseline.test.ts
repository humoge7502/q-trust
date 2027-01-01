import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * QT-85 follow-up: docker-entrypoint-initdb.d runs before the one-shot
 * `migrate` service. Only the frozen legacy baseline (schema.sql + 001-004)
 * may be mounted there; mounting any newer numbered migration makes a fresh
 * volume differ from the baseline, so the runner's legacy adoption fails closed
 * and the API (depends_on migrate) never starts. The migration runner applies
 * every post-baseline file in order after adoption.
 */
describe("docker-compose initdb migrations", () => {
  it("mounts only the frozen legacy baseline into docker-entrypoint-initdb.d", () => {
    const compose = readFileSync(
      fileURLToPath(new URL("../../docker-compose.yml", import.meta.url)),
      "utf8",
    );
    const mounts = [...compose.matchAll(/backend\/src\/db\/migrations\/([0-9A-Za-z_]+\.sql)/g)]
      .map((match) => match[1])
      .filter((name) => !/^00[0-4]_[a-z0-9_]+\.sql$/.test(name));
    expect(mounts).toEqual([]);
    expect(compose).toMatch(/backend\/src\/db\/migrations\/004_enterprise_roles_expansion\.sql/);
  });
});
