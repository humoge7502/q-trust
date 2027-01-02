import {
  createHmac,
  randomBytes,
  randomUUID,
  scrypt,
  scryptSync,
  timingSafeEqual,
} from "node:crypto";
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
  /** QT-86: credential version at issue time (password reset invalidates). */
  cv?: string;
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

/**
 * QT-86: derive the opaque credential version from the canonical password
 * hash. The normalized users table owns password_hash, so every replica
 * computes the same version without needing a separate snapshot fallback or
 * a schema change. This is a keyed rotation marker, not a password hash.
 */
export function credentialVersionForPasswordHash(passwordHash: string): string {
  // codeql[js/insufficient-password-hash]
  return createHmac("sha256", jwtSecret())
    .update("qtrust-enterprise-credential-version:")
    .update(passwordHash)
    .digest("base64url");
}

const SCRYPT2_N = 32768;
const SCRYPT2_R = 8;
const SCRYPT2_P = 1;
const SCRYPT2_MAXMEM = 128 * 1024 * 1024;

interface Scrypt2Options {
  N: number;
  r: number;
  p: number;
  maxmem: number;
}

function parsePasswordHash(
  stored: string,
): { salt: string; hashHex: string; options?: Scrypt2Options } | null {
  const parts = stored.split("$");
  if (parts.length === 3 && parts[0] === "scrypt") {
    const [, salt, hashHex] = parts;
    if (!salt || !hashHex || hashHex.length % 2 !== 0) return null;
    return { salt, hashHex };
  }
  if (parts.length === 6 && parts[0] === "scrypt2") {
    const [, nRaw, rRaw, pRaw, salt, hashHex] = parts;
    const N = Number(nRaw);
    const r = Number(rRaw);
    const p = Number(pRaw);
    if (
      !Number.isInteger(N) ||
      N < 32768 ||
      N > 131072 ||
      (N & (N - 1)) !== 0 ||
      !Number.isInteger(r) ||
      r < 1 ||
      r > 16 ||
      !Number.isInteger(p) ||
      p < 1 ||
      p > 4 ||
      !salt ||
      !hashHex ||
      hashHex.length % 2 !== 0
    ) {
      return null;
    }
    return {
      salt,
      hashHex,
      options: {
        N,
        r,
        p,
        maxmem: Math.max(32 * 1024 * 1024, 256 * N * r),
      },
    };
  }
  return null;
}

/** Hash password with strengthened scrypt (N=32768) + random 16-byte salt. */
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString("hex");
  const derived = scryptSync(password, salt, 64, {
    N: SCRYPT2_N,
    r: SCRYPT2_R,
    p: SCRYPT2_P,
    maxmem: SCRYPT2_MAXMEM,
  }).toString("hex");
  return `scrypt2$${SCRYPT2_N}$${SCRYPT2_R}$${SCRYPT2_P}$${salt}$${derived}`;
}

/** Constant-time password verification, including legacy scrypt hashes. */
export function verifyPassword(password: string, stored: string): boolean {
  const parsed = parsePasswordHash(stored);
  if (!parsed) return false;
  const expected = Buffer.from(parsed.hashHex, "hex");
  if (expected.length === 0) return false;
  const actual = parsed.options
    ? scryptSync(password, parsed.salt, expected.length, parsed.options)
    : scryptSync(password, parsed.salt, expected.length);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function scryptAsyncWithOptions(
  password: string,
  salt: string,
  keylen: number,
  options?: Scrypt2Options,
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const callback = (err: Error | null, derived: Buffer) =>
      err ? reject(err) : resolve(derived);
    if (options) scrypt(password, salt, keylen, options, callback);
    else scrypt(password, salt, keylen, callback);
  });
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
  const parsed = parsePasswordHash(stored);
  if (!parsed) return false;
  const expected = Buffer.from(parsed.hashHex, "hex");
  if (expected.length === 0) return false;
  const actual = await scryptAsyncWithOptions(
    password,
    parsed.salt,
    expected.length,
    parsed.options,
  );
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

/** Non-blocking password hashing using the strengthened scrypt format. */
export async function hashPasswordAsync(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  const derived = await scryptAsyncWithOptions(password, salt, 64, {
    N: SCRYPT2_N,
    r: SCRYPT2_R,
    p: SCRYPT2_P,
    maxmem: SCRYPT2_MAXMEM,
  });
  return `scrypt2$${SCRYPT2_N}$${SCRYPT2_R}$${SCRYPT2_P}$${salt}$${derived.toString("hex")}`;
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
  credentialVersion?: string;
}): { token: string; expiresAt: string } {
  const now = Math.floor(Date.now() / 1000);
  const claims: AccessTokenClaims = {
    iss: "qtrust-enterprise",
    sub: params.userId,
    email: params.email,
    orgId: params.orgId,
    role: params.role,
    ...(params.credentialVersion ? { cv: params.credentialVersion } : {}),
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

// ---- QT-86: signed invitation and password-reset tokens ----

const INVITATION_TTL_SECONDS = 72 * 3600;
export const RECOVERY_TOKEN_TTL_SECONDS = 30 * 60;

export interface InvitationTokenPayload {
  jti: string;
  orgId: string;
  email: string;
  fullName: string;
  role: EnterpriseRole;
  exp: number;
}

function isEnterpriseRole(value: unknown): value is EnterpriseRole {
  return (
    value === "owner" ||
    value === "admin" ||
    value === "security_engineer" ||
    value === "analyst" ||
    value === "auditor" ||
    value === "viewer"
  );
}

function invitationSignature(payloadB64: string): string {
  return createHmac("sha256", jwtSecret())
    .update(`invitation.${payloadB64}`)
    .digest("base64url");
}

export function signInvitationToken(params: {
  orgId: string;
  email: string;
  fullName: string;
  role: EnterpriseRole;
}): { token: string; expiresAt: string } {
  const normalizedFullName = params.fullName.trim();
  // QT-86: verifyInvitationToken enforces a 2-character minimum on the
  // trimmed name; refuse to mint a token that could never be accepted.
  if (normalizedFullName.length < 2 || normalizedFullName.length > 120) {
    throw new Error("Invitation full name must be 2-120 characters after trimming");
  }
  const now = Math.floor(Date.now() / 1000);
  const payload: InvitationTokenPayload = {
    jti: randomUUID(),
    orgId: params.orgId,
    email: params.email.trim().toLowerCase(),
    fullName: normalizedFullName,
    role: params.role,
    exp: now + INVITATION_TTL_SECONDS,
  };
  const payloadB64 = b64url(JSON.stringify(payload));
  return {
    token: `inv1.${payloadB64}.${invitationSignature(payloadB64)}`,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  };
}

export function verifyInvitationToken(token: string): InvitationTokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "inv1") return null;
  const [, payloadB64, sig] = parts;
  const expected = invitationSignature(payloadB64);
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8"),
    ) as InvitationTokenPayload;
    if (typeof payload.jti !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(payload.jti)) {
      return null;
    }
    if (typeof payload.orgId !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(payload.orgId)) {
      return null;
    }
    if (
      typeof payload.email !== "string" ||
      payload.email.length < 3 ||
      payload.email.length > 180 ||
      !payload.email.includes("@")
    ) {
      return null;
    }
    if (
      typeof payload.fullName !== "string" ||
      payload.fullName.trim().length < 2 ||
      payload.fullName.length > 120 ||
      !isEnterpriseRole(payload.role)
    ) {
      return null;
    }
    if (typeof payload.exp !== "number" || payload.exp <= Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export interface RecoveryTokenPayload {
  sub: string;
  email: string;
  /** Random per-user password version at issue time (single-use binding). */
  pv: string;
  exp: number;
}

function recoveryTokenSignature(payloadB64: string): string {
  return createHmac("sha256", jwtSecret())
    .update(`password-reset.${payloadB64}`)
    .digest("base64url");
}

export function signRecoveryToken(params: {
  userId: string;
  email: string;
  version: string;
}): { token: string; expiresAt: string } {
  const now = Math.floor(Date.now() / 1000);
  const payload: RecoveryTokenPayload = {
    sub: params.userId,
    email: params.email.trim().toLowerCase(),
    pv: params.version,
    exp: now + RECOVERY_TOKEN_TTL_SECONDS,
  };
  const payloadB64 = b64url(JSON.stringify(payload));
  return {
    token: `pr1.${payloadB64}.${recoveryTokenSignature(payloadB64)}`,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  };
}

export function verifyRecoveryToken(token: string): RecoveryTokenPayload | null {
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== "pr1") return null;
  const [, payloadB64, sig] = parts;
  const expected = recoveryTokenSignature(payloadB64);
  const a = Buffer.from(sig, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(
      Buffer.from(payloadB64, "base64url").toString("utf8"),
    ) as RecoveryTokenPayload;
    if (typeof payload.sub !== "string" || payload.sub.length === 0) return null;
    if (typeof payload.email !== "string" || payload.email.length === 0) return null;
    if (typeof payload.pv !== "string" || !/^[A-Za-z0-9_-]{1,128}$/.test(payload.pv)) {
      return null;
    }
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
