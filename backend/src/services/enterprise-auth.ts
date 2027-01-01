import {
  createHmac,
  randomBytes,
  randomUUID,
  scrypt,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import {
  configuredSharedRedisUrl,
  getSharedRedis,
  isProduction,
  isSharedRedisReady,
  warnProcessLocalFallback,
} from "./shared-redis.js";
import {
  DEV_JWT_SECRET,
  LOCAL_DEV_ENV,
  isExplicitLocalDevelopment,
} from "./enterprise-config.js";

/**
 * Stage 4 & 5 — Enterprise User Authentication & Token Service.
 *
 * Uses Node's built-in `scryptSync` (per-user random 16-byte salt) for password
 * hashing and HMAC-SHA256 compact JWT tokens with strict claim verification.
 */

export type EnterpriseRole =
  | "owner"
  | "admin"
  | "security_engineer"
  | "analyst"
  | "auditor"
  | "viewer";

export interface AccessTokenClaims {
  iss: "qtrust-enterprise";
  sub: string; // userId
  email: string;
  orgId: string;
  role: EnterpriseRole;
  /** Unique token id — enables per-token revocation (logout). */
  jti: string;
  iat: number;
  exp: number;
}

const TOKEN_TTL_SECONDS = 8 * 3600; // 8 hours

// Per-token revocation. The in-memory map keeps the current process working
// and is the documented single-instance fallback; when Redis is configured the
// revocation is also stored there (D-06) so logout survives restarts and is
// enforced across API replicas.
const revokedJtis = new Map<string, number>();
const REVOKED_JTI_PREFIX = "qtrust:enterprise:revoked-jti:";

function revocationTtlSeconds(expSeconds?: number): number {
  const nowSec = Math.floor(Date.now() / 1000);
  const expiresAt = typeof expSeconds === "number" ? expSeconds : nowSec + TOKEN_TTL_SECONDS;
  return Math.max(1, expiresAt - nowSec);
}

export function revokeAccessToken(jti: string, expSeconds?: number): void {
  const nowSec = Math.floor(Date.now() / 1000);
  const expiresAt = typeof expSeconds === "number" ? expSeconds : nowSec + TOKEN_TTL_SECONDS;
  revokedJtis.set(jti, expiresAt);
  for (const [id, exp] of revokedJtis) {
    if (exp <= nowSec) revokedJtis.delete(id);
  }
}

/**
 * Revoke a token in the local map and, when configured, in Redis.
 * Returns false when a configured Redis revocation store is unusable in
 * production (callers must fail closed instead of claiming success).
 */
export async function revokeAccessTokenShared(jti: string, expSeconds?: number): Promise<boolean> {
  revokeAccessToken(jti, expSeconds);
  const redis = getSharedRedis();
  if (isSharedRedisReady(redis)) {
    try {
      await redis.set(
        REVOKED_JTI_PREFIX + jti,
        "1",
        "EX",
        revocationTtlSeconds(expSeconds),
      );
      return true;
    } catch {
      return !isProduction();
    }
  }
  if (configuredSharedRedisUrl() !== null) {
    // Redis is configured but not ready yet.
    return !isProduction();
  }
  warnProcessLocalFallback("JWT revocation");
  return true;
}

/** Async revocation check including the shared Redis store when configured. */
export async function isAccessTokenRevokedShared(jti: string): Promise<boolean> {
  if (isAccessTokenRevoked(jti)) return true;
  const redis = getSharedRedis();
  if (isSharedRedisReady(redis)) {
    try {
      return (await redis.exists(REVOKED_JTI_PREFIX + jti)) === 1;
    } catch {
      // Production fails closed: an unverifiable revocation state must not
      // let a possibly-revoked token through; dev falls back to the local map.
      return isProduction();
    }
  }
  if (configuredSharedRedisUrl() !== null && isProduction()) {
    return true;
  }
  warnProcessLocalFallback("JWT revocation");
  return false;
}

export function isAccessTokenRevoked(jti: string): boolean {
  const exp = revokedJtis.get(jti);
  if (exp === undefined) return false;
  if (exp <= Math.floor(Date.now() / 1000)) {
    revokedJtis.delete(jti);
    return false;
  }
  return true;
}

export function resetRevokedAccessTokens(): void {
  revokedJtis.clear();
}

function jwtSecret(): Buffer {
  const raw = process.env.QTRUST_JWT_SECRET?.trim();
  if (raw && raw.length >= 32) {
    if (!isExplicitLocalDevelopment() && raw === DEV_JWT_SECRET) {
      throw new Error("QTRUST_JWT_SECRET must not use the known development placeholder");
    }
    return Buffer.from(raw, "utf8");
  }
  if (isExplicitLocalDevelopment()) {
    return Buffer.from(DEV_JWT_SECRET, "utf8");
  }
  throw new Error(
    `QTRUST_JWT_SECRET (>= 32 chars) must be configured outside explicit local development (set ${LOCAL_DEV_ENV}=1 for local runs)`,
  );
}

/** Hash password with scrypt + random 16-byte salt. */
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${derived}`;
}

/** Constant-time password verification. */
export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hashHex] = parts;
  const expected = Buffer.from(hashHex, "hex");
  const actual = scryptSync(password, salt, expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

const scryptAsync = promisify(scrypt);

/** Non-blocking password hashing for async request handlers (QT-61). */
export async function hashPasswordAsync(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  return `scrypt$${salt}$${derived.toString("hex")}`;
}

/**
 * QT-87: a valid-format scrypt hash that no password is expected to match.
 * `verifyPasswordOrDummy` uses it so a login for an unknown account still pays
 * the same scrypt cost as a wrong password for a known account. Generated at
 * load with a random salt (same parameters as every stored hash) so no
 * credential-like literal lives in source.
 */
const DUMMY_PASSWORD_HASH = hashPassword(randomBytes(16).toString("hex"));

/**
 * QT-87: async scrypt verification so a login attempt does not block the
 * event loop for the KDF duration. Same format and constant-time compare as
 * verifyPassword.
 */
export async function verifyPasswordAsync(password: string, stored: string): Promise<boolean> {
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, salt, hashHex] = parts;
  const expected = Buffer.from(hashHex, "hex");
  const actual = (await scryptAsync(password, salt, expected.length)) as Buffer;
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/**
 * QT-87: verify a login password without revealing whether the account exists
 * through the work performed. A missing account verifies against the dummy
 * hash (identical scrypt parameters), and only a real stored hash can succeed.
 */
export async function verifyPasswordOrDummy(
  password: string,
  stored: string | null | undefined,
): Promise<boolean> {
  const target = stored ?? DUMMY_PASSWORD_HASH;
  const matched = await verifyPasswordAsync(password, target);
  return stored != null && matched;
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

/** Sign an HS256 JWT access token for an authenticated enterprise user. */
export function signAccessToken(params: {
  userId: string;
  email: string;
  orgId: string;
  role: EnterpriseRole;
}): { token: string; expiresAt: string } {
  const now = Math.floor(Date.now() / 1000);
  const claims: AccessTokenClaims = {
    iss: "qtrust-enterprise",
    sub: params.userId,
    email: params.email,
    orgId: params.orgId,
    role: params.role,
    jti: randomUUID(),
    iat: now,
    exp: now + TOKEN_TTL_SECONDS,
  };
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64url(JSON.stringify(claims));
  const sig = createHmac("sha256", jwtSecret())
    .update(`${header}.${payload}`)
    .digest("base64url");
  return {
    token: `${header}.${payload}.${sig}`,
    expiresAt: new Date(claims.exp * 1000).toISOString(),
  };
}

/** Verify HS256 JWT signature, issuer, and expiry. */
export function verifyAccessToken(token: string): AccessTokenClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [headerB64, payloadB64, sigB64] = parts;
  const expectedSig = createHmac("sha256", jwtSecret())
    .update(`${headerB64}.${payloadB64}`)
    .digest("base64url");

  const a = Buffer.from(sigB64, "utf8");
  const b = Buffer.from(expectedSig, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  try {
    const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8")) as { alg?: string };
    if (header.alg !== "HS256") return null;
    const claims = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as AccessTokenClaims;
    if (claims.iss !== "qtrust-enterprise") return null;
    if (typeof claims.exp !== "number" || claims.exp <= Math.floor(Date.now() / 1000)) return null;
    if (typeof claims.jti !== "string" || claims.jti.length === 0) return null;
    if (isAccessTokenRevoked(claims.jti)) return null;
    return claims;
  } catch {
    return null;
  }
}

// ---- CTO-J: stateless email-verification tokens ----

const EMAIL_VERIFY_TTL_SECONDS = 24 * 3600;

export interface EmailVerificationTokenPayload {
  sub: string;
  email: string;
  exp: number;
}

function emailVerifySignature(payloadB64: string): string {
  return createHmac("sha256", jwtSecret())
    .update(`email-verify.${payloadB64}`)
    .digest("base64url");
}

/** Issue a one-day email verification token bound to user id + email. */
export function signEmailVerificationToken(params: {
  userId: string;
  email: string;
}): { token: string; expiresAt: string } {
  const now = Math.floor(Date.now() / 1000);
  const payload: EmailVerificationTokenPayload = {
    sub: params.userId,
    email: params.email.trim().toLowerCase(),
    exp: now + EMAIL_VERIFY_TTL_SECONDS,
  };
  const payloadB64 = b64url(JSON.stringify(payload));
  const sig = emailVerifySignature(payloadB64);
  return {
    token: `ev1.${payloadB64}.${sig}`,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  };
}

/** Verify signature + expiry of an email verification token. */
export function verifyEmailVerificationToken(
  token: string,
): EmailVerificationTokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "ev1") return null;
  const [, payloadB64, sig] = parts;
  const expected = emailVerifySignature(payloadB64);
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8"),
    ) as EmailVerificationTokenPayload;
    if (typeof payload.sub !== "string" || payload.sub.length === 0) return null;
    if (typeof payload.email !== "string" || payload.email.length === 0) return null;
    if (typeof payload.exp !== "number" || payload.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

/**
 * Verify an access token including the shared revocation store. Used by async
 * route preHandlers; the sync `verifyAccessToken` remains the pure signature
 * and local-revocation check.
 */
export async function verifyAccessTokenShared(token: string): Promise<AccessTokenClaims | null> {
  const claims = verifyAccessToken(token);
  if (!claims) return null;
  if (await isAccessTokenRevokedShared(claims.jti)) return null;
  return claims;
}
