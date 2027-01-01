import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

function compose(filename: string): string {
  return readFileSync(resolve(ROOT, filename), "utf8");
}

const base = compose("docker-compose.yml");
const hostedOverride = compose("docker-compose.override.yml");

describe("hosted override role-separated DSN", () => {
  it("separates runtime and admin DSN overrides in both Compose files", () => {
    for (const compose of [base, hostedOverride]) {
      // QTRUST_COMPOSE_PG_URL was the single shared DSN: the API either got the
      // privileged admin role and refused startup, or provisioning used the
      // restricted app role. Runtime and admin DSNs must be separate overrides.
      expect(compose).not.toContain("QTRUST_COMPOSE_PG_URL");
      expect(compose).not.toContain("${QTRUST_COMPOSE_PG_URL}");
    }

    expect(base).toContain("QTRUST_COMPOSE_APP_PG_URL");
    expect(base).toContain("QTRUST_COMPOSE_ADMIN_PG_URL");
    expect(hostedOverride).toContain("QTRUST_COMPOSE_APP_PG_URL");
    expect(hostedOverride).toContain("QTRUST_COMPOSE_ADMIN_PG_URL");
  });

  it("routes migrate and db-role to the admin DSN override", () => {
    const adminPattern =
      /QTRUST_MIGRATION_DB_URL=\$\{QTRUST_MIGRATION_DB_URL:-\$\{QTRUST_COMPOSE_ADMIN_PG_URL/;
    expect(base).toMatch(adminPattern);
    expect(hostedOverride).toMatch(adminPattern);
  });

  it("routes the API runtime to the app-role DSN override", () => {
    const appPattern =
      /QTRUST_PG_URL=\$\{QTRUST_COMPOSE_APP_PG_URL:-postgres:\/\/\$\{POSTGRES_APP_USER:/;
    expect(base).toMatch(appPattern);
    expect(hostedOverride).toMatch(appPattern);
  });
});
