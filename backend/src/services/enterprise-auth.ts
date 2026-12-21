import { createHmac, randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";

/**
 * Stage 4 & 5 — Enterprise User Authentication & Token Service.
 *
 * Uses Node's built-in `scryptSync` (per-user random 16-byte salt) for password
 * hashing and HMAC-SHA256 compact JWT tokens with strict claim verification.
 */

export type EnterpriseRole = "owner" | "admin" | "security_engineer" | "auditor";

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

// Per-token revocation (in-memory; entries expire with the token). Logout and
// incident response call revokeAccessToken(jti); verification rejects revoked
// token ids.
const revokedJtis = new Map<string, number>();

export function revokeAccessToken(jti: string, expSeconds?: number): void {
  const nowSec = Math.floor(Date.now() / 1000);
  const expiresAt = typeof expSeconds === "number" ? expSeconds : nowSec + TOKEN_TTL_SECONDS;
  revokedJtis.set(jti, expiresAt);
  for (const [id, exp] of revokedJtis) {
    if (exp <= nowSec) revokedJtis.delete(id);
  }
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
    return Buffer.from(raw, "utf8");
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("QTRUST_JWT_SECRET (>= 32 chars) must be configured in production");
  }
  return Buffer.from("qtrust-enterprise-dev-jwt-secret-change-in-prod-v1", "utf8");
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
