import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import pg from "pg";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  TenantStore,
  type TenantPersistencePool,
} from "../src/services/tenant-store.js";
import {
  hashPasswordAsync,
  signAccessToken,
  signInvitationToken,
  verifyAccessToken,
  verifyInvitationToken,
  verifyPassword,
} from "../src/services/enterprise-auth.js";
import { revalidatedEnterpriseUserAuthoritative } from "../src/middleware/rbac.js";
import {
  hashRefreshToken,
  rotateRefreshTokenAuthoritative,
} from "../src/services/refresh-tokens.js";

/**
 * QT-86: real-PostgreSQL multi-replica lifecycle tests. Gated on
 * QTRUST_TEST_PG_URL (disposable database), matching the repo's PG test
 * convention. Each TenantStore instance has its own pool and cache, so a
 * stale second replica is genuinely exercising the out-of-process authority.
 */
const PG_TEST_URL = process.env.QTRUST_TEST_PG_URL ?? "";
const { Pool } = pg;
type PgPool = InstanceType<typeof Pool>;

const PASSWORD = "LifecyclePassword2026!";
const NEW_PASSWORD = "ReplacementPassword2027!";
const TABLES = [
  "enterprise_refresh_tokens",
  "enterprise_audit_logs",
  "usage_records",
  "crypto_assets",
  "projects",
  "tenant_api_keys",
  "subscriptions",
  "memberships",
  "users",
  "organizations",
  "tenant_state_snapshots",
];

describe.skipIf(!PG_TEST_URL)("QT-86 authoritative lifecycle across PostgreSQL replicas", () => {
  let admin!: PgPool;
  let bootstrap!: PgPool;
  let poolA!: PgPool;
  let poolB!: PgPool;
  let poolC!: PgPool;
  const originalJwtSecret = process.env.QTRUST_JWT_SECRET;
  // QT-98: normalized persistence refuses superuser/BYPASSRLS roles, so the
  // replicas connect as a restricted application role inside an isolated schema.
  const schema = `qt86_lifecycle_${process.pid}_${Date.now()}`;
  const role = `qt86_app_${process.pid}_${Date.now()}`;
  const rolePassword = ["qt86", "role", "password"].join("-");

  const storeFor = (pool: PgPool): TenantStore =>
    new TenantStore({ pool: pool as unknown as TenantPersistencePool });

  beforeAll(async () => {
    process.env.QTRUST_JWT_SECRET = randomBytes(32).toString("hex");
    bootstrap = new Pool({ connectionString: PG_TEST_URL });
    await bootstrap.query(`CREATE SCHEMA ${schema}`);
    admin = new Pool({ connectionString: PG_TEST_URL, options: `-c search_path=${schema}` });
    const migrationsDir = fileURLToPath(new URL("../src/db/migrations/", import.meta.url));
    for (const file of [
      "002_enterprise_saas.sql",
      "003_enterprise_auth.sql",
      "004_enterprise_roles_expansion.sql",
      "005_tenant_state_snapshots.sql",
      "007_audit_hash_version.sql",
    ]) {
      await admin.query(readFileSync(join(migrationsDir, file), "utf8"));
    }
    await admin.query(
      `CREATE ROLE ${role} LOGIN PASSWORD '${rolePassword}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS`,
    );
    await admin.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
    await admin.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${schema} TO ${role}`);
    await admin.query(`GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA ${schema} TO ${role}`);
    const roleUrl = new URL(PG_TEST_URL);
    roleUrl.username = role;
    roleUrl.password = rolePassword;
    const rolePool = () =>
      new Pool({ connectionString: roleUrl.toString(), options: `-c search_path=${schema}` });
    poolA = rolePool();
    poolB = rolePool();
    poolC = rolePool();
  });

  beforeEach(async () => {
    await admin.query(`TRUNCATE TABLE ${TABLES.join(", ")} CASCADE`);
  });

  afterAll(async () => {
    await poolA?.end().catch(() => undefined);
    await poolB?.end().catch(() => undefined);
    await poolC?.end().catch(() => undefined);
    if (admin) {
      await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`).catch(() => undefined);
      await admin.end().catch(() => undefined);
    }
    if (bootstrap) {
      await bootstrap.query(`DROP ROLE IF EXISTS ${role}`).catch(() => undefined);
      await bootstrap.end().catch(() => undefined);
    }
    if (originalJwtSecret === undefined) delete process.env.QTRUST_JWT_SECRET;
    else process.env.QTRUST_JWT_SECRET = originalJwtSecret;
  });

  async function seedOwner(store: TenantStore, email: string) {
    const org = store.createOrganization("PG Lifecycle Co");
    const passwordHash = await hashPasswordAsync(PASSWORD);
    const user = store.createUser({ email, fullName: "PG Owner", passwordHash });
    store.addMembership(org.id, user.id, "owner");
    await store.flush();
    return { org, user };
  }

  it("invalidates access and refresh tokens on a stale second replica after password reset", async () => {
    const email = `reset-${randomUUID()}@pg.example`;
    const storeA = storeFor(poolA);
    expect(await storeA.hydrateFromPostgres()).toBe(false);
    const { org, user } = await seedOwner(storeA, email);

    const rawRefresh = randomBytes(48).toString("base64url");
    storeA.createRefreshToken({
      userId: user.id,
      orgId: org.id,
      tokenHash: hashRefreshToken(rawRefresh),
      familyId: randomUUID(),
      expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    });
    await storeA.flush();

    const access = signAccessToken({
      userId: user.id,
      email: user.email,
      orgId: org.id,
      role: "owner",
      credentialVersion: user.credentialVersion,
    });
    const claims = verifyAccessToken(access.token);
    expect(claims).not.toBeNull();

    // Replica B hydrates before A's reset and keeps the old user/token cache.
    const storeB = storeFor(poolB);
    expect(await storeB.hydrateFromPostgres()).toBe(true);
    expect(storeB.getUserById(user.id)?.credentialVersion).toBe(user.credentialVersion);
    expect(await revalidatedEnterpriseUserAuthoritative(claims!, storeB)).not.toBeNull();

    const newHash = await hashPasswordAsync(NEW_PASSWORD);
    const reset = await storeA.resetPasswordAuthoritatively({
      userId: user.id,
      email: user.email,
      credentialVersion: user.credentialVersion!,
      passwordHash: newHash,
    });
    expect(reset.ok).toBe(true);
    if (reset.ok) {
      expect(reset.refreshTokensRevoked).toBe(1);
      expect(reset.user.credentialVersion).not.toBe(user.credentialVersion);
    }

    // B is still stale in memory, but the durable authority rejects the old
    // access token and the old refresh token.
    expect(storeB.getUserById(user.id)?.credentialVersion).toBe(user.credentialVersion);
    expect(await revalidatedEnterpriseUserAuthoritative(claims!, storeB)).toBeNull();
    const rotated = await rotateRefreshTokenAuthoritative(rawRefresh, storeB);
    expect(rotated).toMatchObject({ ok: false, reason: "revoked" });

    const freshAuth = await storeB.getAuthoritativeAuthUserByEmail(email);
    expect(freshAuth).not.toBeNull();
    expect(freshAuth!.user.credentialVersion).not.toBe(user.credentialVersion);
    expect(verifyPassword(NEW_PASSWORD, freshAuth!.user.passwordHash)).toBe(true);
    const normalized = await admin.query(
      "SELECT password_hash FROM users WHERE id = $1",
      [user.id],
    );
    expect(normalized.rows[0]?.password_hash).toBe(newHash);
  });

  it("allows only one of two simultaneous password reset replays", async () => {
    const email = `reset-replay-${randomUUID()}@pg.example`;
    const storeA = storeFor(poolA);
    expect(await storeA.hydrateFromPostgres()).toBe(false);
    const { user } = await seedOwner(storeA, email);
    const storeB = storeFor(poolB);
    expect(await storeB.hydrateFromPostgres()).toBe(true);

    const [hashOne, hashTwo] = await Promise.all([
      hashPasswordAsync("ReplayPasswordOne2026!"),
      hashPasswordAsync("ReplayPasswordTwo2026!"),
    ]);
    const version = user.credentialVersion!;
    const [resultA, resultB] = await Promise.all([
      storeA.resetPasswordAuthoritatively({
        userId: user.id,
        email: user.email,
        credentialVersion: version,
        passwordHash: hashOne,
      }),
      storeB.resetPasswordAuthoritatively({
        userId: user.id,
        email: user.email,
        credentialVersion: version,
        passwordHash: hashTwo,
      }),
    ]);
    expect([resultA.ok, resultB.ok].sort()).toEqual([false, true]);
    const normalized = await admin.query(
      "SELECT password_hash FROM users WHERE id = $1",
      [user.id],
    );
    expect([hashOne, hashTwo]).toContain(String(normalized.rows[0]?.password_hash));
  });

  it("rotates a refresh token through the durable authority and detects replay", async () => {
    const email = `refresh-rotate-${randomUUID()}@pg.example`;
    const storeA = storeFor(poolA);
    expect(await storeA.hydrateFromPostgres()).toBe(false);
    const { org, user } = await seedOwner(storeA, email);
    const rawRefresh = randomBytes(48).toString("base64url");
    const familyId = randomUUID();
    storeA.createRefreshToken({
      userId: user.id,
      orgId: org.id,
      tokenHash: hashRefreshToken(rawRefresh),
      familyId,
      expiresAt: new Date(Date.now() + 24 * 3600 * 1000).toISOString(),
    });
    await storeA.flush();
    const storeB = storeFor(poolB);
    expect(await storeB.hydrateFromPostgres()).toBe(true);

    const rotated = await rotateRefreshTokenAuthoritative(rawRefresh, storeB);
    expect(rotated.ok).toBe(true);
    if (!rotated.ok) throw new Error("expected rotation success");
    expect(rotated.refresh.familyId).toBe(familyId);

    // storeA still has the stale pre-rotation cache; the durable authority
    // must classify the presented old token as reuse and revoke the family.
    const replay = await rotateRefreshTokenAuthoritative(rawRefresh, storeA);
    expect(replay).toMatchObject({ ok: false, reason: "reuse_detected" });
    const rows = await admin.query(
      "SELECT count(*)::int AS n FROM enterprise_refresh_tokens WHERE family_id = $1",
      [familyId],
    );
    expect(rows.rows[0]?.n).toBe(2);
  });

  it("rejects a stale replica replay after another replica consumed the invitation", async () => {
    const ownerEmail = `invite-owner-${randomUUID()}@pg.example`;
    const inviteeEmail = `invitee-${randomUUID()}@pg.example`;
    const storeA = storeFor(poolA);
    expect(await storeA.hydrateFromPostgres()).toBe(false);
    const { org } = await seedOwner(storeA, ownerEmail);
    const storeB = storeFor(poolB);
    expect(await storeB.hydrateFromPostgres()).toBe(true);

    const invitation = signInvitationToken({
      orgId: org.id,
      email: inviteeEmail,
      fullName: "PG Invitee",
      role: "analyst",
    });
    const payload = verifyInvitationToken(invitation.token);
    expect(payload).not.toBeNull();
    const params = {
      jti: payload!.jti,
      orgId: payload!.orgId,
      email: payload!.email,
      fullName: payload!.fullName,
      role: payload!.role,
      passwordHash: await hashPasswordAsync(PASSWORD),
    };
    const accepted = await storeA.acceptInvitationAuthoritatively(params);
    expect(accepted.status).toBe("accepted");
    expect(storeB.isInvitationConsumed(payload!.jti)).toBe(false);
    const staleReplay = await storeB.acceptInvitationAuthoritatively(params);
    expect(staleReplay.status).toBe("invitation_already_used");

    const fresh = storeFor(poolC);
    expect(await fresh.hydrateFromPostgres()).toBe(true);
    expect(fresh.isInvitationConsumed(payload!.jti)).toBe(true);
    const users = await admin.query("SELECT count(*)::int AS n FROM users WHERE email = $1", [
      inviteeEmail,
    ]);
    expect(users.rows[0]?.n).toBe(1);
  });

  it("accepts a concurrently redeemed invitation exactly once across replicas", async () => {
    const ownerEmail = `race-owner-${randomUUID()}@pg.example`;
    const inviteeEmail = `race-invitee-${randomUUID()}@pg.example`;
    const storeA = storeFor(poolA);
    expect(await storeA.hydrateFromPostgres()).toBe(false);
    const { org } = await seedOwner(storeA, ownerEmail);
    const storeB = storeFor(poolB);
    expect(await storeB.hydrateFromPostgres()).toBe(true);

    const invitation = signInvitationToken({
      orgId: org.id,
      email: inviteeEmail,
      fullName: "PG Race Invitee",
      role: "analyst",
    });
    const payload = verifyInvitationToken(invitation.token);
    expect(payload).not.toBeNull();
    const params = {
      jti: payload!.jti,
      orgId: payload!.orgId,
      email: payload!.email,
      fullName: payload!.fullName,
      role: payload!.role,
      passwordHash: await hashPasswordAsync(PASSWORD),
    };
    const [resultA, resultB] = await Promise.all([
      storeA.acceptInvitationAuthoritatively(params),
      storeB.acceptInvitationAuthoritatively(params),
    ]);
    expect([resultA.status, resultB.status].sort()).toEqual([
      "accepted",
      "invitation_already_used",
    ]);
    const users = await admin.query("SELECT count(*)::int AS n FROM users WHERE email = $1", [
      inviteeEmail,
    ]);
    expect(users.rows[0]?.n).toBe(1);
    const memberships = await admin.query(
      "SELECT count(*)::int AS n FROM memberships WHERE org_id = $1",
      [org.id],
    );
    expect(memberships.rows[0]?.n).toBe(2);

    const fresh = storeFor(poolC);
    expect(await fresh.hydrateFromPostgres()).toBe(true);
    expect(fresh.isInvitationConsumed(payload!.jti)).toBe(true);
    const third = await fresh.acceptInvitationAuthoritatively(params);
    expect(third.status).toBe("invitation_already_used");
  });

  it("does not create duplicate users when two invitations for one email race across replicas", async () => {
    const ownerEmail = `dual-owner-${randomUUID()}@pg.example`;
    const inviteeEmail = `dual-invitee-${randomUUID()}@pg.example`;
    const storeA = storeFor(poolA);
    expect(await storeA.hydrateFromPostgres()).toBe(false);
    const { org } = await seedOwner(storeA, ownerEmail);
    const storeB = storeFor(poolB);
    expect(await storeB.hydrateFromPostgres()).toBe(true);

    const tokens = [
      signInvitationToken({
        orgId: org.id,
        email: inviteeEmail,
        fullName: "PG Dual Invitee",
        role: "analyst",
      }).token,
      signInvitationToken({
        orgId: org.id,
        email: inviteeEmail,
        fullName: "PG Dual Invitee",
        role: "analyst",
      }).token,
    ].map((token) => verifyInvitationToken(token)!);
    const passwordHash = await hashPasswordAsync(PASSWORD);
    const [resultA, resultB] = await Promise.all(
      [storeA, storeB].map((store, index) =>
        store.acceptInvitationAuthoritatively({
          jti: tokens[index]!.jti,
          orgId: tokens[index]!.orgId,
          email: tokens[index]!.email,
          fullName: tokens[index]!.fullName,
          role: tokens[index]!.role,
          passwordHash,
        }),
      ),
    );
    expect([resultA.status, resultB.status].sort()).toEqual([
      "accepted",
      "membership_exists",
    ]);
    const users = await admin.query("SELECT count(*)::int AS n FROM users WHERE email = $1", [
      inviteeEmail,
    ]);
    expect(users.rows[0]?.n).toBe(1);
    const memberships = await admin.query(
      "SELECT count(*)::int AS n FROM memberships WHERE org_id = $1",
      [org.id],
    );
    expect(memberships.rows[0]?.n).toBe(2);
  });
});
