import type {
  SubscriptionStatus,
  TenantPersistenceClient,
  TenantPersistencePool,
  TenantStoreSnapshot,
} from "./tenant-store.js";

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
 *
 * QT-53: the audit hash-version column is owned by migration
 * 007_audit_hash_version.sql and applied by the migration runner. This module
 * never issues ALTER/CREATE DDL for it. If the normalized schema is present
 * but enterprise_audit_logs.hash_version is missing, sync and hydrate fail
 * closed with AuditHashSchemaError rather than silently persisting or reading
 * versioned rows as legacy, or trying to add the column at runtime.
 */

type Queryable = Pick<TenantPersistenceClient, "query">;

/**
 * Fail-closed error for a normalized audit schema that predates the
 * hash-version migration. Callers must let this propagate (or surface it):
 * continuing would write/read v2 entries without their digest algorithm and
 * silently break chain verification.
 */
export class AuditHashSchemaError extends Error {
  constructor() {
    super(
      "Normalized audit persistence requires enterprise_audit_logs.hash_version; " +
        "apply migration 007_audit_hash_version.sql through the migration runner " +
        "(runtime DDL is not permitted)",
    );
    this.name = "AuditHashSchemaError";
  }
}

async function columnExists(
  client: Queryable,
  table: string,
  column: string,
): Promise<boolean> {
  const res = await client.query(
    "SELECT 1 AS ok FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = $2",
    [table, column],
  );
  return Boolean(res.rowCount && res.rowCount > 0);
}

async function tableExists(client: Queryable, table: string): Promise<boolean> {
  const res = await client.query("SELECT to_regclass($1) AS reg", [table]);
  return Boolean(res.rows[0] && res.rows[0].reg);
}

async function requireAuditHashVersionColumn(client: Queryable): Promise<void> {
  if (!(await columnExists(client, "enterprise_audit_logs", "hash_version"))) {
    throw new AuditHashSchemaError();
  }
}

/**
 * QT-98: normalized persistence relies on PostgreSQL RLS as a defense-in-depth
 * boundary alongside explicit org predicates. Superusers and roles with
 * BYPASSRLS silently disable that boundary, so normalized sync/hydration must
 * fail closed rather than read or mirror tenant rows under such a role.
 */
const REQUIRED_RLS_TABLES = [
  "projects",
  "crypto_assets",
  "tenant_api_keys",
  "enterprise_audit_logs",
  "usage_records",
  "subscriptions",
];
const OPTIONAL_RLS_TABLES = ["enterprise_refresh_tokens"];

async function normalizedSchemaPresent(client: Queryable): Promise<boolean> {
  const requiredTables = ["organizations", ...REQUIRED_RLS_TABLES];
  const present = new Set<string>();
  for (const table of [...requiredTables, ...OPTIONAL_RLS_TABLES]) {
    if (await tableExists(client, table)) present.add(table);
  }
  if (present.size === 0) return false;
  const missing = requiredTables.filter((table) => !present.has(table));
  if (missing.length > 0) {
    throw new Error(
      `Normalized tenant schema is partially provisioned; missing required tables: ${missing.join(", ")}`,
    );
  }
  return true;
}

async function assertRestrictedDatabaseRole(client: Queryable): Promise<void> {
  const roleRes = await client.query(
    "SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user",
  );
  const role = roleRes.rows[0];
  if (!role || role.rolsuper !== false || role.rolbypassrls !== false) {
    throw new Error(
      "Normalized tenant persistence requires a non-superuser database role without BYPASSRLS",
    );
  }

  const tableRes = await client.query(
    "SELECT c.relname, pg_get_userbyid(c.relowner) = current_user AS owned, " +
      "c.relrowsecurity, c.relforcerowsecurity " +
      "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace " +
      "WHERE n.nspname = current_schema() AND c.relname = ANY($1::text[])",
    [[...REQUIRED_RLS_TABLES, ...OPTIONAL_RLS_TABLES]],
  );
  const byName = new Map<string, Record<string, unknown>>();
  for (const row of tableRes.rows) byName.set(String(row.relname), row);
  const missing = REQUIRED_RLS_TABLES.filter((name) => !byName.has(name));
  if (missing.length > 0) {
    throw new Error(
      `Normalized tenant persistence requires a complete FORCE RLS schema; missing: ${missing.join(", ")}`,
    );
  }
  for (const [name, row] of byName) {
    if (
      row.owned !== false ||
      row.relrowsecurity !== true ||
      row.relforcerowsecurity !== true
    ) {
      throw new Error(
        `Normalized tenant persistence refuses table ${name}: the runtime role must not own it ` +
          "and RLS/FORCE RLS must be enabled",
      );
    }
  }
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
 * QT-48: compute which organizations actually changed between two snapshots
 * so `syncNormalizedState` can write only the mutated tenant instead of
 * rewriting every org's normalized rows on each flush. Returns `null` when
 * global (non-org-scoped) tables changed — organizations, users, or
 * memberships — or when there is no previous snapshot (full sync). When a
 * non-null scope is returned, `includeGlobal` is false and only the listed
 * orgs need their org-scoped tables mirrored.
 */
export interface NormalizedSyncScope {
  orgIds: Set<string>;
  includeGlobal: boolean;
}

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export function computeNormalizedSyncScope(
  prev: TenantStoreSnapshot | null,
  next: TenantStoreSnapshot,
): NormalizedSyncScope | null {
  if (!prev) return null;
  // Global tables: any change forces a full sync because removals prune rows
  // across the whole table and shared user rows may be referenced by any org.
  if (
    !sameJson(prev.orgs ?? [], next.orgs ?? []) ||
    !sameJson(prev.users ?? [], next.users ?? []) ||
    !sameJson(prev.memberships ?? [], next.memberships ?? [])
  ) {
    return null;
  }

  const orgIds = new Set<string>();

  const compareOrgScoped = <T extends { orgId: string }>(
    a: T[] | undefined,
    b: T[] | undefined,
  ): void => {
    const aBy = new Map<string, T[]>();
    const bBy = new Map<string, T[]>();
    for (const x of a ?? []) {
      const list = aBy.get(x.orgId);
      if (list) list.push(x);
      else aBy.set(x.orgId, [x]);
    }
    for (const x of b ?? []) {
      const list = bBy.get(x.orgId);
      if (list) list.push(x);
      else bBy.set(x.orgId, [x]);
    }
    const keys = new Set([...aBy.keys(), ...bBy.keys()]);
    for (const key of keys) {
      if (!sameJson(aBy.get(key) ?? [], bBy.get(key) ?? [])) {
        orgIds.add(key);
      }
    }
  };

  // apiKeys, projects, assets, usageRecords: orgId-bearing arrays.
  compareOrgScoped(prev.apiKeys, next.apiKeys);
  compareOrgScoped(prev.projects, next.projects);
  compareOrgScoped(prev.assets, next.assets);
  compareOrgScoped(prev.usageRecords, next.usageRecords);
  compareOrgScoped(prev.refreshTokens, next.refreshTokens);

  // auditLogsByOrg and subscriptionsByOrg are keyed by orgId.
  const auditKeys = new Set([
    ...Object.keys(prev.auditLogsByOrg ?? {}),
    ...Object.keys(next.auditLogsByOrg ?? {}),
  ]);
  for (const key of auditKeys) {
    if (!sameJson(prev.auditLogsByOrg?.[key] ?? [], next.auditLogsByOrg?.[key] ?? [])) {
      orgIds.add(key);
    }
  }
  const subKeys = new Set([
    ...Object.keys(prev.subscriptionsByOrg ?? {}),
    ...Object.keys(next.subscriptionsByOrg ?? {}),
  ]);
  for (const key of subKeys) {
    if (!sameJson(prev.subscriptionsByOrg?.[key] ?? null, next.subscriptionsByOrg?.[key] ?? null)) {
      orgIds.add(key);
    }
  }

  return { orgIds, includeGlobal: false };
}

/**
 * Mirror the full snapshot into normalized tables inside the caller's
 * transaction. No-op (returns false) when the migration-002 schema is absent.
 *
 * When `scope` is provided with `includeGlobal: false` and a non-empty
 * `orgIds`, only those tenants' org-scoped rows are rewritten (QT-48 bounded
 * per-tenant writes). Global tables are left untouched because a caller only
 * supplies a scoped diff when orgs/users/memberships were unchanged.
 */
export async function syncNormalizedState(
  client: TenantPersistenceClient,
  state: TenantStoreSnapshot,
  scope?: NormalizedSyncScope | null,
): Promise<boolean> {
  if (!(await normalizedSchemaPresent(client))) return false;
  await assertRestrictedDatabaseRole(client);
  const usersHaveVerification =
    (await columnExists(client, "users", "email_verified")) &&
    (await columnExists(client, "users", "email_verified_at"));
  const refreshTokensTable = await tableExists(client, "enterprise_refresh_tokens");
  await requireAuditHashVersionColumn(client);

  const scopedOnly =
    scope !== undefined &&
    scope !== null &&
    scope.includeGlobal === false &&
    scope.orgIds.size > 0;
  const scopedOrgIds: Set<string> | null = scopedOnly ? scope.orgIds : null;

  if (!scopedOnly) {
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
      if (usersHaveVerification) {
        await client.query(
          "INSERT INTO users (id, email, display_name, password_hash, email_verified, email_verified_at, created_at) " +
            "VALUES ($1, $2, $3, $4, $5, $6, $7) " +
            "ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, display_name = EXCLUDED.display_name, " +
            "password_hash = EXCLUDED.password_hash, email_verified = EXCLUDED.email_verified, " +
            "email_verified_at = EXCLUDED.email_verified_at",
          [
            user.id,
            user.email,
            user.fullName,
            user.passwordHash,
            user.emailVerified === true,
            user.emailVerifiedAt ?? null,
            user.createdAt,
          ],
        );
      } else {
        await client.query(
          "INSERT INTO users (id, email, display_name, password_hash, created_at) " +
            "VALUES ($1, $2, $3, $4, $5) " +
            "ON CONFLICT (id) DO UPDATE SET email = EXCLUDED.email, display_name = EXCLUDED.display_name, " +
            "password_hash = EXCLUDED.password_hash",
          [user.id, user.email, user.fullName, user.passwordHash, user.createdAt],
        );
      }
    }
  }

  const existingOrgsRes = await client.query("SELECT id FROM organizations");
  const existingOrgIds = new Set(
    existingOrgsRes.rows.map((r) => String(r.id)).filter((id) => id.length > 0),
  );
  const snapshotOrgIds = new Set((state.orgs ?? []).map((o) => o.id));
  // Scoped sync only visits the orgs in the scope; full sync visits every org.
  const allOrgIds = scopedOrgIds
    ? new Set(scopedOrgIds)
    : new Set([...existingOrgIds, ...snapshotOrgIds]);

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
          "resource_id, metadata, previous_hash, entry_hash, created_at, hash_version) " +
          "VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10,$11,$12) ON CONFLICT (id) DO NOTHING",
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
          log.hashVersion ?? 1,
        ],
      );
    }
    for (const usageRow of usage) {
      await client.query(
        "INSERT INTO usage_records (id, org_id, metric, quantity, period_ym, created_at) " +
          "VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO UPDATE SET " +
          "metric = EXCLUDED.metric, quantity = EXCLUDED.quantity, period_ym = EXCLUDED.period_ym",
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

    if (refreshTokensTable) {
      const tokens = (state.refreshTokens ?? []).filter((t) => t.orgId === orgId);
      await deleteStale(client, "enterprise_refresh_tokens", orgId, tokens.map((t) => t.id));
      for (const token of tokens) {
        await client.query(
          "INSERT INTO enterprise_refresh_tokens (id, org_id, user_id, token_hash, family_id, expires_at, " +
            "revoked_at, replaced_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) " +
            "ON CONFLICT (id) DO UPDATE SET revoked_at = EXCLUDED.revoked_at, replaced_by = EXCLUDED.replaced_by",
          [
            token.id,
            token.orgId,
            token.userId,
            token.tokenHash,
            token.familyId,
            token.expiresAt,
            token.revokedAt,
            token.replacedBy,
            token.createdAt,
          ],
        );
      }
    }
  }

  if (!scopedOnly) {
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
  }
  return true;
}

/**
 * Read the normalized tables back into a TenantStoreSnapshot. Returns null when
 * the schema is absent or has no organizations (caller keeps snapshot state).
 */
export async function hydrateNormalizedState(
  pool: TenantPersistencePool,
): Promise<TenantStoreSnapshot | null> {
  if (!(await normalizedSchemaPresent(pool))) return null;
  await assertRestrictedDatabaseRole(pool);
  const orgsRes = await pool.query(
    "SELECT id, slug, name, plan_tier, created_at FROM organizations ORDER BY created_at",
  );
  if (!orgsRes.rowCount) return null;
  await requireAuditHashVersionColumn(pool);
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
  const usersRes = await pool.query(
    usersHaveVerification
      ? "SELECT id, email, display_name, password_hash, email_verified, email_verified_at, created_at FROM users"
      : "SELECT id, email, display_name, password_hash, created_at FROM users",
  );
  const users = usersRes.rows.map((r) => {
    const email = String(r.email);
    return {
      id: String(r.id),
      email,
      fullName: String(r.display_name),
      passwordHash: String(r.password_hash),
      ...(usersHaveVerification
        ? {
            emailVerified: Boolean(r.email_verified),
            emailVerifiedAt: r.email_verified_at ? new Date(String(r.email_verified_at)).toISOString() : null,
          }
        : {}),
      createdAt: new Date(String(r.created_at)).toISOString(),
    };
  });

  const memberships: TenantStoreSnapshot["memberships"] = [];
  const projects: TenantStoreSnapshot["projects"] = [];
  const assets: TenantStoreSnapshot["assets"] = [];
  const apiKeys: TenantStoreSnapshot["apiKeys"] = [];
  const usageRecords: TenantStoreSnapshot["usageRecords"] = [];
  const auditLogsByOrg: TenantStoreSnapshot["auditLogsByOrg"] = {};
  const subscriptionsByOrg: TenantStoreSnapshot["subscriptionsByOrg"] = {};
  const refreshTokens: NonNullable<TenantStoreSnapshot["refreshTokens"]> = [];
  const refreshTokensTable = await tableExists(pool, "enterprise_refresh_tokens");

  for (const org of orgs) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await setOrgGuc(client, org.id);
      const m = await client.query(
        "SELECT id, org_id, user_id, role, created_at FROM memberships WHERE org_id = $1 ORDER BY created_at",
        [org.id],
      );
      for (const r of m.rows) {
        memberships.push({
          id: String(r.id),
          orgId: String(r.org_id),
          userId: String(r.user_id),
          role: String(r.role) as "owner" | "admin" | "security_engineer" | "auditor",
          createdAt: new Date(String(r.created_at)).toISOString(),
        });
      }
      const p = await client.query(
        "SELECT id, org_id, name, description, repo_url, environment, crqc_horizon_years, created_by, created_at, updated_at " +
          "FROM projects WHERE org_id = $1 ORDER BY created_at",
        [org.id],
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
          "data_shelf_life_years, migration_status, notes, created_at, updated_at FROM crypto_assets " +
          "WHERE org_id = $1 ORDER BY created_at",
        [org.id],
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
        "SELECT id, org_id, name, key_prefix, key_hash, scopes, created_by, revoked_at, created_at " +
          "FROM tenant_api_keys WHERE org_id = $1 ORDER BY created_at",
        [org.id],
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
        "SELECT id, org_id, actor_id, actor_email, action, resource_type, resource_id, metadata, previous_hash, entry_hash, created_at, hash_version " +
          "FROM enterprise_audit_logs WHERE org_id = $1 ORDER BY created_at",
        [org.id],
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
        // pg parses TIMESTAMPTZ into a Date. String(date) drops milliseconds,
        // which would change the digest input (createdAt) on hydration.
        createdAt:
          r.created_at instanceof Date
            ? r.created_at.toISOString()
            : new Date(String(r.created_at)).toISOString(),
        hashVersion: Number(r.hash_version ?? 1),
      }));
      const s = await client.query(
        "SELECT org_id, plan_id, status, billing_cycle, provider_customer_id, provider_subscription_id, " +
          "current_period_start, current_period_end, updated_at FROM subscriptions WHERE org_id = $1",
        [org.id],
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
        "SELECT id, org_id, metric, quantity, period_ym, created_at FROM usage_records " +
          "WHERE org_id = $1 ORDER BY created_at",
        [org.id],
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
      if (refreshTokensTable) {
        const t = await client.query(
          "SELECT id, org_id, user_id, token_hash, family_id, expires_at, revoked_at, replaced_by, created_at " +
            "FROM enterprise_refresh_tokens WHERE org_id = $1 ORDER BY created_at",
          [org.id],
        );
        for (const r of t.rows) {
          refreshTokens.push({
            id: String(r.id),
            userId: String(r.user_id),
            orgId: String(r.org_id),
            tokenHash: String(r.token_hash),
            familyId: String(r.family_id),
            expiresAt: new Date(String(r.expires_at)).toISOString(),
            revokedAt: r.revoked_at ? new Date(String(r.revoked_at)).toISOString() : null,
            replacedBy: r.replaced_by ? String(r.replaced_by) : null,
            createdAt: new Date(String(r.created_at)).toISOString(),
          });
        }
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
    securityEvents: [],
  };
}
