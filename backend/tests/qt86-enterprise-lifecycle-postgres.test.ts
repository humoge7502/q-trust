import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  hashPasswordAsync,
  signAccessToken,
  verifyAccessToken,
  verifyPasswordAsync,
} from "../src/services/enterprise-auth.js";
import { revalidatedEnterpriseUserAuthoritative } from "../src/middleware/rbac.js";
import { hashRefreshToken } from "../src/services/refresh-tokens.js";
import { EnterpriseAuthStateUnavailableError } from "../src/services/enterprise-auth-state-error.js";
import {
  TenantStore,
  TenantPersistenceConflictError,
  type TenantPersistencePool,
} from "../src/services/tenant-store.js";

const TEST_URL = process.env.QTRUST_TEST_PG_URL?.trim();

interface SeededLifecycle {
  orgId: string;
  userId: string;
  email: string;
  credentialVersion: string;
  tokenHash: string;
}

async function createIsolatedDatabase(
  admin: Pool,
  baseUrl: string,
  includeLifecycle: boolean,
): Promise<{ pool: Pool; name: string }> {
  const name = `qt86_auth_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
  await admin.query(`CREATE DATABASE "${name}"`);
  const childUrl = new URL(baseUrl);
  childUrl.pathname = `/${name}`;
  const child = new Pool({ connectionString: childUrl.toString() });
  const files = [
    "002_enterprise_saas.sql",
    "003_enterprise_auth.sql",
    "004_enterprise_roles_expansion.sql",
    ...(includeLifecycle ? ["015_enterprise_auth_lifecycle.sql"] : []),
  ];
  try {
    for (const file of files) {
      const sql = readFileSync(
        path.join(process.cwd(), "src", "db", "migrations", file),
        "utf8",
      );
      await child.query(sql);
    }
    return { pool: child, name };
  } catch (err) {
    await child.end();
    await admin.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    throw err;
  }
}

describe.skipIf(!TEST_URL)("QT-86 enterprise lifecycle on real PostgreSQL", () => {
  let admin: Pool;
  let pool: Pool;
  let dbPool: TenantPersistencePool;
  let databaseName = "";

  beforeAll(async () => {
    const adminUrl = new URL(TEST_URL!);
    adminUrl.pathname = "/postgres";
    admin = new Pool({ connectionString: adminUrl.toString() });
    const created = await createIsolatedDatabase(admin, TEST_URL!, true);
    pool = created.pool;
    dbPool = pool as unknown as TenantPersistencePool;
    databaseName = created.name;
  });

  afterAll(async () => {
    await pool?.end();
    if (admin && databaseName) {
      await admin.query(`DROP DATABASE IF EXISTS "${databaseName}" WITH (FORCE)`);
    }
    await admin?.end();
  });

  beforeEach(async () => {
    await pool.query("TRUNCATE TABLE organizations, users CASCADE");
    const snapshot = await pool.query(
      "SELECT to_regclass('tenant_state_snapshots') AS reg",
    );
    if (snapshot.rows[0]?.reg) await pool.query("DELETE FROM tenant_state_snapshots");
  });

  async function seedLifecycle(tag: string): Promise<SeededLifecycle> {
    const seedStore = new TenantStore({ pool: dbPool });
    await seedStore.hydrateFromPostgres();
    const org = seedStore.createOrganization(`PG ${tag}`);
    const passwordHash = await hashPasswordAsync("OldPassword!123");
    const email = `${tag}-${randomUUID().slice(0, 8)}@example.test`;
    const user = seedStore.createUser({
      email,
      fullName: "PG User",
      passwordHash,
    });
    if (!user.credentialVersion) throw new Error("Missing credential version");
    seedStore.addMembership(org.id, user.id, "owner");
    const tokenHash = hashRefreshToken(`refresh-${randomUUID()}`);
    seedStore.createRefreshToken({
      userId: user.id,
      orgId: org.id,
      tokenHash,
      credentialVersion: user.credentialVersion,
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    await seedStore.flush();
    return {
      orgId: org.id,
      userId: user.id,
      email,
      credentialVersion: user.credentialVersion,
      tokenHash,
    };
  }

  async function makeReplica(): Promise<TenantStore> {
    const store = new TenantStore({ pool: dbPool });
    expect(await store.hydrateFromPostgres()).toBe(true);
    return store;
  }

  it("loads lifecycle authority from normalized tables, never from snapshot fallback", async () => {
    const seeded = await seedLifecycle("authority");
    const normalizedVersion = `credential-normalized-${randomUUID()}`;
    await pool.query("UPDATE users SET credential_version = $1 WHERE id = $2", [
      normalizedVersion,
      seeded.userId,
    ]);
    await pool.query(
      "INSERT INTO enterprise_invitation_consumptions (jti, org_id, email) VALUES ($1, $2, $3)",
      ["normalized-only-jti", seeded.orgId, seeded.email],
    );
    await pool.query(
      "UPDATE tenant_state_snapshots " +
        "SET state = jsonb_set(state, '{consumedInvitationIds}', $1::jsonb, true) " +
        "WHERE scope = 'singleton'",
      [JSON.stringify(["snapshot-only-jti"])],
    );

    const replica = await makeReplica();
    expect(replica.getUserById(seeded.userId)?.credentialVersion).toBe(normalizedVersion);
    expect(replica.isInvitationConsumed("normalized-only-jti")).toBe(true);
    expect(replica.isInvitationConsumed("snapshot-only-jti")).toBe(false);
  });

  it("serializes simultaneous password resets and rejects stale-replica access", async () => {
    const seeded = await seedLifecycle("reset");
    const replicaA = await makeReplica();
    const replicaB = await makeReplica();
    const existingRefresh = replicaA.getRefreshTokenByHash(seeded.tokenHash);
    expect(existingRefresh).not.toBeNull();
    const access = signAccessToken({
      userId: seeded.userId,
      email: seeded.email,
      orgId: seeded.orgId,
      role: "owner",
      credentialVersion: seeded.credentialVersion,
    });
    const oldClaims = verifyAccessToken(access.token);
    expect(oldClaims).not.toBeNull();
    expect(
      await revalidatedEnterpriseUserAuthoritative(oldClaims!, replicaA),
    ).not.toBeNull();
    expect(
      await revalidatedEnterpriseUserAuthoritative(oldClaims!, replicaB),
    ).not.toBeNull();

    const newPasswordHash = await hashPasswordAsync("NewPassword!456");
    const resets = await Promise.all([
      replicaA.resetPasswordAuthoritatively({
        userId: seeded.userId,
        email: seeded.email,
        expectedCredentialVersion: seeded.credentialVersion,
        passwordHash: newPasswordHash,
      }),
      replicaB.resetPasswordAuthoritatively({
        userId: seeded.userId,
        email: seeded.email,
        expectedCredentialVersion: seeded.credentialVersion,
        passwordHash: newPasswordHash,
      }),
    ]);
    const winners = resets.filter((result) => result.ok);
    expect(winners).toHaveLength(1);
    const winner = winners[0];
    if (!winner.ok) throw new Error("Expected a successful reset");
    expect(winner.refreshTokensRevoked).toBe(1);

    const row = await pool.query(
      "SELECT password_hash, credential_version FROM users WHERE id = $1",
      [seeded.userId],
    );
    expect(row.rows[0].credential_version).toBe(winner.credentialVersion);
    expect(String(row.rows[0].credential_version)).not.toBe(seeded.credentialVersion);
    expect(
      await verifyPasswordAsync("NewPassword!456", String(row.rows[0].password_hash)),
    ).toBe(true);
    expect(
      await verifyPasswordAsync("OldPassword!123", String(row.rows[0].password_hash)),
    ).toBe(false);

    expect(
      await revalidatedEnterpriseUserAuthoritative(oldClaims!, replicaA),
    ).toBeNull();
    expect(
      await revalidatedEnterpriseUserAuthoritative(oldClaims!, replicaB),
    ).toBeNull();

    const tokenRow = await pool.query(
      "SELECT revoked_at FROM enterprise_refresh_tokens WHERE id = $1",
      [existingRefresh!.id],
    );
    expect(tokenRow.rows[0].revoked_at).not.toBeNull();
    const staleReplica = resets[0] === winner ? replicaB : replicaA;
    staleReplica.recordSecurityEvent({
      orgId: seeded.orgId,
      severity: "warning",
      category: "test",
      message: "stale replica mutation",
    });
    await expect(staleReplica.flush()).rejects.toBeInstanceOf(
      TenantPersistenceConflictError,
    );
    const afterStaleFlush = await pool.query(
      "SELECT password_hash, credential_version FROM users WHERE id = $1",
      [seeded.userId],
    );
    expect(afterStaleFlush.rows[0].credential_version).toBe(winner.credentialVersion);
    expect(
      await verifyPasswordAsync(
        "NewPassword!456",
        String(afterStaleFlush.rows[0].password_hash),
      ),
    ).toBe(true);
    expect(
      await staleReplica.isRefreshTokenActiveAuthoritatively(existingRefresh!),
    ).toBe(false);
    expect(
      (
        await staleReplica.resetPasswordAuthoritatively({
          userId: seeded.userId,
          email: seeded.email,
          expectedCredentialVersion: seeded.credentialVersion,
          passwordHash: newPasswordHash,
        })
      ).ok,
    ).toBe(false);
  });

  it("permits one concurrent invitation acceptance across replicas and persists it", async () => {
    const seeded = await seedLifecycle("invite");
    const replicaA = await makeReplica();
    const replicaB = await makeReplica();
    const jti = `invite-${randomUUID()}`;
    const email = `invited-${randomUUID()}@example.test`;
    const passwordHash = await hashPasswordAsync("InvitePass!123");
    const params = {
      invitationId: jti,
      orgId: seeded.orgId,
      email,
      fullName: "Invited User",
      role: "viewer" as const,
      passwordHash,
    };
    const results = await Promise.all([
      replicaA.acceptInvitationAuthoritatively(params),
      replicaB.acceptInvitationAuthoritatively(params),
    ]);
    expect(results.map((result) => result.kind).sort()).toEqual([
      "accepted",
      "already_used",
    ]);
    const accepted = results.find((result) => result.kind === "accepted");
    if (!accepted || accepted.kind !== "accepted") {
      throw new Error("Expected one accepted invitation");
    }
    expect(accepted.membership.orgId).toBe(seeded.orgId);
    expect(accepted.user.credentialVersion).toBeTruthy();

    const counts = await pool.query(
      "SELECT " +
        "(SELECT count(*)::int FROM enterprise_invitation_consumptions WHERE jti = $1) AS consumptions, " +
        "(SELECT count(*)::int FROM users WHERE lower(email) = lower($2)) AS users, " +
        "(SELECT count(*)::int FROM memberships WHERE org_id = $3 AND user_id = $4) AS memberships",
      [jti, email, seeded.orgId, accepted.user.id],
    );
    expect(counts.rows[0]).toEqual({ consumptions: 1, users: 1, memberships: 1 });
    expect(await replicaA.isInvitationConsumedAuthoritatively(jti)).toBe(true);
    expect(await replicaB.isInvitationConsumedAuthoritatively(jti)).toBe(true);
    const loser = results[0]?.kind === "already_used" ? replicaA : replicaB;
    loser.recordSecurityEvent({
      orgId: seeded.orgId,
      severity: "warning",
      category: "test",
      message: "stale invitation replica mutation",
    });
    await expect(loser.flush()).rejects.toBeInstanceOf(
      TenantPersistenceConflictError,
    );
    const afterStaleFlush = await pool.query(
      "SELECT " +
        "(SELECT count(*)::int FROM users WHERE lower(email) = lower($1)) AS users, " +
        "(SELECT count(*)::int FROM enterprise_invitation_consumptions WHERE jti = $2) AS consumptions",
      [email, jti],
    );
    expect(afterStaleFlush.rows[0]).toEqual({ users: 1, consumptions: 1 });

    const fresh = await makeReplica();
    expect(fresh.isInvitationConsumed(jti)).toBe(true);
    expect(fresh.getUserByEmail(email)?.id).toBe(accepted.user.id);
  });

  it("fails closed when migration 015 is absent instead of using snapshot lifecycle state", async () => {
    const legacy = await createIsolatedDatabase(admin, TEST_URL!, false);
    try {
      const now = new Date().toISOString();
      await legacy.pool.query(
        "CREATE TABLE tenant_state_snapshots (" +
          "scope TEXT PRIMARY KEY, state JSONB NOT NULL, " +
          "updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), version BIGINT NOT NULL DEFAULT 0)",
      );
      await legacy.pool.query(
        "INSERT INTO organizations (id, slug, name, plan_tier, created_at) " +
          "VALUES ('legacy-org', 'legacy', 'Legacy', 'free', $1)",
        [now],
      );
      await legacy.pool.query(
        "INSERT INTO users (id, email, display_name, password_hash, created_at) " +
          "VALUES ('legacy-user', 'legacy@example.test', 'Legacy', 'scrypt$aa$bb', $1)",
        [now],
      );
      await legacy.pool.query(
        "INSERT INTO memberships (id, org_id, user_id, role, created_at) " +
          "VALUES ('legacy-member', 'legacy-org', 'legacy-user', 'owner', $1)",
        [now],
      );
      const snapshot = {
        version: 1,
        orgs: [],
        users: [
          {
            id: "legacy-user",
            email: "legacy@example.test",
            fullName: "Legacy",
            passwordHash: "scrypt$aa$bb",
            credentialVersion: "snapshot-version",
            createdAt: now,
          },
        ],
        memberships: [],
        apiKeys: [],
        projects: [],
        assets: [],
        auditLogsByOrg: {},
        subscriptionsByOrg: {},
        usageRecords: [],
        securityEvents: [],
      };
      await legacy.pool.query(
        "INSERT INTO tenant_state_snapshots (scope, state, version) VALUES ('singleton', $1::jsonb, 1)",
        [JSON.stringify(snapshot)],
      );
      const store = new TenantStore({
        pool: legacy.pool as unknown as TenantPersistencePool,
      });
      await expect(store.hydrateFromPostgres()).rejects.toBeInstanceOf(
        EnterpriseAuthStateUnavailableError,
      );
      await expect(
        store.getAuthoritativeUserAuthState("legacy-user"),
      ).rejects.toBeInstanceOf(EnterpriseAuthStateUnavailableError);
      await expect(
        store.isInvitationConsumedAuthoritatively("legacy-jti"),
      ).rejects.toBeInstanceOf(EnterpriseAuthStateUnavailableError);
      await expect(
        store.acceptInvitationAuthoritatively({
          invitationId: "legacy-jti",
          orgId: "legacy-org",
          email: "new@example.test",
          fullName: "New User",
          role: "viewer",
          passwordHash: "scrypt$aa$bb",
        }),
      ).rejects.toBeInstanceOf(EnterpriseAuthStateUnavailableError);
      await expect(
        store.resetPasswordAuthoritatively({
          userId: "legacy-user",
          email: "legacy@example.test",
          expectedCredentialVersion: "snapshot-version",
          passwordHash: "scrypt$aa$bb",
        }),
      ).rejects.toBeInstanceOf(EnterpriseAuthStateUnavailableError);
    } finally {
      await legacy.pool.end();
      await admin.query(`DROP DATABASE IF EXISTS "${legacy.name}" WITH (FORCE)`);
    }
  });
});
