import type {
  SubscriptionStatus,
  TenantPersistenceClient,
  TenantPersistencePool,
  TenantStoreSnapshot,
} from "./tenant-store.js";
import { EnterpriseAuthStateUnavailableError } from "./enterprise-auth-state-error.js";

/**
 * F-06 — normalized per-table persistence for TenantStore.
 *
 * The locked JSONB snapshot remains the concurrency-control record (D-02),
 * while these helpers mirror the same state into the normalized tables from
 * migration 002 (and 003 where present) using Row-Level Security: every
 * org-scoped statement runs after `set_config('app.current_org_id', orgId,
 * true)` in the caller's transaction. On boot, state is hydrated from these
 * tables when they contain organizations (falling back to the snapshot for
 * installations that have not run the migrations).
 *
 * Honest boundary: TenantStore is still an in-memory working set flushed at
 * request end, so this is not yet per-request repository CRUD across replicas;
 * what changes is that normalized RLS tables are now a real runtime
 * persistence path, kept consistent with the version-checked snapshot in the
 * same transaction.
 */

type Queryable = Pick<TenantPersistenceClient, "query">;

async function columnExists(
  client: Queryable,
  table: string,
  column: string,
): Promise<boolean> {
  const res = await client.query(
    "SELECT 1 AS ok FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2",
    [table, column],
  );
  return Boolean(res.rowCount && res.rowCount > 0);
}

async function tableExists(client: Queryable, table: string): Promise<boolean> {
  const res = await client.query("SELECT to_regclass($1) AS reg", [`public.${table}`]);
  return Boolean(res.rows[0] && res.rows[0].reg);
}

async function setOrgGuc(client: Queryable, orgId: string): Promise<void> {
  await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
}

async function deleteStale(client: Queryable, table: string, orgId: string, keepIds: string[]): Promise<void> {
  await client.query(
    `DELETE FROM ${table} WHERE org_id = $1 AND NOT (id = ANY($2::text[]))`,
    [orgId, keepIds],
  );
}

async function deleteOrgRows(client: Queryable, table: string, orgId: string): Promise<void> {
  await client.query(`DELETE FROM ${table} WHERE org_id = $1`, [orgId]);
}

/**
 * Mirror the full snapshot into normalized tables inside the caller's
 * transaction. No-op (returns false) when the migration-002 schema is absent.
 */
export async function syncNormalizedState(
  client: TenantPersistenceClient,
  state: TenantStoreSnapshot,
): Promise<boolean> {
  let schemaReady = false;
  try {
    schemaReady =
      (await tableExists(client, "organizations")) && (await tableExists(client, "projects"));
  } catch {
    // Pool/client without the normalized schema (or restricted visibility):
    // keep the version-checked snapshot as the durable record.
    return false;
  }
  if (!schemaReady) {
    return false;
  }
  const usersHaveVerification =
    (await columnExists(client, "users", "email_verified")) &&
    (await columnExists(client, "users", "email_verified_at"));
  const usersHaveCredentialVersion = await columnExists(client, "users", "credential_version");
  const invitationConsumptionsTable = await tableExists(
    client,
    "enterprise_invitation_consumptions",
  );
  const refreshTokensTable = await tableExists(client, "enterprise_refresh_tokens");
  const refreshTokensHaveCredentialVersion =
    refreshTokensTable &&
    (await columnExists(client, "enterprise_refresh_tokens", "credential_version"));
  if (
    !usersHaveCredentialVersion ||
    !invitationConsumptionsTable ||
    !refreshTokensTable ||
    !refreshTokensHaveCredentialVersion
  ) {
    throw new EnterpriseAuthStateUnavailableError();
  }

  // Base tables (no RLS): upsert current owners first so scoped FKs resolve.
  for (const org of state.orgs ?? []) {
    await client.query(
      "INSERT INTO organizations (id, slug, name, plan_tier, status, created_at, updated_at) " +
        "VALUES ($1, $2, $3, $4, 'active', $5, $5) " +
        "ON CONFLICT (id) DO UPDATE SET slug = EXCLUDED.slug, name = EXCLUDED.name, " +
        "plan_tier = EXCLUDED.plan_tier, updated_at = now()",
      [org.id, org.slug, org.name, org.planTier, org.createdAt],
    );
  }
  for (const user of state.users ?? []) {
    if (!user.credentialVersion) throw new EnterpriseAuthStateUnavailableError();
    if (usersHaveVerification) {
      await client.query(
        "INSERT INTO users (id, email, display_name, password_hash, credential_version, email_verified, email_verified_at, created_at) " +
          "VALUES ($1, $2, $3, $4, $5, $6, $7, $8) " +
          "ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, display_name = EXCLUDED.display_name, " +
          "password_hash = CASE WHEN users.credential_version = EXCLUDED.credential_version " +
          "THEN EXCLUDED.password_hash ELSE users.password_hash END, " +
          "credential_version = CASE WHEN users.credential_version = EXCLUDED.credential_version " +
          "THEN EXCLUDED.credential_version ELSE users.credential_version END, " +
          "email_verified = CASE WHEN users.credential_version = EXCLUDED.credential_version " +
          "THEN EXCLUDED.email_verified ELSE users.email_verified END, " +
          "email_verified_at = CASE WHEN users.credential_version = EXCLUDED.credential_version " +
          "THEN EXCLUDED.email_verified_at ELSE users.email_verified_at END",
        [
          user.id,
          user.email,
          user.fullName,
          user.passwordHash,
          user.credentialVersion,
          user.emailVerified === true,
          user.emailVerifiedAt ?? null,
          user.createdAt,
        ],
      );
    } else {
      await client.query(
        "INSERT INTO users (id, email, display_name, password_hash, credential_version, created_at) " +
          "VALUES ($1, $2, $3, $4, $5, $6) " +
          "ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, display_name = EXCLUDED.display_name, " +
          "password_hash = CASE WHEN users.credential_version = EXCLUDED.credential_version " +
          "THEN EXCLUDED.password_hash ELSE users.password_hash END, " +
          "credential_version = CASE WHEN users.credential_version = EXCLUDED.credential_version " +
          "THEN EXCLUDED.credential_version ELSE users.credential_version END",
        [user.id, user.email, user.fullName, user.passwordHash, user.credentialVersion, user.createdAt],
      );
    }
  }

  const existingOrgsRes = await client.query("SELECT id FROM organizations");
  const existingOrgIds = new Set(
    existingOrgsRes.rows.map((r) => String(r.id)).filter((id) => id.length > 0),
  );
  const snapshotOrgIds = new Set((state.orgs ?? []).map((o) => o.id));
  const allOrgIds = new Set([...existingOrgIds, ...snapshotOrgIds]);

  const byOrg = <T extends { orgId: string }>(items: T[] | undefined): Map<string, T[]> => {
    const map = new Map<string, T[]>();
    for (const item of items ?? []) {
      const list = map.get(item.orgId);
      if (list) list.push(item);
      else map.set(item.orgId, [item]);
    }
    return map;
  };
  const projectsByOrg = byOrg(state.projects);
  const assetsByOrg = byOrg(state.assets);
  const apiKeysByOrg = byOrg(state.apiKeys);
  const usageByOrg = byOrg(state.usageRecords);
  const auditByOrg = new Map<string, TenantStoreSnapshot["auditLogsByOrg"][string]>();
  for (const [orgId, logs] of Object.entries(state.auditLogsByOrg ?? {})) {
    auditByOrg.set(orgId, logs);
  }

  for (const orgId of allOrgIds) {
    await setOrgGuc(client, orgId);
    const kept = snapshotOrgIds.has(orgId);
    if (!kept) {
      // Organisation was removed from the snapshot: clear its scoped rows
      // while the RLS GUC still lets the role see exactly that tenant.
      for (const table of [
        "crypto_assets",
        "projects",
        "tenant_api_keys",
        "enterprise_audit_logs",
        "usage_records",
        "subscriptions",
      ]) {
        await deleteOrgRows(client, table, orgId);
      }
      continue;
    }

    const projects = projectsByOrg.get(orgId) ?? [];
    const assets = assetsByOrg.get(orgId) ?? [];
    const apiKeys = apiKeysByOrg.get(orgId) ?? [];
    const usage = usageByOrg.get(orgId) ?? [];
    const audits = auditByOrg.get(orgId) ?? [];

    await deleteStale(client, "crypto_assets", orgId, assets.map((a) => a.id));
    await deleteStale(client, "projects", orgId, projects.map((p) => p.id));
    await deleteStale(client, "tenant_api_keys", orgId, apiKeys.map((k) => k.id));
    await deleteStale(client, "enterprise_audit_logs", orgId, audits.map((l) => l.id));
    await deleteStale(client, "usage_records", orgId, usage.map((u) => u.id));

    for (const project of projects) {
      await client.query(
        "INSERT INTO projects (id, org_id, name, description, repo_url, environment, crqc_horizon_years, " +
          "created_by, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) " +
          "ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, description = EXCLUDED.description, " +
          "repo_url = EXCLUDED.repo_url, environment = EXCLUDED.environment, " +
          "crqc_horizon_years = EXCLUDED.crqc_horizon_years, updated_at = EXCLUDED.updated_at",
        [
          project.id,
          project.orgId,
          project.name,
          project.description,
          project.repositoryRef,
          project.environment,
          project.crqcHorizonYears,
          project.createdBy,
          project.createdAt,
          project.updatedAt,
        ],
      );
    }
    for (const asset of assets) {
      await client.query(
        "INSERT INTO crypto_assets (id, org_id, project_id, name, algorithm, key_size, criticality, location, " +
          "internet_facing, data_shelf_life_years, migration_status, notes, created_at, updated_at) " +
          "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) " +
          "ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, algorithm = EXCLUDED.algorithm, " +
          "key_size = EXCLUDED.key_size, criticality = EXCLUDED.criticality, location = EXCLUDED.location, " +
          "internet_facing = EXCLUDED.internet_facing, data_shelf_life_years = EXCLUDED.data_shelf_life_years, " +
          "migration_status = EXCLUDED.migration_status, notes = EXCLUDED.notes, updated_at = EXCLUDED.updated_at",
        [
          asset.id,
          asset.orgId,
          asset.projectId,
          asset.name,
          asset.algorithm,
          asset.keySize,
          asset.criticality,
          asset.location,
          asset.internetFacing,
          asset.dataShelfLifeYears,
          asset.migrationStatus,
          asset.notes,
          asset.createdAt,
          asset.updatedAt,
        ],
      );
    }
    for (const key of apiKeys) {
      await client.query(
        "INSERT INTO tenant_api_keys (id, org_id, name, key_prefix, key_hash, scopes, created_by, revoked_at, created_at) " +
          "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) " +
          "ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, key_prefix = EXCLUDED.key_prefix, " +
          "key_hash = EXCLUDED.key_hash, scopes = EXCLUDED.scopes, created_by = EXCLUDED.created_by, " +
          "revoked_at = EXCLUDED.revoked_at",
        [
          key.id,
          key.orgId,
          key.name,
          key.keyPrefix,
          key.keyHash,
          key.scopes,
          key.createdBy,
          key.revokedAt,
          key.createdAt,
        ],
      );
    }
    for (const log of audits) {
      await client.query(
        "INSERT INTO enterprise_audit_logs (id, org_id, actor_id, actor_email, action, resource_type, " +
          "resource_id, metadata, previous_hash, entry_hash, created_at) " +
          "VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11) ON CONFLICT (id) DO NOTHING",
        [
          log.id,
          log.orgId,
          log.actorUserId,
          log.actorEmail,
          log.action,
          log.resourceType,
          log.resourceId,
          JSON.stringify(log.metadata ?? {}),
          log.prevHash,
          log.entryHash,
          log.createdAt,
        ],
      );
    }
    for (const usageRow of usage) {
      await client.query(
        "INSERT INTO usage_records (id, org_id, metric, quantity, period_ym, created_at) " +
          "VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING",
        [usageRow.id, usageRow.orgId, usageRow.metric, usageRow.quantity, usageRow.periodKey, usageRow.recordedAt],
      );
    }
    const sub = state.subscriptionsByOrg?.[orgId];
    if (sub) {
      await client.query(
        "INSERT INTO subscriptions (org_id, plan_id, status, billing_cycle, provider_customer_id, " +
          "provider_subscription_id, current_period_start, current_period_end, updated_at) " +
          "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (org_id) DO UPDATE SET " +
          "plan_id = EXCLUDED.plan_id, status = EXCLUDED.status, billing_cycle = EXCLUDED.billing_cycle, " +
          "provider_customer_id = EXCLUDED.provider_customer_id, " +
          "provider_subscription_id = EXCLUDED.provider_subscription_id, " +
          "current_period_start = EXCLUDED.current_period_start, " +
          "current_period_end = EXCLUDED.current_period_end, updated_at = EXCLUDED.updated_at",
        [
          orgId,
          sub.planTier,
          sub.status,
          sub.billingCycle,
          sub.providerCustomerId,
          sub.providerSubscriptionId,
          sub.currentPeriodStart,
          sub.currentPeriodEnd,
          sub.updatedAt,
        ],
      );
    } else {
      await client.query("DELETE FROM subscriptions WHERE org_id = $1", [orgId]);
    }

    const tokens = (state.refreshTokens ?? []).filter((t) => t.orgId === orgId);
    await deleteStale(client, "enterprise_refresh_tokens", orgId, tokens.map((t) => t.id));
    for (const token of tokens) {
      if (!token.credentialVersion) throw new EnterpriseAuthStateUnavailableError();
      await client.query(
        "INSERT INTO enterprise_refresh_tokens (id, org_id, user_id, token_hash, family_id, " +
          "credential_version, expires_at, revoked_at, replaced_by, created_at) " +
          "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) " +
          "ON CONFLICT (id) DO UPDATE SET " +
          "revoked_at = COALESCE(enterprise_refresh_tokens.revoked_at, EXCLUDED.revoked_at), " +
          "replaced_by = COALESCE(enterprise_refresh_tokens.replaced_by, EXCLUDED.replaced_by), " +
          "credential_version = CASE WHEN enterprise_refresh_tokens.credential_version = EXCLUDED.credential_version " +
          "THEN EXCLUDED.credential_version ELSE enterprise_refresh_tokens.credential_version END",
        [
          token.id,
          token.orgId,
          token.userId,
          token.tokenHash,
          token.familyId,
          token.credentialVersion,
          token.expiresAt,
          token.revokedAt,
          token.replacedBy,
          token.createdAt,
        ],
      );
    }
  }

  // Memberships (no RLS): replace the set to match the snapshot.
  const membershipIds = (state.memberships ?? []).map((m) => m.id);
  await client.query("DELETE FROM memberships WHERE NOT (id = ANY($1::text[]))", [membershipIds]);
  for (const m of state.memberships ?? []) {
    await client.query(
      "INSERT INTO memberships (id, org_id, user_id, role, created_at) VALUES ($1,$2,$3,$4,$5) " +
        "ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role",
      [m.id, m.orgId, m.userId, m.role, m.createdAt],
    );
  }

  const orgIds = (state.orgs ?? []).map((o) => o.id);
  await client.query("DELETE FROM organizations WHERE NOT (id = ANY($1::text[]))", [orgIds]);
  const userIds = (state.users ?? []).map((u) => u.id);
  await client.query("DELETE FROM users WHERE NOT (id = ANY($1::text[]))", [userIds]);
  return true;
}

/**
 * Read the normalized tables back into a TenantStoreSnapshot. Returns null when
 * the schema is absent or has no organizations (caller keeps snapshot state).
 */
export async function hydrateNormalizedState(
  pool: TenantPersistencePool,
): Promise<TenantStoreSnapshot | null> {
  const probe = await pool.query("SELECT to_regclass($1) AS reg", ["public.organizations"]);
  if (!probe.rows[0]?.reg) return null;
  const orgsRes = await pool.query(
    "SELECT id, slug, name, plan_tier, created_at FROM organizations ORDER BY created_at",
  );
  if (!orgsRes.rowCount) return null;
  const orgs = orgsRes.rows.map((r) => ({
    id: String(r.id),
    slug: String(r.slug),
    name: String(r.name),
    planTier: String(r.plan_tier) as "free" | "pro" | "enterprise",
    createdAt: new Date(String(r.created_at)).toISOString(),
  }));

  const usersHaveVerification =
    (await columnExists(pool, "users", "email_verified")) &&
    (await columnExists(pool, "users", "email_verified_at"));
  const usersHaveCredentialVersion = await columnExists(pool, "users", "credential_version");
  const invitationConsumptionsTable = await tableExists(
    pool,
    "enterprise_invitation_consumptions",
  );
  const refreshTokensTable = await tableExists(pool, "enterprise_refresh_tokens");
  const refreshTokensHaveCredentialVersion =
    refreshTokensTable &&
    (await columnExists(pool, "enterprise_refresh_tokens", "credential_version"));
  if (
    !usersHaveCredentialVersion ||
    !invitationConsumptionsTable ||
    !refreshTokensTable ||
    !refreshTokensHaveCredentialVersion
  ) {
    throw new EnterpriseAuthStateUnavailableError();
  }
  const usersRes = await pool.query(
    usersHaveVerification
      ? "SELECT id, email, display_name, password_hash, credential_version, email_verified, email_verified_at, created_at FROM users"
      : "SELECT id, email, display_name, password_hash, credential_version, created_at FROM users",
  );
  const users = usersRes.rows.map((r) => {
    const email = String(r.email);
    const rawVersion = r.credential_version;
    const credentialVersion = typeof rawVersion === "string" ? rawVersion.trim() : "";
    if (!credentialVersion) throw new EnterpriseAuthStateUnavailableError();
    return {
      id: String(r.id),
      email,
      fullName: String(r.display_name),
      passwordHash: String(r.password_hash),
      credentialVersion,
      ...(usersHaveVerification
        ? {
            emailVerified: Boolean(r.email_verified),
            emailVerifiedAt: r.email_verified_at ? new Date(String(r.email_verified_at)).toISOString() : null,
          }
        : {}),
      createdAt: new Date(String(r.created_at)).toISOString(),
    };
  });

  const membershipsRes = await pool.query(
    "SELECT id, org_id, user_id, role, created_at FROM memberships",
  );
  const memberships = membershipsRes.rows.map((r) => ({
    id: String(r.id),
    orgId: String(r.org_id),
    userId: String(r.user_id),
    role: String(r.role) as "owner" | "admin" | "security_engineer" | "auditor",
    createdAt: new Date(String(r.created_at)).toISOString(),
  }));

  const projects: TenantStoreSnapshot["projects"] = [];
  const assets: TenantStoreSnapshot["assets"] = [];
  const apiKeys: TenantStoreSnapshot["apiKeys"] = [];
  const usageRecords: TenantStoreSnapshot["usageRecords"] = [];
  const auditLogsByOrg: TenantStoreSnapshot["auditLogsByOrg"] = {};
  const subscriptionsByOrg: TenantStoreSnapshot["subscriptionsByOrg"] = {};
  const refreshTokens: NonNullable<TenantStoreSnapshot["refreshTokens"]> = [];

  for (const org of orgs) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await setOrgGuc(client, org.id);
      const p = await client.query(
        "SELECT id, org_id, name, description, repo_url, environment, crqc_horizon_years, created_by, created_at, updated_at " +
          "FROM projects ORDER BY created_at",
      );
      for (const r of p.rows) {
        projects.push({
          id: String(r.id),
          orgId: String(r.org_id),
          name: String(r.name),
          description: String(r.description ?? ""),
          repositoryRef: String(r.repo_url ?? ""),
          environment: String(r.environment) as "production" | "staging" | "development",
          crqcHorizonYears: Number(r.crqc_horizon_years ?? 8),
          createdBy: String(r.created_by ?? ""),
          createdAt: new Date(String(r.created_at)).toISOString(),
          updatedAt: new Date(String(r.updated_at)).toISOString(),
        });
      }
      const a = await client.query(
        "SELECT id, org_id, project_id, name, algorithm, key_size, criticality, location, internet_facing, " +
          "data_shelf_life_years, migration_status, notes, created_at, updated_at FROM crypto_assets ORDER BY created_at",
      );
      for (const r of a.rows) {
        assets.push({
          id: String(r.id),
          orgId: String(r.org_id),
          projectId: String(r.project_id),
          name: String(r.name),
          algorithm: String(r.algorithm),
          keySize: r.key_size === null || r.key_size === undefined ? null : Number(r.key_size),
          criticality: String(r.criticality) as "Critical" | "High" | "Medium" | "Low",
          location: String(r.location ?? ""),
          internetFacing: Boolean(r.internet_facing),
          dataShelfLifeYears: Number(r.data_shelf_life_years ?? 7),
          migrationStatus: String(r.migration_status) as
            | "discovered"
            | "in_progress"
            | "hybrid_deployed"
            | "migrated"
            | "accepted_risk",
          notes: String(r.notes ?? ""),
          createdAt: new Date(String(r.created_at)).toISOString(),
          updatedAt: new Date(String(r.updated_at)).toISOString(),
        });
      }
      const k = await client.query(
        "SELECT id, org_id, name, key_prefix, key_hash, scopes, created_by, revoked_at, created_at FROM tenant_api_keys",
      );
      for (const r of k.rows) {
        apiKeys.push({
          id: String(r.id),
          orgId: String(r.org_id),
          name: String(r.name),
          keyPrefix: String(r.key_prefix),
          keyHash: String(r.key_hash),
          scopes: Array.isArray(r.scopes) ? (r.scopes as string[]) : [],
          createdBy: String(r.created_by ?? ""),
          revokedAt: r.revoked_at ? new Date(String(r.revoked_at)).toISOString() : null,
          createdAt: new Date(String(r.created_at)).toISOString(),
        });
      }
      const l = await client.query(
        "SELECT id, org_id, actor_id, actor_email, action, resource_type, resource_id, metadata, previous_hash, entry_hash, created_at " +
          "FROM enterprise_audit_logs ORDER BY created_at",
      );
      auditLogsByOrg[org.id] = l.rows.map((r) => ({
        id: String(r.id),
        orgId: String(r.org_id),
        actorUserId: r.actor_id === null || r.actor_id === undefined ? null : String(r.actor_id),
        actorEmail: String(r.actor_email ?? ""),
        action: String(r.action),
        resourceType: String(r.resource_type),
        resourceId: String(r.resource_id),
        metadata:
          r.metadata && typeof r.metadata === "object"
            ? (r.metadata as Record<string, unknown>)
            : {},
        prevHash: String(r.previous_hash),
        entryHash: String(r.entry_hash),
        createdAt: new Date(String(r.created_at)).toISOString(),
      }));
      const s = await client.query(
        "SELECT org_id, plan_id, status, billing_cycle, provider_customer_id, provider_subscription_id, " +
          "current_period_start, current_period_end, updated_at FROM subscriptions",
      );
      for (const r of s.rows) {
        subscriptionsByOrg[org.id] = {
          id: String(r.org_id),
          orgId: String(r.org_id),
          planTier: String(r.plan_id) as "free" | "pro" | "enterprise",
        status: String(r.status) as SubscriptionStatus,
          billingCycle: String(r.billing_cycle ?? "monthly") as "monthly" | "annual",
          providerCustomerId: r.provider_customer_id ? String(r.provider_customer_id) : null,
          providerSubscriptionId: r.provider_subscription_id
            ? String(r.provider_subscription_id)
            : null,
          currentPeriodStart: new Date(String(r.current_period_start)).toISOString(),
          currentPeriodEnd: new Date(String(r.current_period_end)).toISOString(),
          updatedAt: new Date(String(r.updated_at)).toISOString(),
        };
      }
      const u = await client.query(
        "SELECT id, org_id, metric, quantity, period_ym, created_at FROM usage_records ORDER BY created_at",
      );
      for (const r of u.rows) {
        usageRecords.push({
          id: String(r.id),
          orgId: String(r.org_id),
          metric: String(r.metric) as "scans" | "ai_queries" | "reports" | "kms_signs",
          quantity: Number(r.quantity ?? 1),
          periodKey: String(r.period_ym),
          recordedAt: new Date(String(r.created_at)).toISOString(),
        });
      }
      const t = await client.query(
        "SELECT id, org_id, user_id, token_hash, family_id, credential_version, expires_at, " +
          "revoked_at, replaced_by, created_at FROM enterprise_refresh_tokens",
      );
      for (const r of t.rows) {
        const rawVersion = r.credential_version;
        const credentialVersion = typeof rawVersion === "string" ? rawVersion.trim() : "";
        if (!credentialVersion) throw new EnterpriseAuthStateUnavailableError();
        refreshTokens.push({
          id: String(r.id),
          userId: String(r.user_id),
          orgId: String(r.org_id),
          tokenHash: String(r.token_hash),
          familyId: String(r.family_id),
          credentialVersion,
          expiresAt: new Date(String(r.expires_at)).toISOString(),
          revokedAt: r.revoked_at ? new Date(String(r.revoked_at)).toISOString() : null,
          replacedBy: r.replaced_by ? String(r.replaced_by) : null,
          createdAt: new Date(String(r.created_at)).toISOString(),
        });
      }
      await client.query("COMMIT");
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // ignore rollback failure; surface original
      }
      throw err;
    } finally {
      client.release();
    }
  }

  const consumedRes = await pool.query(
    "SELECT jti FROM enterprise_invitation_consumptions ORDER BY consumed_at",
  );
  const consumedInvitationIds = consumedRes.rows
    .map((r) => String(r.jti))
    .filter((id) => id.length > 0 && id.length <= 128);

  return {
    version: 1,
    orgs,
    users,
    memberships,
    apiKeys,
    projects,
    assets,
    auditLogsByOrg,
    subscriptionsByOrg,
    usageRecords,
    refreshTokens,
    ...(consumedInvitationIds.length > 0 ? { consumedInvitationIds } : {}),
    securityEvents: [],
  };
}
