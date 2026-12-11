/**
 * Backend API client used by the frontend.
 *
 * Browser requests go through the same-origin Next.js proxy. The proxy forwards
 * to the Fastify backend using server-only configuration.
 */
import {
  OPERATOR_KEY_HEADER,
  OPERATOR_KEY_REQUIRED_CODE,
  OPERATOR_SESSION_HEADER,
  classifyEndpoint,
  matchRouteRule,
} from "@/lib/api-route-policy";
import { getOperatorKey } from "@/lib/operator-key";
import { clearOperatorSession, getOperatorSession } from "@/lib/operator-session";

// Browser API calls use the same-origin Next.js proxy. For public routes the
// proxy attaches the server-only QTRUST_API_KEY; for operator routes it forwards
// the caller's own credential — a short-lived session token when one exists,
// the raw key as a fallback, nothing when anonymous (see lib/api-route-policy.ts).
export const API_BASE_URL = "/api";

/**
 * Thrown when an endpoint requires the caller's own operator key and none —
 * or an invalid one — was presented. Callers should render an operator-access
 * prompt rather than a generic error.
 */
export class OperatorKeyRequiredError extends Error {
  readonly endpoint: string;

  constructor(endpoint: string, message?: string) {
    super(
      message ??
        `Operator access required for ${endpoint}. Add your Q-Trust API key to continue.`,
    );
    this.name = "OperatorKeyRequiredError";
    this.endpoint = endpoint;
  }
}

/**
 * Non-2xx backend response. Extends Error so existing `instanceof Error`
 * handlers keep working, while UI can branch on `status` (e.g. 503 planner
 * busy vs 422 bad CBOM) instead of pattern-matching the message.
 */
export class ApiError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, detail: string) {
    super(`API ${status}: ${detail || "request failed"}`);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
  }
}

/** True when this path+method is on the privileged (operator) surface. */
export function endpointNeedsOperatorKey(path: string, method: string): boolean {
  return classifyEndpoint(path, method) === "operator";
}

async function readErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: string; detail?: string };
    return body.detail ?? body.error ?? "";
  } catch {
    try {
      return await response.text();
    } catch {
      return "";
    }
  }
}

/**
 * Shared response handling: turns the proxy's operator-key rejection into a
 * typed error so UI can react, and keeps other failures as plain Errors.
 */
async function handleResponse<T>(response: Response, path: string): Promise<T> {
  if (response.ok) return (await response.json()) as T;

  if (response.status === 403) {
    let code: string | undefined;
    try {
      code = ((await response.clone().json()) as { code?: string }).code;
    } catch {
      code = undefined;
    }
    if (code === OPERATOR_KEY_REQUIRED_CODE) {
      // Stale session self-heal: the token died server-side (expired, revoked,
      // or the backend restarted and forgot it), so keeping it in storage would
      // make every retry fail identically. Clearing it here drops the browser
      // back to anonymous — the inline operator prompt then renders its key
      // field, and a fresh exchange restores access without a reload.
      clearOperatorSession();
      throw new OperatorKeyRequiredError(`${path}`);
    }
  }

  const detail = await readErrorMessage(response);
  throw new ApiError(response.status, detail);
}


const DEFAULT_BACKEND_ORIGIN = "http://localhost:3001";

/**
 * Backend origin for server-side calls. Mirrors `backendUrl()` in
 * `app/api/[...path]/route.ts` so a server-rendered request and a proxied
 * browser request reach the same upstream.
 */
function backendOrigin(): string {
  return (
    process.env.QTRUST_BACKEND_URL ??
    process.env.NEXT_PUBLIC_QTRUST_API_URL ??
    DEFAULT_BACKEND_ORIGIN
  ).replace(/\/$/, "");
}

/** Server-side admin key — same resolution order as the proxy route. */
function serverApiKey(): string | undefined {
  const single = process.env.QTRUST_API_KEY?.trim();
  if (single) return single;
  return process.env.QTRUST_API_KEYS?.split(",")[0]?.trim() || undefined;
}

/**
 * Build the URL and auth headers for a backend path, per runtime.
 *
 * There are two callers of this module and they need different things:
 *
 *   - Browser: the same-origin `/api` proxy. The server-only key never reaches
 *     the client bundle and the CSP's `connect-src 'self'` stays sufficient.
 *
 *   - Server (RSC / SSR): the backend origin directly. `API_BASE_URL` is
 *     relative (`/api`), and Node's `fetch` cannot parse a relative URL — it
 *     throws `TypeError: Failed to parse URL`. Because this module is imported
 *     by server components (`/v/[id]` is one), the relative form was the only
 *     strategy available and every server render of those routes died with a
 *     500 before it could render anything.
 *
 * Resolving to the backend origin on the server also avoids a self-request back
 * through our own proxy, which would require the deployment to know its own
 * public origin during SSR.
 */
export type ApiRuntime = "browser" | "server";

/**
 * Pure URL/header construction for a backend path.
 *
 * Split out from the runtime detection below so both branches are directly
 * unit-testable — the server branch is the one that broke `/v/[id]`, and it is
 * unreachable from a jsdom test (which always has a `window`).
 *
 * The invariants worth asserting:
 *   - server URLs are absolute (relative ones throw in Node's `fetch`);
 *   - the server-only admin key is used on the server and the caller's own
 *     credential in the browser, never swapped; and
 *   - in the browser, the caller's credential is scoped to the operator route
 *     class ONLY (see `lib/api-route-policy.ts`): public reads and public
 *     compute carry neither header, so a stored key can no longer ride on
 *     every request the page makes. On operator routes the short-lived
 *     session token is preferred (`x-qtrust-session`); the raw key is the
 *     fallback when the exchange was unavailable, and neither header is sent
 *     when the caller is anonymous — the proxy answers 403
 *     `operator_key_required` and the UI prompts.
 */
export function resolveApiRequest(
  path: string,
  runtime: ApiRuntime,
  options: {
    backendOrigin: string;
    serverApiKey?: string;
    operatorKey?: string | null;
    operatorSession?: { token: string } | null;
  },
): { url: string; headers: Record<string, string> } {
  if (runtime === "browser") {
    // Endpoint helpers append query strings (`?version=…`); the policy matches
    // on segments, so strip the query before classifying.
    const routePath = path.split("?")[0];
    const rule = matchRouteRule(routePath);
    const headers: Record<string, string> = {};
    if (rule?.routeClass === "operator") {
      if (options.operatorSession?.token) {
        // Session preferred: the raw key is gone (or irrelevant) once exchanged.
        headers[OPERATOR_SESSION_HEADER] = options.operatorSession.token;
      } else if (options.operatorKey) {
        // Fallback: the session service was unavailable, so the raw key is
        // still the caller's credential — exactly the pre-session behaviour.
        headers[OPERATOR_KEY_HEADER] = options.operatorKey;
      }
    }
    return { url: `${API_BASE_URL}${path}`, headers };
  }
  return {
    url: `${options.backendOrigin.replace(/\/$/, "")}${path}`,
    headers: options.serverApiKey ? { "x-api-key": options.serverApiKey } : {},
  };
}

function resolveRequest(path: string): {
  url: string;
  headers: Record<string, string>;
} {
  return resolveApiRequest(
    path,
    typeof window === "undefined" ? "server" : "browser",
    {
      backendOrigin: backendOrigin(),
      serverApiKey: serverApiKey(),
      // `getOperatorKey`/`getOperatorSession` are no-ops on the server (both
      // guard on `window`), so server renders can never attach a caller
      // credential.
      operatorKey: getOperatorKey(),
      operatorSession: getOperatorSession(),
    },
  );
}

/** POST JSON to the backend, attaching the operator key if set. */
export async function apiPostJson<T>(
  path: string,
  body: unknown,
  init?: RequestInit,
): Promise<T> {
  const { url, headers } = resolveRequest(path);
  const response = await fetch(url, {
    method: "POST",
    ...init,
    headers: {
      "content-type": "application/json",
      ...headers,
      ...(init?.headers ?? {}),
    },
    body: JSON.stringify(body),
  });
  return handleResponse<T>(response, path);
}

/** GET JSON from the backend, attaching the operator key if set. */
export async function apiGetJson<T>(path: string, init?: RequestInit): Promise<T> {
  const { url, headers } = resolveRequest(path);
  const response = await fetch(url, {
    ...init,
    headers: {
      accept: "application/json",
      ...headers,
      ...(init?.headers ?? {}),
    },
  });
  return handleResponse<T>(response, path);
}

// Documentation is a public resource and can remain on the direct API origin.
export const API_DOCS_URL =
  process.env.NEXT_PUBLIC_QTRUST_API_URL ?? "http://localhost:3001";

export interface AssetInfo {
  asset_id: string;
  org_did: string;
  cbom_hash: string;
  metadata_uri: string;
  timestamp: number;
  last_updated: number;
  active: boolean;
}

export interface AssetVerification {
  asset_id: string;
  exists: boolean;
  active: boolean;
  org_did: string;
  chain_id: number;
  chain_name: string;
  verified_at: number;
}

export interface VendorAttestationInfo {
  attestation_id: string;
  vendor_did: string;
  product_id: string;
  version: string;
  algorithm: string;
  supported: boolean;
  evidence_uri: string;
  timestamp: number;
  revoked: boolean;
}

export interface MigrationProgressInfo {
  org_address: string;
  total_migrations: number;
  verified_migrations: number;
  unverified_migrations: number;
  fetched_at: number;
  // Indexer-enhanced fields (optional — present when served from Postgres)
  asset_count?: number;
  attestation_count?: number;
}

export interface MigrationInfo {
  migration_id: string;
  asset_id: string;
  org_did: string;
  from_algorithm: string;
  to_algorithm: string;
  evidence_hash: string;
  evidence_uri: string;
  timestamp: number;
  verified: boolean;
}

export interface LatestAuditInfo {
  org_address: string;
  exists: boolean;
  result: string;
  result_code: number;
  timestamp: number;
}

export interface OrgMigrationsResponse {
  org: string;
  progress: MigrationProgressInfo;
  migrations: MigrationInfo[];
  latest_audit: LatestAuditInfo;
}

// Backend may return paginated shape ({ items, total, ... }) for org assets/vendors.
// These interfaces capture both the legacy flat array shape and the paginated
// Page shape so the frontend can handle either without breaking (schema drift guard).
export interface Paginated<T> {
  items: T[];
  total: number;
  offset: number;
  limit: number;
}

export interface VendorAttestationsResponse {
  vendor: string;
  count: number;
  attestations: VendorAttestationInfo[];
  // Paginated alternative (new backend shape: vendor + Page)
  items?: VendorAttestationInfo[];
  total?: number;
}

export interface ProductSupportInfo {
  supported: boolean;
  vendor_did: string;
  attestation_id: string | null;
}

/**
 * Shared request helper for the typed read endpoints. Uses `resolveRequest`
 * because several of these are called from server components as well as from
 * the browser.
 */
/**
 * Read timeout for GET-style API calls.
 *
 * Without it a slow upstream blocked the server render of /v/[id] indefinitely:
 * the navigation never settled, so the page could not reach its own
 * "record could not be reached" state. Every route that goes through
 * `apiFetch` is an indexer/RPC read, so a 15 s ceiling is generous; long
 * compute calls go through `apiPostJson` and keep their own budget.
 */
const API_READ_TIMEOUT_MS = 15_000;

async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const { url, headers } = resolveRequest(path);
  let response: Response;
  try {
    response = await fetch(url, {
      ...init,
      signal: init?.signal ?? AbortSignal.timeout(API_READ_TIMEOUT_MS),
      headers: {
        "Content-Type": "application/json",
        ...headers,
        ...(init?.headers ?? {}),
      },
    });
  } catch (err) {
    const name = (err as { name?: string } | null)?.name ?? "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new Error(`Upstream timed out after ${API_READ_TIMEOUT_MS}ms: ${path}`);
    }
    throw err;
  }
  return handleResponse<T>(response, path);
}

/** Fetch an asset by ID (read-only, cacheable). */
export function fetchAsset(assetId: string): Promise<AssetInfo> {
  return apiFetch<AssetInfo>(`/v1/assets/${encodeURIComponent(assetId)}`);
}

/** Verify an asset's status (read-only). */
export function fetchAssetVerification(assetId: string): Promise<AssetVerification> {
  return apiFetch<AssetVerification>(`/v1/assets/${encodeURIComponent(assetId)}/verify`);
}

/** Fetch all attestations posted by a vendor. Resilient to paginated vs legacy shape (schema drift). */
export async function fetchVendorAttestations(
  vendorAddress: string,
): Promise<VendorAttestationsResponse> {
  const raw = await apiFetch<Record<string, unknown> & VendorAttestationsResponse & Paginated<VendorAttestationInfo>>(
    `/v1/vendors/${encodeURIComponent(vendorAddress)}/attestations`,
  );
  // New shape: { vendor, items, total, offset, limit } — normalize to legacy { vendor, count, attestations }
  if (Array.isArray((raw as unknown as { items?: unknown }).items)) {
    const items = (raw as unknown as { items: VendorAttestationInfo[] }).items;
    const total = (raw as unknown as { total?: number }).total ?? items.length;
    return {
      vendor: (raw as unknown as { vendor: string }).vendor ?? vendorAddress,
      count: total,
      attestations: items,
      items,
      total,
    };
  }
  // Legacy shape already has attestations/count — ensure both fields present
  const attestations = Array.isArray(raw.attestations) ? raw.attestations : [];
  const count = typeof raw.count === "number" ? raw.count : attestations.length;
  return { vendor: raw.vendor ?? vendorAddress, count, attestations };
}

/** Fetch an org's migration progress. Handles migrations as array vs Page (schema drift). */
export async function fetchOrgMigrations(orgAddress: string): Promise<OrgMigrationsResponse> {
  const raw = await apiFetch<Record<string, unknown> & OrgMigrationsResponse & { migrations?: unknown }>(
    `/v1/orgs/${encodeURIComponent(orgAddress)}/migrations`,
  );
  let migrations: MigrationInfo[] = [];
  const m = (raw as unknown as { migrations?: unknown }).migrations;
  if (Array.isArray(m)) {
    migrations = m as MigrationInfo[];
  } else if (m && typeof m === "object" && Array.isArray((m as { items?: unknown }).items)) {
    migrations = (m as Paginated<MigrationInfo>).items;
  }
  return {
    org: (raw as unknown as { org: string }).org ?? orgAddress,
    progress: (raw as unknown as { progress: MigrationProgressInfo }).progress,
    migrations,
    latest_audit: (raw as unknown as { latest_audit: LatestAuditInfo }).latest_audit,
  };
}

/** Fetch the assets registered by an org (full records). Handles array vs paginated Page. */
export async function fetchOrgAssets(orgAddress: string): Promise<AssetInfo[]> {
  const raw = await apiFetch<unknown>(`/v1/orgs/${encodeURIComponent(orgAddress)}/assets`);
  if (Array.isArray(raw)) return raw as AssetInfo[];
  if (raw && typeof raw === "object") {
    const r = raw as Record<string, unknown>;
    if (Array.isArray(r.items)) return r.items as AssetInfo[];
    if (Array.isArray(r.assets)) return r.assets as AssetInfo[];
    // Some indexer responses nest under "assets" key
    if (Array.isArray((r as unknown as { data?: unknown }).data)) return (r as unknown as { data: AssetInfo[] }).data;
  }
  return [];
}

/** Check whether a product+version supports a PQC algorithm on-chain. */
export function checkProductSupport(
  productId: string,
  version: string,
  algorithm: string,
): Promise<{ supported: boolean; vendor_did: string; attestation_id: string | null }> {
  return apiFetch(
    `/v1/products/${encodeURIComponent(productId)}/support?version=${encodeURIComponent(version)}&algorithm=${encodeURIComponent(algorithm)}`,
  );
}

/** Fetch a vendor's current EIP-712 nonce for gasless attestations. */
export async function fetchVendorNonce(vendorAddress: string): Promise<number> {
  const data = await apiFetch<{ nonce: string }>(
    `/v1/relay/nonce/${encodeURIComponent(vendorAddress)}`,
  );
  return Number(data.nonce);
}

/** Submit a gasless EIP-712 attestation through the backend relayer. */
export async function relayAttestation(payload: {
  productId: string;
  version: string;
  algorithm: string;
  supported: boolean;
  evidenceURI: string;
  nonce: number;
  signature: string;
}): Promise<{ txHash: string; vendorDid: string; attestationId: string }> {
  // The same-origin proxy authorizes this route with the caller's own key
  // (see lib/api-route-policy.ts): it never attaches the server-side admin key
  // to relayer submissions. `apiPostJson` supplies the operator key when set.
  return apiPostJson<{ txHash: string; vendorDid: string; attestationId: string }>(
    "/v1/relay/attestation",
    payload,
  );
}

/** Request a migration plan from the AI planner (via the backend proxy). */
export async function fetchMigrationPlan(payload: {
  cbom: Record<string, unknown>;
  deadline?: string;
}): Promise<{
  migration_order: Array<{
    rank: number;
    asset_id: string;
    algorithm: string;
    criticality: string;
    pqc_ready: boolean;
    risk_score: number;
    migrate_days: number;
  }>;
  schedule?: {
    feasible: boolean;
    days_available: number;
    total_effort_days: number;
    suggested_daily_rate: number | null;
    windows: Array<{ asset_id: string; start: string; end: string }>;
  } | null;
  total_assets: number;
}> {
  return apiPostJson<{
    migration_order: Array<{
      rank: number;
      asset_id: string;
      algorithm: string;
      criticality: string;
      pqc_ready: boolean;
      risk_score: number;
      migrate_days: number;
    }>;
    schedule?: {
      feasible: boolean;
      days_available: number;
      total_effort_days: number;
      suggested_daily_rate: number | null;
      windows: Array<{ asset_id: string; start: string; end: string }>;
    } | null;
    total_assets: number;
  }>("/v1/plans", payload);
}

/**
 * Scan a public GitHub repository (server-side archive ingestion).
 *
 * The backend only talks to codeload.github.com and caps the archive at 5 MB;
 * this call is `public-compute`, so the proxy attaches the server key.
 */
export function scanRepository<TFinding = Record<string, unknown>>(payload: {
  repo: string;
  ref?: string;
  scanType?: "source" | "manifests" | "full";
}): Promise<{
  repo: string;
  ref?: string;
  scanType: string;
  timestamp: string;
  filesScanned?: number;
  detector?: Record<string, string>;
  findings: TFinding[];
}> {
  return apiPostJson("/v1/scan/repo", payload);
}

/** Scan a pasted code snippet in-process (no filesystem or GitHub archive needed). */
export function scanSnippet<TFinding = Record<string, unknown>>(payload: {
  code: string;
  filename?: string;
  language?: string;
}): Promise<{
  target: string;
  scanType: "snippet";
  language: string;
  linesScanned: number;
  findings: TFinding[];
  detector?: Record<string, unknown>;
  timestamp: string;
}> {
  return apiPostJson("/v1/scan/snippet", payload);
}

export interface ObjectiveLaneStep {
  rank: number;
  asset_id: string;
  algorithm: string;
  host?: string;
  criticality?: string;
  pqc_ready?: boolean;
  duration_days: number;
  completion_day: number;
  exposure_weight: number;
  why?: {
    qrd_share: number;
    smith_ratio: number;
    unlocks: number;
    neighbor_swap_delta_qrd: number | null;
  };
}

export interface ObjectivePlanLane {
  strategy: string;
  description: string;
  total_qrd: number;
  qrd_ratio_vs_optimal: number;
  makespan_days: number;
  schedule: ObjectiveLaneStep[];
}

export interface ParetoFrontierPoint {
  parallel_tracks: number;
  makespan_days: number;
  total_qrd: number;
  estimated_cost_usd: number;
  qrd_reduction_pct: number;
}

export interface ObjectivePlanResponse {
  objective: string;
  sim_spec_version: string;
  planner_mode?: string;
  solver?: string;
  honesty_note: string;
  n_assets: number;
  qrd_optimal: number;
  plans: ObjectivePlanLane[];
  pareto_frontier?: ParetoFrontierPoint[];
}

/** Request an outcome-optimized migration plan + Pareto trade-off frontier. */
export function fetchObjectivePlan(payload: {
  cbom: Record<string, unknown>;
  deps?: { edges?: Array<[number, number]> };
  beam_width?: number;
  daily_rate?: number;
}): Promise<ObjectivePlanResponse> {
  return apiPostJson<ObjectivePlanResponse>("/v1/plan/objective", payload);
}

export interface EvidenceLedgerEntry {
  version: string;
  data: {
    scanResultHash?: string;
    scanTarget?: string;
    findingsCount?: number;
    timestamp?: string;
    [key: string]: unknown;
  };
  integrityHash: string;
  previousHash: string;
  chainIndex: number;
}

export interface TrustLedgerSnapshot {
  chain: { id: number; name: string; explorer_url: string };
  contracts: {
    total_protocol_contracts: number;
    app_wired_contracts: number;
    configured_count: number;
    registries: Array<{ name: string; address: string; configured: boolean }>;
  };
  issuer: {
    schema: string;
    issuer: string;
    verification_method: string;
    public_key_multibase: string;
    key_fingerprint: string;
    key_history?: Array<{
      issuer: string;
      key_fingerprint: string;
      valid_from: string;
      valid_until: string | null;
      status: "active" | "retired" | "compromised";
    }>;
  } | null;
  policies: Array<{ id: string; version: string; description: string; max_validity_days: number }>;
  evidence_chain: {
    mode: string;
    length: number;
    valid: boolean;
    reason: string | null;
    latest_entries: EvidenceLedgerEntry[];
  };
  scan_stats: {
    totalScans: number;
    totalFindings: number;
    persistent: boolean;
  };
  timestamp: string;
}

/** Fetch protocol-wide public trust ledger snapshot. */
export function fetchTrustLedger(init?: RequestInit): Promise<TrustLedgerSnapshot> {
  return apiGetJson<TrustLedgerSnapshot>("/v1/trust-ledger", init);
}

/** Fetch recent append-only evidence chain entries with verification status. */
export function fetchEvidenceLedger(limit = 30, init?: RequestInit): Promise<{
  mode: string;
  valid: boolean;
  reason: string | null;
  failedIndex: number | null;
  chainLength: number;
  entries: EvidenceLedgerEntry[];
  timestamp: string;
}> {
  const endpoint = "/v1/evidence/ledger";
  return apiGetJson(`${endpoint}?limit=${limit}`, init);
}

/** Subscribe to webhook notifications. */
export function subscribeWebhook(
  address: string,
  url: string,
  secret: string,
  events: string[] = ["*"],
): Promise<{ subscribed: boolean; subscriber: unknown }> {
  return apiFetch(`/v1/webhooks/subscribe`, {
    method: "POST",
    body: JSON.stringify({ address, url, secret, events }),
  });
}

/**
 * Fetch IPFS metadata (CORS-enabled public gateway by default).
 * Pass a custom gateway via NEXT_PUBLIC_IPFS_GATEWAY.
 *
 * SSRF hardening: metadata_uri is attacker-influenceable (it is set on-chain
 * by the asset registrar and relayed through the read model). This function
 * runs server-side, so the CID must be strictly validated before it is ever
 * concatenated onto the gateway URL — anything that is not a bare CIDv0/CIDv1
 * is rejected instead of fetched.
 */
const CID_V0 = /^Qm[1-9A-HJ-NP-Za-km-z]{44}$/;
const CID_V1 = /^b[a-z2-7]{58,}$/; // base32-encoded CIDv1

export function isValidIpfsCid(cidOrUri: string): boolean {
  const cid = cidOrUri.replace(/^ipfs:\/\//, "");
  return CID_V0.test(cid) || CID_V1.test(cid);
}

export async function fetchIpfsJson(cidOrUri: string): Promise<Record<string, unknown> | null> {
  const gateway = process.env.NEXT_PUBLIC_IPFS_GATEWAY ?? "https://ipfs.io/ipfs/";
  let url: string;
  if (/^https?:\/\//i.test(cidOrUri)) {
    // Demo records point at ordinary HTTPS documents (the deployed /demo
    // folder), while production records can still use ipfs:// CIDs. Only
    // public HTTPS hosts are fetched: this runs server-side, so localhost and
    // private ranges are rejected to avoid SSRF through on-chain metadata.
    let parsed: URL;
    try {
      parsed = new URL(cidOrUri);
    } catch {
      return null;
    }
    if (parsed.protocol !== "https:") return null;
    const host = parsed.hostname.toLowerCase();
    const privateHost =
      host === "localhost" ||
      host.endsWith(".local") ||
      host.endsWith(".internal") ||
      /^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
      host === "[::1]" ||
      host === "::1" ||
      /^f[cd]/.test(host);
    if (privateHost) return null;
    url = parsed.toString();
  } else {
    const cid = cidOrUri.replace(/^ipfs:\/\//, "");
    if (!isValidIpfsCid(cid)) return null;
    url = `${gateway}${cid}`;
  }
  try {
    const response = await fetch(url, { cache: "no-store", redirect: "error" });
    if (!response.ok) return null;
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** The list of NIST-standardized PQC algorithms for vendor attestation forms. */
export const PQC_ALGORITHMS = [
  { value: "ML-KEM-512", label: "ML-KEM-512 (NIST FIPS 203, Category 1)" },
  { value: "ML-KEM-768", label: "ML-KEM-768 (NIST FIPS 203, Category 3)" },
  { value: "ML-KEM-1024", label: "ML-KEM-1024 (NIST FIPS 203, Category 5)" },
  { value: "ML-DSA-44", label: "ML-DSA-44 (NIST FIPS 204, Category 2)" },
  { value: "ML-DSA-65", label: "ML-DSA-65 (NIST FIPS 204, Category 3)" },
  { value: "ML-DSA-87", label: "ML-DSA-87 (NIST FIPS 204, Category 5)" },
  { value: "SLH-DSA-SHA2-128s", label: "SLH-DSA-SHA2-128s (NIST FIPS 205, Category 1)" },
  { value: "SLH-DSA-SHA2-128f", label: "SLH-DSA-SHA2-128f (NIST FIPS 205, Category 1)" },
  { value: "SLH-DSA-SHA2-192s", label: "SLH-DSA-SHA2-192s (NIST FIPS 205, Category 3)" },
  { value: "SLH-DSA-SHA2-192f", label: "SLH-DSA-SHA2-192f (NIST FIPS 205, Category 3)" },
  { value: "SLH-DSA-SHA2-256s", label: "SLH-DSA-SHA2-256s (NIST FIPS 205, Category 5)" },
  { value: "SLH-DSA-SHA2-256f", label: "SLH-DSA-SHA2-256f (NIST FIPS 205, Category 5)" },
  { value: "HQC-128", label: "HQC-128 (NIST-selected KEM, Category 1)" },
  { value: "HQC-192", label: "HQC-192 (NIST-selected KEM, Category 3)" },
  { value: "HQC-256", label: "HQC-256 (NIST-selected KEM, Category 5)" },
  { value: "FALCON-512", label: "Falcon-512 (Category 1)" },
  { value: "FALCON-1024", label: "Falcon-1024 (Category 5)" },
] as const;

export interface TransactionVerificationResult {
  tx_hash: string;
  found: boolean;
  chain_id: number;
  chain_name: string;
  block_number: number | null;
  timestamp: number | null;
  status: "success" | "reverted" | "not_found";
  from: string | null;
  to: string | null;
  matched_contract: string | null;
  gas_used: string | null;
  explorer_url: string;
  decoded_events: Array<{
    contract: string | null;
    address: string;
    event_name: string | null;
    args: Record<string, string>;
  }>;
}

export interface QuantumPassportData {
  passport_version: "1.0";
  project_name: string;
  org_did: string | null;
  source: "onchain" | "cbom-scan";
  generated_at: string;
  readiness_score: number;
  score_label: string;
  metrics: {
    discovered_assets: number;
    assets_requiring_review: number;
    pqc_migration_candidates: number;
    verified_migration_attestations: number;
    pqc_ready_discovered: number;
  };
  cbom_evidence_hash: string;
  onchain_status: {
    chain_id: number;
    chain_name: string;
    latest_audit_result: string | null;
    accredited_trust_anchor: boolean | null;
    revocation_root: string | null;
    verifiable: boolean;
  };
  construct_validity_note: string;
  trust_assumptions: string[];
  verify_cli_command: string;
  assets_preview: Array<{
    asset_id: string;
    algorithm: string;
    status: "pqc_ready" | "verified_migration" | "migration_candidate" | "review_required";
  }>;
}

export interface PqcBenchmarkEntry {
  algorithm: string;
  primitive: "signature" | "kem";
  standard: string;
  nist_category: number | null;
  quantum_safe: boolean;
  threat_note: string;
  public_key_bytes: number;
  secret_key_bytes: number;
  artifact_bytes: number;
  artifact_label: "signature" | "ciphertext";
  keygen_ms: number;
  op_ms: number;
  verify_ms: number;
  verified: boolean;
}

export interface PqcBenchmarkReport {
  message_bytes: number;
  message_sha256: string;
  generated_at: string;
  scope_boundary: string;
  results: PqcBenchmarkEntry[];
}

export interface PqcVerifyDemoResult {
  algorithm: string;
  primitive: "signature" | "kem";
  standard: string;
  quantum_safe: boolean;
  message: string;
  message_sha256: string;
  public_key_bytes: number;
  artifact_bytes: number;
  public_key_preview: string;
  artifact_preview: string;
  authentic_verified: boolean;
  tampered_verified: boolean | null;
  shared_secret_sha256: string | null;
  timings_ms: { keygen: number; execute: number; verify: number };
  evidence_hash: string;
  scope_boundary: string;
}

export interface MigrationAdviceResult {
  provider: "adaption-ai" | "deterministic-fallback";
  model: string;
  generated_at: string;
  executive_summary: string;
  plan_mode: string;
  remediations: Array<{
    rank: number;
    asset_id: string;
    algorithm: string;
    target_pqc: string;
    priority_rationale: string;
    why_first: string;
    developer_steps: string[];
    code_example: string;
    verification_step: string;
  }>;
}

/** Independently verify a Base Sepolia transaction hash via RPC receipt + log decoding. */
export function verifyTxHash(txHash: string): Promise<TransactionVerificationResult> {
  return apiGetJson<TransactionVerificationResult>(`/v1/tx/${encodeURIComponent(txHash)}`);
}

/** Fetch an organization's live on-chain Quantum Readiness Passport. */
export function fetchOrgPassport(orgDid: string): Promise<QuantumPassportData> {
  return apiGetJson<QuantumPassportData>(`/v1/passport/${encodeURIComponent(orgDid)}`);
}

/** Build a Quantum Readiness Passport from a scan or CBOM inventory payload. */
export function buildScanPassport(payload: {
  project_name?: string;
  org_did?: string | null;
  cbom_hash?: string;
  assets: Array<{
    asset_id?: string;
    algorithm?: string;
    criticality?: string;
    pqc_ready?: boolean;
    verified_migration?: boolean;
  }>;
}): Promise<QuantumPassportData> {
  return apiPostJson<QuantumPassportData>("/v1/passport", payload);
}

/** Run live NIST PQC vs classical benchmark comparison (ML-KEM, ML-DSA, SLH-DSA). */
export function fetchPqcBenchmark(message?: string): Promise<PqcBenchmarkReport> {
  const qs = message ? `?message=${encodeURIComponent(message)}` : "";
  return apiGetJson<PqcBenchmarkReport>(`/v1/pqc/benchmark${qs}`);
}

/** Execute an interactive PQC proof and fail-closed tamper test. */
export function verifyPqcDemo(payload: {
  algorithm: string;
  message?: string;
  tamperTest?: boolean;
}): Promise<PqcVerifyDemoResult> {
  return apiPostJson<PqcVerifyDemoResult>("/v1/pqc/verify", payload);
}

/** Request AI-guided migration rationale and developer remediation patches. */
export function fetchMigrationAdvice(payload: {
  assets: Array<{
    asset_id?: string;
    file?: string;
    algorithm: string;
    criticality?: string;
    pqc_ready?: boolean;
  }>;
  deps?: { edges?: Array<[number, number]> };
}): Promise<MigrationAdviceResult> {
  return apiPostJson<MigrationAdviceResult>("/v1/advise", payload);
}
