/**
 * Route authorization policy for the same-origin API proxy (`app/api/[...path]`).
 *
 * WHY THIS MODULE EXISTS
 * ----------------------
 * Before this module the policy lived inline in the proxy route, and the UI
 * had no way to know what the proxy would expose. The result was a real defect:
 * the shipped scanner dashboard, the GPU panels, the planner panel and the
 * vendor attestation form all called endpoints the proxy denied by default, so
 * those controls returned 403 in every deployment that used the documented
 * same-origin proxy — while the UI unit tests stubbed `fetch` and never saw it.
 *
 * The policy is now a single exported source of truth consumed by BOTH:
 *   1. the proxy route handler, which enforces it, and
 *   2. the UI (`lib/api.ts` + `components/operator-access.tsx`), which uses it
 *      to render honest states ("operator access required") instead of offering
 *      controls that cannot work.
 *
 * `route.test.ts` asserts the enforcement side; `api-route-policy.test.ts`
 * asserts that every endpoint the UI references is classified here, so the two
 * halves cannot drift apart again.
 *
 * AUTHORIZATION CLASSES
 * ---------------------
 *  - `public-read`     GET-only, safe to expose to anonymous browsers. The
 *                      proxy attaches the server-side key when configured.
 *  - `public-compute`  Stateless, filesystem-free compute every visitor may
 *                      use without an account: scoring, evaluation, and
 *                      verification. The backend leaves these open (no
 *                      `requireApiKey`), so the server key the proxy attaches
 *                      is inert — it grants nothing the route does not
 *                      already allow anonymously. Every public-compute route
 *                      MUST stay backend-open; if a route gains
 *                      `requireApiKey`, it must move to `operator` here.
 *  - `tenant`          Routes protected by the backend's own enterprise
 *                      Bearer JWT + RBAC middleware (or self-serve billing
 *                      onboarding/webhooks). The proxy forwards `Authorization`
 *                      and NEVER attaches the server-side admin key, so the
 *                      route enforces tenant auth itself.
 *  - `operator`        Routes the backend gates with `requireApiKey`. The
 *                      proxy NEVER attaches the server-side admin key to
 *                      these routes — doing so (the pre-2026-12-12 demo
 *                      posture) lent every anonymous visitor the full admin
 *                      credential: filesystem scans over
 *                      QTRUST_SCAN_ALLOWED_ROOTS, evidence-chain appends,
 *                      planner/GPU compute and scan-history reads. A caller
 *                      must present its own credential — a raw key via
 *                      `x-qtrust-api-key`, or (preferred) a short-lived
 *                      session token via `x-qtrust-session` — which the proxy
 *                      forwards as `x-api-key`. Anonymous callers get 403
 *                      `operator_key_required` and the UI prompts.
 */

export type RouteClass = "public-read" | "public-compute" | "tenant" | "operator";

export interface RouteRule {
  /** Exact path or segment prefix (a rule ending in "/" is a segment prefix). */
  readonly prefix: string;
  readonly methods: ReadonlySet<string>;
  readonly routeClass: RouteClass;
}

/**
 * Header the browser uses to present its own operator key to the proxy.
 *
 * Distinct from the backend's `x-api-key` on purpose: the proxy always controls
 * what actually reaches the backend, so a caller can never impersonate the
 * server-side admin key by sending `x-api-key` directly.
 */
export const OPERATOR_KEY_HEADER = "x-qtrust-api-key";

/**
 * Header the browser uses to present a short-lived operator session token to
 * the proxy, after the raw key was exchanged once at `/v1/auth/session`.
 *
 * WHY a separate header (instead of reusing `x-qtrust-api-key`)
 * -------------------------------------------------------------
 * After the exchange the browser must never hold or send the raw key again —
 * that is the entire XSS-surface reduction (TM-FE-03). The proxy accepts
 * either header on operator routes (session preferred) and forwards whichever
 * was presented as the backend's `x-api-key`; the backend's `requireApiKey`
 * accepts a static key or a session token in that single upstream header, so
 * the browser-only distinction never leaks past the proxy.
 */
export const OPERATOR_SESSION_HEADER = "x-qtrust-session";

/** Error code returned by the proxy when an operator route is hit anonymously. */
export const OPERATOR_KEY_REQUIRED_CODE = "operator_key_required";

/** Longest accepted operator key; longer values are rejected outright. */
export const MAX_OPERATOR_KEY_LENGTH = 512;

const GET: ReadonlySet<string> = new Set(["GET"]);
const POST: ReadonlySet<string> = new Set(["POST"]);
const GET_POST: ReadonlySet<string> = new Set(["GET", "POST"]);
const ENTERPRISE_CRUD: ReadonlySet<string> = new Set(["GET", "POST", "PATCH", "DELETE"]);

/**
 * Every entry is (exact path or segment prefix) -> authorization class.
 * Checked against the path AFTER `/api`; parameter segments are matched by
 * prefix up to the parameter boundary. Longest matching prefix wins.
 *
 * Keep this list identical in intent to the backend's auth matrix — a test
 * asserts the proxy covers every route the UI actually calls.
 */
export const ROUTE_POLICY: readonly RouteRule[] = [
  // ---- Bare backend health check (outside /v1) ----
  { prefix: "/health", methods: GET, routeClass: "public-read" },

  // ---- Public reads (dashboards + public verification pages) ----
  { prefix: "/v1/assets/", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/health", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/orgs/", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/vendors/", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/schemas/", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/policies/", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/revocation/", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/trust-anchors/", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/products/", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/migrations/", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/relay/nonce/", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/relay/cbom-nonce/", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/relay/audit-nonce/", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/certify/policies", methods: GET, routeClass: "public-read" },
  // Which key the platform currently signs with — public so an auditor can pin
  // a trust anchor before a bundle ever arrives (see docs/runbook).
  { prefix: "/v1/certify/issuer", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/evidence/ledger", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/trust-ledger", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/tx/", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/passport/", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/pqc/benchmark", methods: GET, routeClass: "public-read" },

  // ---- Stateless compute (no writes, no filesystem, backend-open) ----
  // NOTE: /v1/evaluate moved to `operator` (QT-14): the backend now gates
  // it with requireApiKey, and invariant #1 forbids public-* on gated routes.
  { prefix: "/v1/risk/score", methods: POST, routeClass: "public-compute" },
  { prefix: "/v1/risk/summary", methods: POST, routeClass: "public-compute" },
  { prefix: "/v1/compliance/evaluate", methods: POST, routeClass: "public-compute" },
  { prefix: "/v1/compliance/full-report", methods: POST, routeClass: "public-compute" },
  { prefix: "/v1/credentials/verify", methods: POST, routeClass: "public-compute" },
  { prefix: "/v1/evidence/verify", methods: POST, routeClass: "public-compute" },
  { prefix: "/v1/certify/verify", methods: POST, routeClass: "public-compute" },

  // ---- Anonymous compute that stays public ----
  { prefix: "/v1/roadmap/generate", methods: POST, routeClass: "public-compute" },
  { prefix: "/v1/passport", methods: POST, routeClass: "public-compute" },
  { prefix: "/v1/pqc/verify", methods: POST, routeClass: "public-compute" },
  { prefix: "/v1/advise", methods: POST, routeClass: "public-compute" },
  // Stage 1 Core Engine + backend-open Stage 2 AI helpers (no requireApiKey).
  // NOTE: `/v1/scan/dependencies` POST and `/v1/ai/codebert/classify`,
  // `/v1/ai/dependencies/analyze` ARE `requireApiKey`-gated on the backend, so
  // they are `operator` (below). Only genuinely backend-open routes stay here —
  // invariant #1 forbids a `public-*` class on any requireApiKey route.
  { prefix: "/v1/scan/dependencies/ecosystems", methods: GET, routeClass: "public-read" },
  { prefix: "/v1/engine/", methods: GET_POST, routeClass: "public-compute" },
  { prefix: "/v1/ai/recommendations", methods: POST, routeClass: "public-compute" },
  { prefix: "/v1/ai/migrate/assist", methods: POST, routeClass: "public-compute" },
  // Enterprise & billing endpoints enforce their own Bearer JWT + RBAC (or
  // signed billing webhook) on the backend. They are `tenant` class so the
  // proxy forwards Authorization and never lends the server admin key.
  { prefix: "/v1/enterprise/", methods: ENTERPRISE_CRUD, routeClass: "tenant" },
  { prefix: "/v1/billing/", methods: GET_POST, routeClass: "tenant" },
  // GET is deliberately allowed here: a read-only liveness probe that reports
  // which planner implementation is serving plans. `public-read` keeps it
  // observable from a browser and from the production canary, and it exposes
  // no plan data. POST stays on the compute class for planning itself.
  { prefix: "/v1/planner/health", methods: GET, routeClass: "public-read" },

  // ---- Operator surface: requires the caller's own API key ----
  // Every route below is `requireApiKey`-gated at the backend, so the proxy
  // must never lend it the server admin key (pre-2026-12-12 this lent
  // anonymous visitors filesystem scans, evidence appends, planner/GPU
  // compute and scan-history reads — F1). In dev (no key configured,
  // non-production) the proxy's dev-open path keeps the local demo working.
  { prefix: "/v1/stats", methods: GET, routeClass: "operator" },
  { prefix: "/v1/scan/", methods: POST, routeClass: "operator" },
  { prefix: "/v1/ai/codebert/classify", methods: POST, routeClass: "operator" },
  { prefix: "/v1/ai/dependencies/analyze", methods: POST, routeClass: "operator" },
  { prefix: "/v1/scan/dependencies", methods: POST, routeClass: "operator" },
  // The two Stage-2 AI routes below run the CodeBERTa classifier / dependency
  // blast-radius engine and are requireApiKey-gated at the backend.
  { prefix: "/v1/ai/", methods: GET_POST, routeClass: "operator" },
  { prefix: "/v1/evidence/create", methods: POST, routeClass: "operator" },
  { prefix: "/v1/plans", methods: POST, routeClass: "operator" },
  { prefix: "/v1/plan/objective", methods: POST, routeClass: "operator" },
  { prefix: "/v1/gpu/", methods: GET_POST, routeClass: "operator" },
  { prefix: "/v1/assurance/report", methods: POST, routeClass: "operator" },
  { prefix: "/v1/relay/", methods: POST, routeClass: "operator" },
  { prefix: "/v1/write/", methods: POST, routeClass: "operator" },
  { prefix: "/v1/webhooks/", methods: GET_POST, routeClass: "operator" },
  { prefix: "/v1/credentials/issue", methods: POST, routeClass: "operator" },
  { prefix: "/v1/evaluate", methods: POST, routeClass: "operator" },
  // Issuance signs a platform-identity attestation, so anonymous visitors must
  // not mint bundles. Verification (`/v1/certify/verify`, above) stays public.
  { prefix: "/v1/certify", methods: POST, routeClass: "operator" },
  // Operator session management: the one-shot exchange of a raw key for a
  // short-lived session token (exact path) and its revocation endpoints
  // (segment prefix covers /revoke and /revoke-all). Both are operator-class:
  // the exchange presents the raw key as `x-qtrust-api-key` and revocation
  // presents the session token as `x-qtrust-session` — the proxy forwards
  // either upstream as `x-api-key` and never the server admin key. The exact
  // rule exists so `GET /v1/auth/session` (session introspection) stays
  // default-deny even if the backend grows one.
  { prefix: "/v1/auth/session", methods: POST, routeClass: "operator" },
  { prefix: "/v1/auth/session/", methods: POST, routeClass: "operator" },
];

/**
 * Longest-prefix match. Longest wins so `/v1/relay/nonce/:did` (public read)
 * stays reachable despite the broader `/v1/relay/` operator rule.
 * NOTE: GET /v1/plans/:did was retired (R1 — the planner is stateless and
 * never implemented it), so there is intentionally no public-read rule for it.
 */
export function matchRouteRule(pathName: string): RouteRule | null {
  let best: RouteRule | null = null;
  for (const rule of ROUTE_POLICY) {
    // Prefixes represent route segments, not arbitrary strings. Without the
    // boundary check, `/v1/stats-private` would inherit `/v1/stats` access.
    const matches = rule.prefix.endsWith("/")
      ? pathName.startsWith(rule.prefix)
      : pathName === rule.prefix || pathName.startsWith(`${rule.prefix}/`);
    if (matches && (best === null || rule.prefix.length > best.prefix.length)) {
      best = rule;
    }
  }
  return best;
}

/** Authorization class for a path+method, or null when the path is not exposed. */
export function classifyEndpoint(pathName: string, method: string): RouteClass | null {
  const rule = matchRouteRule(pathName);
  if (!rule) return null;
  if (!rule.methods.has(method.toUpperCase())) return null;
  return rule.routeClass;
}

/**
 * True when the endpoint exists but the caller must present its own operator
 * key. UI controls use this to show an "operator access required" state rather
 * than a button that always fails.
 */
export function endpointRequiresOperatorKey(pathName: string, method: string): boolean {
  return classifyEndpoint(pathName, method) === "operator";
}

/** Basic shape validation for a caller-supplied key (defence in depth). */
export function isValidOperatorKeyShape(key: string): boolean {
  if (key.length === 0 || key.length > MAX_OPERATOR_KEY_LENGTH) return false;
  // Reject control characters so a key cannot inject headers downstream.
  return !/[\u0000-\u001f\u007f]/.test(key);
}
