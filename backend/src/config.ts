/**
 * Shared viem configuration for the Q-Trust backend.
 *
 * Reads RPC URL, chain, and contract addresses from environment variables.
 * Validates configuration at startup to fail fast on misconfiguration.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createPublicClient, http, type Address, type Chain } from "viem";
import { baseSepolia, base } from "viem/chains";
import * as dotenv from "dotenv";

dotenv.config({ quiet: true });

/**
 * Backend package version (QT-15: health endpoints must report the real
 * version, not a stale literal). Read from backend/package.json in both the
 * tsx (src/) and built (dist/) layouts; falls back to QTRUST_VERSION.
 */
export const PACKAGE_VERSION: string = (() => {
  try {
    const raw = readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8");
    const version = (JSON.parse(raw) as { version?: unknown }).version;
    if (typeof version === "string" && version) return version;
  } catch {
    // fall through to env/default below
  }
  return process.env.QTRUST_VERSION ?? "0.0.0";
})();

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

// ── Environment helpers ──────────────────────────────────────────────────────

function optionalEnv(name: string, fallback: string): string {
  return process.env[name] || fallback;
}

const IS_PRODUCTION = process.env.NODE_ENV === "production";

// Audit L-8: default to the public HTTPS Base Sepolia endpoint instead of a
// plaintext local HTTP URL, and refuse to boot production against an HTTP
// (unencrypted, spoofable) RPC.
function resolveRpcUrl(): string {
  const url = optionalEnv("QTRUST_BASE_SEPOLIA_RPC", "https://sepolia.base.org");
  if (IS_PRODUCTION && url.startsWith("http://")) {
    throw new ConfigError(
      "Refusing to start: QTRUST_BASE_SEPOLIA_RPC uses plaintext http:// in production — use an HTTPS endpoint",
    );
  }
  return url;
}

const RPC_URL = resolveRpcUrl();
const USE_MAINNET = process.env.QTRUST_USE_MAINNET === "true";

export const CHAIN: Chain = USE_MAINNET ? base : baseSepolia;

/** Dynamic chainId from the configured chain. */
export const CHAIN_ID: number = CHAIN.id;

/** Read-only viem client — for view calls and event logs. */
export const publicClient = createPublicClient({
  chain: CHAIN,
  transport: http(RPC_URL, { timeout: 30_000 }),
});

/**
 * Contract addresses, sourced from environment.
 *
 * The `"0x0"` default is an explicit "NOT DEPLOYED / NOT CONFIGURED" sentinel —
 * it is NOT a real on-chain address. In a real deployment, `deploy-contracts.ps1`
 * writes the eight proxy addresses (plus `QTRUST_INDEXER_FROM_BLOCK`) into `.env`,
 * and the four frontend addresses into `frontend/.env.local`. Until then, these
 * stay `0x0` and `allContractsConfigured()` returns false, which disables the
 * indexer and webhooks (the API still serves scans/plans against local data).
 * Never hardcode a real address here; they are chain-specific (Base Sepolia
 * chain-id 84532) and must come from the deploy artifact.
 */
function contractAddress(envName: string): Address {
  const raw = optionalEnv(envName, "0x0").trim();
  if (isZeroAddress(raw)) return "0x0";
  if (!isValidAddress(raw)) {
    console.warn("[config] invalid contract address; treating contracts as unconfigured:", envName);
    return "0x0";
  }
  return raw as Address;
}

export const CONTRACTS = {
  assetRegistry: contractAddress("QTRUST_ASSET_REGISTRY_ADDRESS"),
  vendorRegistry: contractAddress("QTRUST_VENDOR_REGISTRY_ADDRESS"),
  migrationRegistry: contractAddress("QTRUST_MIGRATION_REGISTRY_ADDRESS"),
  auditRegistry: contractAddress("QTRUST_AUDIT_REGISTRY_ADDRESS"),
  revocationAnchor: contractAddress("QTRUST_REVOCATION_ANCHOR_ADDRESS"),
  policyCommitment: contractAddress("QTRUST_POLICY_COMMITMENT_ADDRESS"),
  schemaRegistry: contractAddress("QTRUST_SCHEMA_REGISTRY_ADDRESS"),
  trustAnchorRegistry: contractAddress("QTRUST_TRUST_ANCHOR_REGISTRY_ADDRESS"),
  evidenceRegistry: contractAddress("QTRUST_EVIDENCE_REGISTRY_ADDRESS"),
} as const;

/**
 * Full protocol contract set (QT-15): the 8 app-wired registries above plus
 * the deployed contracts the backend does not call directly —
 * ComplianceAttestation, EvidenceRegistry, and QTrustGovernance
 * (contracts/src/*.sol, 11 files). Single source for the count reported by
 * /v1/trust-ledger; update when a contract is added/retired.
 */
export const PROTOCOL_CONTRACTS: readonly string[] = [
  ...Object.keys(CONTRACTS),
  "complianceAttestation",
  "qTrustGovernance",
];
export const PROTOCOL_CONTRACT_COUNT: number = PROTOCOL_CONTRACTS.length;

/** Treat both the shorthand and full 20-byte zero address as unset. */
export function isZeroAddress(address: string): boolean {
  return address === "0x0" || /^0x0{40}$/i.test(address);
}

/** All contract addresses are configured (used to gate indexer/webhooks). */
export function allContractsConfigured(): boolean {
  return Object.values(CONTRACTS).every(
    (address) => !isZeroAddress(address) && isValidAddress(address),
  );
}

/** Thrown when required configuration is missing or invalid. */
/** CORS allowlist. Comma-separated origins; "*" allows all (dev only). */
export const CORS_ORIGINS: string[] = (() => {
  const raw = process.env.QTRUST_CORS_ORIGINS ?? "*";
  const origins = raw.split(",").map((s) => s.trim()).filter(Boolean);
  if (IS_PRODUCTION && (origins.length === 0 || origins.includes("*"))) {
    throw new ConfigError(
      "CORS_ORIGINS must be set to explicit origins in production — empty or * is not allowed (set QTRUST_CORS_ORIGINS)",
    );
  }
  if (!IS_PRODUCTION && raw === "*") {
    console.warn("WARNING: CORS defaults to * — set QTRUST_CORS_ORIGINS for production");
  }
  return origins;
})();

/** Validate address format (0x-prefixed, 40 hex chars). */
export function isValidAddress(addr: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(addr);
}

/** Validate bytes32 format (0x-prefixed, 66 hex chars). */
export function isValidBytes32(id: string): boolean {
  return /^0x[0-9a-fA-F]{64}$/.test(id);
}

// QT-17: QTRUST_API_KEYS parsing and the fail-closed policy live in
// middleware/auth.ts (configuredApiKeys/requireApiKey, read per request so
// rotation applies without restart). The former API_KEYS/API_KEY_REQUIRED
// exports here were dead — nothing imported them — and are deleted.

/**
 * Operator session lifetime in seconds (sliding window — refreshed on every
 * successful validation, see services/operator-sessions.ts). Default 1 hour.
 * Clamped to [60, 86400] so a mistyped value can neither mint effectively
 * permanent sessions nor expire tokens faster than they can be used.
 */
export function operatorSessionTtlSeconds(): number {
  const raw = Number(process.env.QTRUST_OPERATOR_SESSION_TTL_SECONDS);
  if (!Number.isFinite(raw) || raw <= 0) return 3600;
  return Math.min(86_400, Math.max(60, Math.floor(raw)));
}

/** Postgres connection string (optional — indexer degrades to direct RPC). */
export const PG_URL = process.env.QTRUST_PG_URL ?? process.env.DATABASE_URL ?? "";

/** Planner microservice URL (optional — /v1/plans returns 503 when absent). */
export const PLANNER_URL =
  process.env.QTRUST_PLANNER_URL ?? "http://127.0.0.1:8000";

/** Shared planner API key — forwarded as X-Api-Key on proxied calls
 *  (planner audit HIGH-1). */
export const PLANNER_API_KEY = process.env.QTRUST_PLANNER_API_KEY ?? "";

/** Hosted scanner microservice URL (optional — /v1/scan/repo uses it). */
export const SCANNER_SERVICE_URL = (process.env.QTRUST_SCANNER_SERVICE_URL ?? "").replace(/\/+$/, "");

/** Shared scanner-service key — sent as X-Api-Key on archive scans. */
export const SCANNER_SERVICE_API_KEY = process.env.QTRUST_SCANNER_API_KEY ?? "";

/** Block to start indexing from (set to the contract deployment block). */
export const INDEXER_FROM_BLOCK = Number(process.env.QTRUST_INDEXER_FROM_BLOCK ?? 0);

/** Resolve a 0x-prefixed hex asset ID into a bytes32 for ABI calls. */
export function parseAssetId(id: string): `0x${string}` {
  if (!/^0x[0-9a-fA-F]{64}$/.test(id)) {
    throw new Error(`Asset ID must be a 0x-prefixed 64-character hexadecimal value`);
  }
  return id as `0x${string}`;
}

/** Pad a short 0x-prefixed hex string to bytes32 without truncation. */
export function toBytes32(hash: string): `0x${string}` {
  if (!/^0x[0-9a-fA-F]*$/.test(hash)) {
    throw new Error("Hash must be a 0x-prefixed hexadecimal string");
  }
  const hex = hash.slice(2);
  if (hex.length > 64) {
    throw new Error("Hash must be at most 32 bytes (64 hex characters)");
  }
  return `0x${hex.padStart(64, "0")}` as `0x${string}`;
}

/**
 * Parse list pagination defensively before values reach a database query.
 * Invalid, fractional, negative, non-decimal, or unsafe integer values are
 * rejected instead of becoming NaN/Infinity or silently changing meaning.
 */
export function parsePagination(query: unknown): { offset: number; limit: number } | null {
  const q = (query ?? {}) as { offset?: unknown; limit?: unknown };
  const parse = (value: unknown, fallback: number): number | null => {
    if (value === undefined || value === "") return fallback;
    if (typeof value !== "string" && typeof value !== "number") return null;
    const text = String(value);
    if (!/^\d+$/.test(text)) return null;
    const parsed = Number(text);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  };

  const offset = parse(q.offset, 0);
  const requestedLimit = parse(q.limit, 50);
  if (offset === null || requestedLimit === null || requestedLimit === 0) return null;
  return { offset, limit: Math.min(200, requestedLimit) };
}
