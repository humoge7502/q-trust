import { createHash, randomBytes } from "node:crypto";
import {
  tenantStore,
  type RefreshTokenRecord,
  type TenantStore,
} from "./tenant-store.js";
import { revokeRefreshFamilyShared } from "./enterprise-auth.js";

/**
 * CTO-J — durable refresh-token service.
 *
 * Opaque 48-byte tokens; only their SHA-256 hash is stored in TenantStore (so
 * snapshots/Postgres never hold bearer secrets). Each token belongs to a
 * rotation family: refreshing consumes the presented token and issues a new
 * one in the same family. Presenting an already-rotated token is treated as
 * theft/replay and revokes the whole family. Revocation therefore survives
 * restarts and propagates with the tenant snapshot.
 */

const DEFAULT_REFRESH_TTL_DAYS = 30;

export interface RefreshTokenBundle {
  refreshToken: string;
  refreshTokenExpiresAt: string;
  familyId: string;
}

export function refreshTokenTtlMs(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.QTRUST_REFRESH_TOKEN_TTL_DAYS);
  const days = Number.isFinite(raw) && raw > 0 && raw <= 365 ? raw : DEFAULT_REFRESH_TTL_DAYS;
  return days * 24 * 3600 * 1000;
}

export function hashRefreshToken(rawToken: string): string {
  return createHash("sha256").update(rawToken).digest("hex");
}

function newRawToken(): string {
  return randomBytes(48).toString("base64url");
}

export function issueRefreshToken(params: {
  userId: string;
  orgId: string;
  familyId?: string;
}): RefreshTokenBundle {
  const raw = newRawToken();
  const expiresAt = new Date(Date.now() + refreshTokenTtlMs()).toISOString();
  const rec = tenantStore.createRefreshToken({
    userId: params.userId,
    orgId: params.orgId,
    tokenHash: hashRefreshToken(raw),
    familyId: params.familyId,
    expiresAt,
  });
  return {
    refreshToken: raw,
    refreshTokenExpiresAt: rec.expiresAt,
    familyId: rec.familyId,
  };
}

/**
 * QT-86: issue a refresh token only while the authenticated credential version
 * still matches the durable authority, inside the same locked authority
 * transaction. A password reset that commits while login is verifying the
 * password therefore cannot be followed by a fresh refresh token that
 * survives the reset.
 */
export async function issueRefreshTokenAuthoritative(params: {
  userId: string;
  orgId: string;
  expectedCredentialVersion: string;
  familyId?: string;
  store?: TenantStore;
}): Promise<RefreshTokenBundle | null> {
  const store = params.store ?? tenantStore;
  const raw = newRawToken();
  const expiresAt = new Date(Date.now() + refreshTokenTtlMs()).toISOString();
  const issued = await store.issueRefreshTokenAuthoritatively({
    userId: params.userId,
    orgId: params.orgId,
    tokenHash: hashRefreshToken(raw),
    familyId: params.familyId,
    expiresAt,
    expectedCredentialVersion: params.expectedCredentialVersion,
  });
  if (!issued.ok) return null;
  return {
    refreshToken: raw,
    refreshTokenExpiresAt: issued.record.expiresAt,
    familyId: issued.record.familyId,
  };
}

export type RefreshRotationResult =
  | {
      ok: true;
      userId: string;
      orgId: string;
      refresh: RefreshTokenBundle;
    }
  | {
      ok: false;
      reason: "invalid" | "expired" | "revoked" | "reuse_detected";
      /** QT-108 coordination: family to durably revoke once #360 lands. */
      familyId?: string;
    };

/**
 * Consume a refresh token and issue its successor in the same family.
 * Reuse of an already-rotated token revokes the family and fails closed.
 */
export function rotateRefreshToken(
  rawToken: string,
  store: TenantStore = tenantStore,
): RefreshRotationResult {
  if (typeof rawToken !== "string" || rawToken.length === 0) {
    return { ok: false, reason: "invalid" };
  }
  const existing: RefreshTokenRecord | null = store.getRefreshTokenByHash(
    hashRefreshToken(rawToken),
  );
  if (!existing) return { ok: false, reason: "invalid" };

  if (existing.replacedBy) {
    // A rotated token being presented again means it leaked: burn the family.
    store.revokeRefreshTokenFamily(existing.familyId);
    return { ok: false, reason: "reuse_detected", familyId: existing.familyId };
  }
  if (existing.revokedAt) {
    return { ok: false, reason: "revoked", familyId: existing.familyId };
  }
  if (new Date(existing.expiresAt).getTime() <= Date.now()) {
    store.revokeRefreshToken(existing.id);
    return { ok: false, reason: "expired", familyId: existing.familyId };
  }

  const nextRaw = newRawToken();
  const expiresAt = new Date(Date.now() + refreshTokenTtlMs()).toISOString();
  const next = store.createRefreshToken({
    userId: existing.userId,
    orgId: existing.orgId,
    tokenHash: hashRefreshToken(nextRaw),
    familyId: existing.familyId,
    expiresAt,
  });
  store.markRefreshTokenRotated(existing.id, next.id);

  return {
    ok: true,
    userId: existing.userId,
    orgId: existing.orgId,
    refresh: {
      refreshToken: nextRaw,
      refreshTokenExpiresAt: next.expiresAt,
      familyId: next.familyId,
    },
  };
}

/**
 * QT-86: when durable persistence is enabled, rotate against the authoritative
 * PostgreSQL state instead of the replica-local cache. This makes password
 * reset revocation visible to a stale second replica.
 */
export async function rotateRefreshTokenAuthoritative(
  rawToken: string,
  store: TenantStore = tenantStore,
): Promise<RefreshRotationResult> {
  if (!store.persistenceEnabled()) {
    return rotateRefreshToken(rawToken, store);
  }
  if (typeof rawToken !== "string" || rawToken.length === 0) {
    return { ok: false, reason: "invalid" };
  }
  const nextRaw = newRawToken();
  const expiresAt = new Date(Date.now() + refreshTokenTtlMs()).toISOString();
  const rotated = await store.rotateRefreshTokenAuthoritatively({
    tokenHash: hashRefreshToken(rawToken),
    nextTokenHash: hashRefreshToken(nextRaw),
    nextExpiresAt: expiresAt,
  });
  if (!rotated.ok) {
    return {
      ok: false,
      reason: rotated.reason,
      ...(rotated.familyId ? { familyId: rotated.familyId } : {}),
    };
  }
  const next = rotated.record;
  return {
    ok: true,
    userId: next.userId,
    orgId: next.orgId,
    refresh: {
      refreshToken: nextRaw,
      refreshTokenExpiresAt: next.expiresAt,
      familyId: next.familyId,
    },
  };
}

/** Revoke the family of a presented refresh token (logout). Unknown = no-op. */
export function revokeRefreshToken(rawToken: string): boolean {
  if (typeof rawToken !== "string" || rawToken.length === 0) return false;
  const rec = tenantStore.getRefreshTokenByHash(hashRefreshToken(rawToken));
  if (!rec) return false;
  tenantStore.revokeRefreshTokenFamily(rec.familyId);
  return true;
}

/** Logout helper: revoke locally and propagate the family marker to Redis. */
export async function revokeRefreshTokenShared(
  rawToken: string,
): Promise<{ revoked: boolean; sharedOk: boolean }> {
  if (typeof rawToken !== "string" || rawToken.length === 0) {
    return { revoked: false, sharedOk: true };
  }
  const rec = tenantStore.getRefreshTokenByHash(hashRefreshToken(rawToken));
  if (!rec) return { revoked: false, sharedOk: true };
  const revoked = revokeRefreshToken(rawToken);
  const sharedOk = await revokeRefreshFamilyShared(rec.familyId);
  return { revoked, sharedOk };
}

/** Member-removal helper: revoke every active family and share the markers. */
export async function revokeRefreshTokensForUserInOrgShared(
  userId: string,
  orgId: string,
): Promise<{ count: number; sharedOk: boolean }> {
  const families = tenantStore.getActiveRefreshTokenFamiliesForUserInOrg(userId, orgId);
  const results = await Promise.all(families.map((familyId) => revokeRefreshFamilyShared(familyId)));
  const sharedOk = results.every(Boolean);
  if (!sharedOk) return { count: 0, sharedOk };
  const count = tenantStore.revokeRefreshTokensForUserInOrg(userId, orgId);
  return { count, sharedOk };
}
