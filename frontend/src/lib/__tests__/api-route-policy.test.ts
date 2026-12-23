/**
 * Contract tests binding the UI to the proxy authorization policy.
 *
 * The defect these lock down: the shipped UI called operator endpoints
 * (`/v1/relay/attestation`, `/v1/webhooks/subscribe`, …) that the proxy denied
 * by default, so those controls returned 403 in every deployment using the
 * proxy — while the component tests stubbed `fetch` and never noticed. The
 * proxy tests asserted the denial; the UI tests asserted the call. Nothing
 * compared the two lists.
 *
 * This file compares them: it reads the UI source, extracts every `/v1/...`
 * endpoint literal, and fails if the policy module does not classify it.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ROUTE_POLICY,
  classifyEndpoint,
  endpointRequiresOperatorKey,
  isValidOperatorKeyShape,
  matchRouteRule,
  MAX_OPERATOR_KEY_LENGTH,
} from "@/lib/api-route-policy";

const SRC_ROOT = join(process.cwd(), "src");

/** Directories whose entire content is UI that talks to the backend. */
const SCAN_ROOTS = ["app", "components", "hooks", "lib"].map((d) => join(SRC_ROOT, d));

/**
 * Files that legitimately contain endpoint literals but are not UI call sites:
 * the policy table itself, the proxy that enforces it, and generated code.
 */
function isExcluded(file: string): boolean {
  const rel = relative(SRC_ROOT, file);
  if (rel.includes(`${sep}__tests__${sep}`)) return true;
  if (/\.(test|spec)\.tsx?$/.test(rel)) return true;
  if (rel === join("lib", "api-route-policy.ts")) return true;
  if (rel.startsWith(join("app", "api"))) return true;
  if (rel.startsWith(join("lib", "generated"))) return true;
  return false;
}

function sourceFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) sourceFiles(full, out);
    else if (/\.tsx?$/.test(entry) && !isExcluded(full)) out.push(full);
  }
  return out;
}

/**
 * Extract `/v1/...` literals from string and template literals. Template
 * expressions are truncated at `${`, which is safe here because the policy
 * matches by segment prefix (`/v1/gpu/quantum/estimate/${bits}` -> matches the
 * `/v1/gpu/` operator rule).
 */
function endpointsIn(file: string): string[] {
  const source = readFileSync(file, "utf8");
  const found: string[] = [];
  for (const match of source.matchAll(/["'`](\/v1\/[^"'`\s]*)["'`]/g)) {
    const literal = match[1].split("${")[0];
    if (literal.length > "/v1/".length) found.push(literal);
  }
  return found;
}

describe("API route policy", () => {
  it("classifies every endpoint literal referenced by the UI", () => {
    const unclassified: string[] = [];
    for (const root of SCAN_ROOTS) {
      for (const file of sourceFiles(root)) {
        for (const endpoint of endpointsIn(file)) {
          if (matchRouteRule(endpoint) === null) {
            unclassified.push(`${relative(SRC_ROOT, file)} -> ${endpoint}`);
          }
        }
      }
    }
    expect(
      unclassified,
      "The UI calls endpoints the proxy policy does not classify. Add a rule to " +
        "ROUTE_POLICY (lib/api-route-policy.ts) and, if privileged, wire operator " +
        "access into the calling component.",
    ).toEqual([]);
  });

  it("covers /health and rejects paths that are not part of the API surface", () => {
    expect(matchRouteRule("/health")).not.toBeNull();
    expect(matchRouteRule("/internal/debug")).toBeNull();
    expect(matchRouteRule("/")).toBeNull();
  });

  it("longest prefix wins so parameterised public reads stay reachable", () => {
    // Broader operator rules must not shadow the narrower public reads.
    expect(classifyEndpoint("/v1/relay/nonce/did:web:example", "GET")).toBe("public-read");
    expect(classifyEndpoint("/v1/relay/cbom-nonce/did:web:example", "GET")).toBe("public-read");
    // R1: GET /v1/plans/:did was retired — the planner is stateless, so the
    // proxy intentionally exposes nothing there (default-deny 403).
    expect(classifyEndpoint("/v1/plans/did:web:example", "GET")).toBeNull();
    // ...while the operator surface behind them still requires a key.
    expect(classifyEndpoint("/v1/relay/attestation", "POST")).toBe("operator");
    // Scanner/planner/GPU are backend requireApiKey routes, so the proxy
    // classifies them operator too (F1, 2026-12-12) — lending them the
    // server admin key made them anonymous-admin.
    expect(classifyEndpoint("/v1/plans", "POST")).toBe("operator");
    // Planner liveness is a public read so the canary and the UI can observe
    // which planner is serving. Planning itself stays POST-only.
    expect(classifyEndpoint("/v1/planner/health", "GET")).toBe("public-read");
    expect(classifyEndpoint("/v1/planner/health", "POST")).toBeNull();
    expect(matchRouteRule("/v1/planner/health-extra")).toBeNull();
  });

  it("does not grant access on a shared string prefix", () => {
    expect(matchRouteRule("/v1/stats-private")).toBeNull();
    expect(classifyEndpoint("/v1/assets-private", "GET")).toBeNull();
  });

  it("enforces method restrictions", () => {
    expect(classifyEndpoint("/v1/stats", "POST")).toBeNull();
    expect(classifyEndpoint("/v1/assets/asset-1", "DELETE")).toBeNull();
    expect(classifyEndpoint("/v1/assets/asset-1", "GET")).toBe("public-read");
  });

  it("classifies the privileged surface exactly as the UI expects", () => {
    // Money/state-mutating surface: still requires the caller's own key.
    const operatorEndpoints: Array<[string, string]> = [
      ["/v1/relay/attestation", "POST"],
      ["/v1/relay/cbom", "POST"],
      ["/v1/relay/migration", "POST"],
      ["/v1/write/assets", "POST"],
      ["/v1/webhooks/subscribe", "POST"],
      ["/v1/credentials/issue", "POST"],
      // Operator session management: the one-shot exchange and revocation.
      // The UI references these literals (lib/operator-session.ts), so the
      // scan test above needs them classified here.
      ["/v1/auth/session", "POST"],
      ["/v1/auth/session/revoke", "POST"],
      ["/v1/auth/session/revoke-all", "POST"],
    ];
    for (const [path, method] of operatorEndpoints) {
      expect(endpointRequiresOperatorKey(path, method), `${method} ${path}`).toBe(true);
    }

    // Session rules are POST-only: no introspection surface leaks through.
    expect(classifyEndpoint("/v1/auth/session", "GET")).toBeNull();
    expect(classifyEndpoint("/v1/auth/session/revoke", "GET")).toBeNull();

    // Backend requireApiKey surface (F1): filesystem scans, evidence
    // appends, planner/GPU/assurance compute and scan-history reads. The
    // proxy must never lend these the server admin key.
    for (const [path, method] of [
      ["/v1/scan/full", "POST"],
      ["/v1/scan/source", "POST"],
      ["/v1/scan/manifests", "POST"],
      ["/v1/scan/repo", "POST"],
      ["/v1/scan/snippet", "POST"],
      ["/v1/evidence/create", "POST"],
      ["/v1/plans", "POST"],
      ["/v1/plan/objective", "POST"],
      ["/v1/gpu/side-channel/analyze", "POST"],
      ["/v1/gpu/rl/plan", "POST"],
      ["/v1/gpu/anomaly/score", "POST"],
      ["/v1/gpu/quantum/estimate/2048", "GET"],
      ["/v1/assurance/report", "POST"],
      ["/v1/stats", "GET"],
      // CTO-A: these are requireApiKey-gated on the backend and must never be
      // public-compute (the proxy would lend the server admin key anonymously).
      ["/v1/ai/codebert/classify", "POST"],
      ["/v1/ai/dependencies/analyze", "POST"],
      ["/v1/scan/dependencies", "POST"],
    ] as Array<[string, string]>) {
      expect(endpointRequiresOperatorKey(path, method), `${method} ${path}`).toBe(true);
      expect(classifyEndpoint(path, method), `${method} ${path}`).toBe("operator");
    }

    // CTO-A companion: the genuinely backend-open Stage 2 helpers stay public.
    for (const [path, method] of [
      ["/v1/ai/recommendations", "POST"],
      ["/v1/ai/migrate/assist", "POST"],
      ["/v1/engine/identify", "POST"],
      ["/v1/scan/dependencies/ecosystems", "GET"],
    ] as Array<[string, string]>) {
      expect(classifyEndpoint(path, method), `${method} ${path}`).not.toBe("operator");
      expect(classifyEndpoint(path, method), `${method} ${path}`).not.toBe("tenant");
    }

    // Stateless compute for anonymous browsers (backend-open routes only).
    for (const [path, method] of [
      ["/v1/risk/score", "POST"],
      ["/v1/compliance/evaluate", "POST"],
      ["/v1/evidence/verify", "POST"],
      ["/v1/roadmap/generate", "POST"],
      ["/v1/certify/verify", "POST"],
      ["/v1/ai/recommendations", "POST"],
      ["/v1/ai/migrate/assist", "POST"],
    ] as Array<[string, string]>) {
      expect(endpointRequiresOperatorKey(path, method), `${method} ${path}`).toBe(false);
      expect(classifyEndpoint(path, method)).toBe("public-compute");
    }
    expect(classifyEndpoint("/v1/scan/dependencies/ecosystems", "GET")).toBe("public-read");

    // JWT-authenticated tenant routes are a distinct class: the backend
    // enforces Bearer JWT + RBAC, so the proxy must forward Authorization
    // and never attach the server-side admin API key.
    for (const [path, method] of [
      ["/v1/enterprise/projects", "GET"],
      ["/v1/enterprise/projects", "POST"],
      ["/v1/enterprise/auth/login", "POST"],
      ["/v1/billing/onboard", "POST"],
      ["/v1/billing/checkout", "POST"],
      ["/v1/billing/subscription", "GET"],
    ] as Array<[string, string]>) {
      expect(classifyEndpoint(path, method), `${method} ${path}`).toBe("tenant");
      expect(endpointRequiresOperatorKey(path, method), `${method} ${path}`).toBe(false);
    }
  });

  it("invariant #1: every backend requireApiKey route is proxy-classified operator", () => {
    // CTO-H: the policy test above checks a manual list + UI-referenced paths.
    // That is how the Stage-1/2 routes slipped through as `public-compute` while
    // the backend gated them with `requireApiKey`. Scan the backend route
    // registrations directly so the two sides cannot drift again.
    const routesDir = join(process.cwd(), "..", "backend", "src", "routes");
    const files = readdirSync(routesDir).filter((f) => f.endsWith(".ts"));
    const requireApiKeyRoutes: [string, string, string][] = [];
    for (const file of files) {
      const raw = readFileSync(join(routesDir, file), "utf8");
      // Strip comments so doc prose mentioning requireApiKey cannot create a
      // false positive for a neighbouring route.
      const code = raw
        .replace(/\/\*[\s\S]*?\*\//g, " ")
        .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
      const re = /app\.(get|post|put|patch|delete)\(\s*"(\/[^"]+)"/g;
      const hits: Array<{ start: number; end: number; method: string; path: string }> = [];
      let m: RegExpExecArray | null;
      while ((m = re.exec(code))) {
        hits.push({ start: m.index, end: re.lastIndex, method: m[1].toUpperCase(), path: m[2] });
      }
      for (let i = 0; i < hits.length; i++) {
        const chunk = code.slice(hits[i].end, i + 1 < hits.length ? hits[i + 1].start : hits[i].end + 2500);
        const head = chunk.slice(0, 1200);
        if (/preHandler:\s*(requireApiKey\b|\[requireApiKey\b|requireApiKeyOrEnterprise\b|\[requireApiKeyOrEnterprise\b|operatorWrite\b)/.test(head)) {
          requireApiKeyRoutes.push([hits[i].path, hits[i].method, file]);
        }
      }
    }
    expect(requireApiKeyRoutes.length).toBeGreaterThan(20);
    for (const [path, method, file] of requireApiKeyRoutes) {
      const cls = classifyEndpoint(path, method);
      // `operator` is the required class; `null` is acceptable ONLY as
      // default-deny (deliberately unproxied, e.g. the retired GET /v1/plans/:did).
      // A `public-*` or `tenant` class would lend the server admin key to a
      // protected route — the exact CTO-A bug.
      expect(
        cls === "operator" || cls === null,
        `${method} ${path} (${file}) is requireApiKey-gated but proxy-classified ${String(cls)}`,
      ).toBe(true);
    }
  });

  it("classifies certification issuance as operator and its public halves as open", () => {
    // Issuance signs an attestation under the platform identity, so it needs
    // the caller's own key — the proxy must never attach the server key.
    expect(classifyEndpoint("/v1/certify", "POST")).toBe("operator");
    expect(endpointRequiresOperatorKey("/v1/certify", "POST")).toBe(true);
    // Public verification and the policy catalogue stay reachable anonymously.
    expect(classifyEndpoint("/v1/certify/verify", "POST")).toBe("public-compute");
    expect(endpointRequiresOperatorKey("/v1/certify/verify", "POST")).toBe(false);
    expect(classifyEndpoint("/v1/certify/policies", "GET")).toBe("public-read");
    // The issuer identity endpoint is what an auditor pins, so it must be
    // reachable without a key — otherwise pinning is impossible out of band.
    expect(classifyEndpoint("/v1/certify/issuer", "GET")).toBe("public-read");
    expect(endpointRequiresOperatorKey("/v1/certify/issuer", "GET")).toBe(false);
    expect(classifyEndpoint("/v1/certify/issuer", "POST")).toBeNull();
    // Longest prefix wins: the broad issuer rule must not swallow verification.
    expect(matchRouteRule("/v1/certify/verify")?.prefix).toBe("/v1/certify/verify");
    // Methods are still constrained on the open paths.
    expect(classifyEndpoint("/v1/certify/policies", "POST")).toBeNull();
    expect(classifyEndpoint("/v1/certify/verify", "GET")).toBeNull();
  });

  it("has no duplicate or shadowing rules", () => {
    const seen = new Set<string>();
    for (const rule of ROUTE_POLICY) {
      const identity = `${rule.prefix}|${[...rule.methods].sort().join(",")}`;
      expect(seen.has(identity), `duplicate rule ${identity}`).toBe(false);
      seen.add(identity);
      expect(rule.methods.size, `rule ${rule.prefix} has no methods`).toBeGreaterThan(0);
    }
  });

  it("validates operator key shape", () => {
    expect(isValidOperatorKeyShape("abc123")).toBe(true);
    expect(isValidOperatorKeyShape("")).toBe(false);
    expect(isValidOperatorKeyShape("k".repeat(MAX_OPERATOR_KEY_LENGTH + 1))).toBe(false);
    expect(isValidOperatorKeyShape("bad\nkey")).toBe(false);
    expect(isValidOperatorKeyShape("bad\u0000key")).toBe(false);
  });
});
