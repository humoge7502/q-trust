import { createHash, randomBytes } from "node:crypto";
import { tenantStore, type RefreshTokenRecord } from "./tenant-store.js";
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
      familyId?: string;
    };

/**
 * Consume a refresh token and issue its successor in the same family.
 * Reuse of an already-rotated token revokes the family and fails closed.
 */
export function rotateRefreshToken(rawToken: string): RefreshRotationResult {
  if (typeof rawToken !== "string" || rawToken.length === 0) {
    return { ok: false, reason: "invalid" };
  }
  const existing: RefreshTokenRecord | null = tenantStore.getRefreshTokenByHash(
    hashRefreshToken(rawToken),
  );
  if (!existing) return { ok: false, reason: "invalid" };

  if (existing.replacedBy) {
    // A rotated token being presented again means it leaked: burn the family.
    tenantStore.revokeRefreshTokenFamily(existing.familyId);
    return { ok: false, reason: "reuse_detected", familyId: existing.familyId };
  }
  if (existing.revokedAt) {
    return { ok: false, reason: "revoked", familyId: existing.familyId };
  }
  if (new Date(existing.expiresAt).getTime() <= Date.now()) {
    tenantStore.revokeRefreshToken(existing.id);
    return { ok: false, reason: "expired", familyId: existing.familyId };
  }

  const nextRaw = newRawToken();
  const expiresAt = new Date(Date.now() + refreshTokenTtlMs()).toISOString();
  const next = tenantStore.createRefreshToken({
    userId: existing.userId,
    orgId: existing.orgId,
    tokenHash: hashRefreshToken(nextRaw),
    familyId: existing.familyId,
    expiresAt,
  });
  tenantStore.markRefreshTokenRotated(existing.id, next.id);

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
