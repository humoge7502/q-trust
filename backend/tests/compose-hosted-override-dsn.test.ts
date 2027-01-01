import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";

/**
 * QT-98 hosted-override configuration test (Gracy769 review, 2026-01-01).
 *
 * A single shared `QTRUST_COMPOSE_PG_URL` could not satisfy both role
 * requirements: the API either received the privileged owner role and refused
 * startup, or provisioning ran with the restricted application role. The
 * Compose files therefore expose two separate overrides:
 *   - QTRUST_COMPOSE_APP_PG_URL   → API runtime DSN (application role)
 *   - QTRUST_COMPOSE_ADMIN_PG_URL → migrate/db-role admin DSN (owner role)
 * This test resolves the effective environment each service receives (base
 * file merged with the auto-loaded override) and proves each one gets its
 * intended role.
 */

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const baseRaw = readFileSync(resolve(ROOT, "docker-compose.yml"), "utf8");
const overrideRaw = readFileSync(resolve(ROOT, "docker-compose.override.yml"), "utf8");

type Env = Record<string, string>;
type ComposeDoc = { services?: Record<string, { environment?: unknown }> };

const base = parse(baseRaw) as ComposeDoc;
const hostedOverride = parse(overrideRaw) as ComposeDoc;

/** Compose `environment:` can be a list (`KEY=VALUE`) or a mapping. */
function parseEnv(service: ComposeDoc["services"] extends undefined ? never : any): Env {
  const out: Env = {};
  const env = service?.environment;
  if (Array.isArray(env)) {
    for (const entry of env) {
      const s = String(entry);
      const i = s.indexOf("=");
      if (i === -1) out[s] = "";
      else out[s.slice(0, i)] = s.slice(i + 1);
    }
  } else if (env && typeof env === "object") {
    for (const [k, v] of Object.entries(env as Record<string, unknown>)) {
      out[k] = v === null || v === undefined ? "" : String(v);
    }
  }
  return out;
}

/** Effective environment for a service: base file, then override file (by key). */
function serviceEnv(name: string): Env {
  const baseSvc = base.services?.[name];
  const overSvc = hostedOverride.services?.[name];
  return { ...parseEnv(baseSvc), ...parseEnv(overSvc) };
}

/**
 * Resolve Compose `${VAR}`, `${VAR:-default}`, `${VAR-default}` and
 * `${VAR:?message}` interpolation, including nested defaults (which the
 * Compose DSN expressions rely on). Missing required variables resolve to ""
 * so the caller can detect them instead of letting the parser throw.
 */
function expand(template: string, env: Env): string {
  let out = "";
  let i = 0;
  while (i < template.length) {
    if (template.startsWith("${", i)) {
      let depth = 1;
      let j = i + 2;
      while (j < template.length && depth > 0) {
        if (template.startsWith("${", j)) {
          depth += 1;
          j += 2;
        } else if (template[j] === "}") {
          depth -= 1;
          j += 1;
        } else {
          j += 1;
        }
      }
      const inner = template.slice(i + 2, j - 1);
      i = j;
      const m = inner.match(/^([A-Za-z_][A-Za-z0-9_]*)(?:(:-|:\?|-)([\s\S]*))?$/);
      if (!m) continue;
      const [, name, op, rest] = m;
      const cur = env[name];
      if (op === ":-") out += cur ? cur : expand(rest ?? "", env);
      else if (op === ":?") out += cur ? cur : "";
      else if (op === "-") out += cur !== undefined ? cur : expand(rest ?? "", env);
      else out += cur ?? "";
      continue;
    }
    out += template[i];
    i += 1;
  }
  return out;
}

const LOCAL_ENV: Env = {
  POSTGRES_USER: "qtrust",
  POSTGRES_PASSWORD: "owner-pw",
  POSTGRES_APP_USER: "qtrust_app",
  POSTGRES_APP_PASSWORD: "app-pw",
  POSTGRES_DB: "qtrust",
};

const HOSTED_APP = "postgres://qtrust_app:app-pw@hosted.example:5432/qtrust";
const HOSTED_ADMIN = "postgres://qtrust:owner-pw@hosted.example:5432/qtrust";

function apiPgUrl(env: Env): string {
  return expand(serviceEnv("api").QTRUST_PG_URL ?? "", env);
}
function migrateUrl(env: Env): string {
  return expand(serviceEnv("migrate").QTRUST_MIGRATION_DB_URL ?? "", env);
}
function dbRoleUrl(env: Env): string {
  return expand(serviceEnv("db-role").QTRUST_MIGRATION_DB_URL ?? "", env);
}

describe("QT-98 hosted-override role-separated DSN", () => {
  it("separates runtime and admin DSN overrides in both Compose files", () => {
    for (const compose of [baseRaw, overrideRaw]) {
      // QTRUST_COMPOSE_PG_URL was the single shared DSN: the API either got the
      // privileged admin role and refused startup, or provisioning used the
      // restricted app role. Runtime and admin DSNs must be separate overrides.
      expect(compose).not.toContain("QTRUST_COMPOSE_PG_URL");
      expect(compose).toContain("QTRUST_COMPOSE_APP_PG_URL");
      expect(compose).toContain("QTRUST_COMPOSE_ADMIN_PG_URL");
    }
  });

  it("gives the API the application role by default and never the admin DSN", () => {
    const url = apiPgUrl(LOCAL_ENV);
    expect(url).toBe("postgres://qtrust_app:app-pw@postgres:5432/qtrust");
    expect(new URL(url).username).toBe("qtrust_app");
    // The runtime container explicitly clears the owner migration DSN.
    expect(serviceEnv("api").QTRUST_MIGRATION_DB_URL).toBe("");
  });

  it("gives migrate and db-role the owner role by default", () => {
    for (const url of [migrateUrl(LOCAL_ENV), dbRoleUrl(LOCAL_ENV)]) {
      expect(url).toBe("postgres://qtrust:owner-pw@postgres:5432/qtrust");
      expect(new URL(url).username).toBe("qtrust");
    }
  });

  it("routes the hosted override DSNs to the intended service roles", () => {
    const env: Env = {
      ...LOCAL_ENV,
      QTRUST_COMPOSE_APP_PG_URL: HOSTED_APP,
      QTRUST_COMPOSE_ADMIN_PG_URL: HOSTED_ADMIN,
    };
    expect(apiPgUrl(env)).toBe(HOSTED_APP);
    expect(migrateUrl(env)).toBe(HOSTED_ADMIN);
    expect(dbRoleUrl(env)).toBe(HOSTED_ADMIN);
    // Each service receives the role its DSN was provisioned for.
    expect(new URL(apiPgUrl(env)).username).not.toBe(new URL(migrateUrl(env)).username);
  });

  it("keeps the API on the application role when only the admin override is set", () => {
    const env: Env = { ...LOCAL_ENV, QTRUST_COMPOSE_ADMIN_PG_URL: HOSTED_ADMIN };
    expect(apiPgUrl(env)).toBe("postgres://qtrust_app:app-pw@postgres:5432/qtrust");
    expect(migrateUrl(env)).toBe(HOSTED_ADMIN);
    expect(dbRoleUrl(env)).toBe(HOSTED_ADMIN);
  });
});
