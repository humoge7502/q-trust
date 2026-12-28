import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import { pool as pgPool } from "./indexer.js";
import type { EnterpriseRole } from "./enterprise-auth.js";
import {
  hydrateNormalizedState,
  syncNormalizedState,
} from "./tenant-normalized-store.js";

/**
 * Stage 4, 5 & 6 — Multi-Tenant Enterprise Data Store.
 *
 * Provides strict tenant-scoped CRUD for organizations, users, memberships,
 * scoped API keys, projects, cryptographic assets, tamper-evident hash-chained
 * audit logs, SaaS subscriptions, and usage metering records.
 *
 * Runs cleanly in-process for serverless/dev/test deployments and exposes
 * `withTenantTransaction` to enforce PostgreSQL Row-Level Security
 * (`SET LOCAL app.current_org_id`) when PostgreSQL is configured.
 */

export type PlanTier = "free" | "pro" | "enterprise";
export type SubscriptionStatus =
  | "active"
  | "trialing"
  | "past_due"
  | "canceled"
  | "unpaid"
  | "incomplete"
  | "incomplete_expired"
  | "paused";
export type AssetMigrationStatus = "discovered" | "in_progress" | "hybrid_deployed" | "migrated" | "accepted_risk";

export interface OrganizationRecord {
  id: string;
  name: string;
  slug: string;
  planTier: PlanTier;
  createdAt: string;
}

export interface UserRecord {
  id: string;
  email: string;
  fullName: string;
  passwordHash: string;
  /** CTO-J: false until the emailed verification token is redeemed. */
  emailVerified?: boolean;
  emailVerifiedAt?: string | null;
  createdAt: string;
}

export interface RefreshTokenRecord {
  id: string;
  userId: string;
  orgId: string;
  /** SHA-256 hex of the opaque refresh token; the raw token is never stored. */
  tokenHash: string;
  /** Rotation family: reuse of a rotated token revokes the whole family. */
  familyId: string;
  expiresAt: string;
  revokedAt: string | null;
  replacedBy: string | null;
  createdAt: string;
}

export interface MembershipRecord {
  id: string;
  orgId: string;
  userId: string;
  role: EnterpriseRole;
  createdAt: string;
}

export interface TenantApiKeyRecord {
  id: string;
  orgId: string;
  name: string;
  keyPrefix: string;
  keyHash: string;
  scopes: string[];
  createdBy: string;
  revokedAt: string | null;
  createdAt: string;
}

export interface ProjectRecord {
  id: string;
  orgId: string;
  name: string;
  description: string;
  repositoryRef: string;
  environment: "production" | "staging" | "development";
  crqcHorizonYears: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

export interface CryptoAssetRecord {
  id: string;
  orgId: string;
  projectId: string;
  name: string;
  algorithm: string;
  keySize: number | null;
  criticality: "Critical" | "High" | "Medium" | "Low";
  location: string;
  internetFacing: boolean;
  dataShelfLifeYears: number;
  migrationStatus: AssetMigrationStatus;
  notes: string;
  createdAt: string;
  updatedAt: string;
}

export interface EnterpriseAuditLogRecord {
  id: string;
  orgId: string;
  actorUserId: string | null;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId: string;
  metadata: Record<string, unknown>;
  prevHash: string;
  entryHash: string;
  createdAt: string;
}

export interface SubscriptionRecord {
  id: string;
  orgId: string;
  planTier: PlanTier;
  status: SubscriptionStatus;
  billingCycle: "monthly" | "annual";
  providerCustomerId: string | null;
  providerSubscriptionId: string | null;
  currentPeriodStart: string;
  currentPeriodEnd: string;
  updatedAt: string;
  /** Provider event time used to reject stale out-of-order updates. */
  lastProviderEventAt?: string;
}

export interface BillingCheckoutIntentRecord {
  checkoutSessionId: string;
  orgId: string;
  targetPlan: PlanTier;
  billingCycle: "monthly" | "annual";
  amountUsd: number;
  provider: "stripe" | null;
  providerSessionId: string | null;
  checkoutUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface UsageRecord {
  id: string;
  orgId: string;
  metric: "scans" | "ai_queries" | "reports" | "kms_signs";
  quantity: number;
  periodKey: string; // YYYY-MM
  recordedAt: string;
}

/**
 * Minimal pool/client contract the snapshot persistence code needs. The real
 * `pg.Pool` satisfies it; tests inject an in-memory fake to exercise the
 * optimistic-lock and advisory-lock paths without a live database.
 */
export interface TenantPersistenceResult {
  rows: Array<Record<string, unknown>>;
  rowCount: number | null;
}

export interface TenantPersistenceClient {
  query(text: string, params?: unknown[]): Promise<TenantPersistenceResult>;
  release(): void;
}

export interface TenantPersistencePool {
  query(text: string, params?: unknown[]): Promise<TenantPersistenceResult>;
  connect(): Promise<TenantPersistenceClient>;
}

/**
 * Raised when a flush would overwrite a snapshot written by another process
 * (or another instance of this process). The in-memory state is stale; the
 * writer must rehydrate before retrying instead of clobbering newer state.
 */
export class TenantPersistenceConflictError extends Error {
  readonly code = "TENANT_PERSISTENCE_CONFLICT";
  constructor(
    readonly expectedVersion: number,
    readonly actualVersion: number,
  ) {
    super(
      `Tenant snapshot conflict: expected version ${expectedVersion}, found ${actualVersion}. ` +
        "Another writer persisted newer state; rehydrate before retrying.",
    );
    this.name = "TenantPersistenceConflictError";
  }
}

/**
 * Raised when the authoritative billing checkout-intent store cannot be used
 * (for example migration 005 has not been applied). Callers must fail closed
 * before creating a provider checkout session.
 */
export class BillingCheckoutPersistenceError extends Error {
  readonly code = "BILLING_CHECKOUT_PERSISTENCE_FAILED";

  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "BillingCheckoutPersistenceError";
  }
}

function billingCheckoutIntentFromRow(
  row: Record<string, unknown>,
): BillingCheckoutIntentRecord {
  return {
    checkoutSessionId: String(row.checkout_session_id),
    orgId: String(row.org_id),
    targetPlan: String(row.target_plan) as PlanTier,
    billingCycle: String(row.billing_cycle) as "monthly" | "annual",
    amountUsd: Number(row.amount_usd),
    provider: row.provider === "stripe" ? "stripe" : null,
    providerSessionId: row.provider_session_id ? String(row.provider_session_id) : null,
    checkoutUrl: row.checkout_url ? String(row.checkout_url) : null,
    createdAt: new Date(String(row.created_at)).toISOString(),
    updatedAt: new Date(String(row.updated_at)).toISOString(),
  };
}

/** Fixed bigint key for the snapshot advisory lock ("QTRUSTTS" in ASCII-ish form). */
const TENANT_SNAPSHOT_LOCK_KEY = "72727074737473";

/** Execute a PostgreSQL transaction scoped to a single tenant via RLS. */
export async function withTenantTransaction<T>(
  orgId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T | null> {
  if (!pgPool) return null;
  const client = await pgPool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    client.release();
  }
}

export function currentPeriodKey(date = new Date()): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function slugify(name: string): string {
  let base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  while (base.startsWith("-")) base = base.slice(1);
  while (base.endsWith("-")) base = base.slice(0, -1);
  base = base.slice(0, 40);
  while (base.endsWith("-")) base = base.slice(0, -1);
  return base || "org";
}

/** Server-side pepper for tenant API-key digests (falls back to the JWT secret). */
function tenantKeyPepper(): string {
  const p = process.env.QTRUST_TENANT_KEY_PEPPER?.trim();
  if (p && p.length >= 16) return p;
  const jwt = process.env.QTRUST_JWT_SECRET?.trim();
  if (jwt && jwt.length >= 16) return jwt;
  return "qtrust-tenant-key-pepper-dev-only";
}

function hashAuditEntry(entry: {
  orgId: string;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId: string;
  metadata: Record<string, unknown>;
  prevHash: string;
  createdAt: string;
}): string {
  const canonical = JSON.stringify({
    orgId: entry.orgId,
    actorEmail: entry.actorEmail,
    action: entry.action,
    resourceType: entry.resourceType,
    resourceId: entry.resourceId,
    metadata: entry.metadata,
    prevHash: entry.prevHash,
    createdAt: entry.createdAt,
  });
  // Integrity digest of the audit hash chain over public event fields — not
  // a password hash.
  // codeql[js/insufficient-password-hash]
  return createHash("sha256").update(canonical).digest("hex");
}

export interface TenantStoreSnapshot {
  version: 1;
  orgs: OrganizationRecord[];
  users: UserRecord[];
  memberships: MembershipRecord[];
  apiKeys: TenantApiKeyRecord[];
  projects: ProjectRecord[];
  assets: CryptoAssetRecord[];
  auditLogsByOrg: Record<string, EnterpriseAuditLogRecord[]>;
  subscriptionsByOrg: Record<string, SubscriptionRecord>;
  /** Optional so snapshots written before checkout intents still load. */
  billingCheckoutIntentsByOrg?: Record<string, BillingCheckoutIntentRecord>;
  usageRecords: UsageRecord[];
  /** CTO-J: optional so snapshots written before refresh tokens still load. */
  refreshTokens?: RefreshTokenRecord[];
  securityEvents: Array<{
    id: string;
    orgId: string;
    severity: "info" | "warning" | "critical";
    category: string;
    message: string;
    timestamp: string;
  }>;
}

export class TenantStore {
  private orgs = new Map<string, OrganizationRecord>();
  private users = new Map<string, UserRecord>();
  private usersByEmail = new Map<string, string>();
  private memberships = new Map<string, MembershipRecord>();
  private apiKeys = new Map<string, TenantApiKeyRecord>();
  private projects = new Map<string, ProjectRecord>();
  private assets = new Map<string, CryptoAssetRecord>();
  private auditLogsByOrg = new Map<string, EnterpriseAuditLogRecord[]>();
  private subscriptionsByOrg = new Map<string, SubscriptionRecord>();
  private billingCheckoutIntentsByOrg = new Map<string, BillingCheckoutIntentRecord>();
  private usageRecords: UsageRecord[] = [];
  private refreshTokens = new Map<string, RefreshTokenRecord>();
  private securityEvents: Array<{
    id: string;
    orgId: string;
    severity: "info" | "warning" | "critical";
    category: string;
    message: string;
    timestamp: string;
  }> = [];

  reset(): void {
    this.orgs.clear();
    this.users.clear();
    this.usersByEmail.clear();
    this.memberships.clear();
    this.apiKeys.clear();
    this.projects.clear();
    this.assets.clear();
    this.auditLogsByOrg.clear();
    this.subscriptionsByOrg.clear();
    this.billingCheckoutIntentsByOrg.clear();
    this.usageRecords = [];
    this.refreshTokens.clear();
    this.securityEvents = [];
    this.lastPersistedHash = "";
    this.persistedVersion = 0;
  }

  private lastPersistedHash = "";
  private flushInFlight: Promise<void> | null = null;
  /** Snapshot row version last observed from (or written to) PostgreSQL. */
  private persistedVersion = 0;
  private readonly injectedPool: TenantPersistencePool | null | undefined;

  /**
   * @param options.pool Explicit pool injection for deterministic tests. When
   *   set, the ambient-DB guards are bypassed because the caller supplied the
   *   pool; `undefined` keeps the production/ambient resolution path.
   */
  constructor(options: { pool?: TenantPersistencePool | null } = {}) {
    this.injectedPool = options.pool;
  }

  /** Serialize the full store state (for durable snapshots / round-trip tests). */
  exportState(): TenantStoreSnapshot {
    return {
      version: 1,
      orgs: Array.from(this.orgs.values()),
      users: Array.from(this.users.values()),
      memberships: Array.from(this.memberships.values()),
      apiKeys: Array.from(this.apiKeys.values()),
      projects: Array.from(this.projects.values()),
      assets: Array.from(this.assets.values()),
      auditLogsByOrg: Object.fromEntries(this.auditLogsByOrg),
      subscriptionsByOrg: Object.fromEntries(this.subscriptionsByOrg),
      ...(this.billingCheckoutIntentsByOrg.size > 0
        ? { billingCheckoutIntentsByOrg: Object.fromEntries(this.billingCheckoutIntentsByOrg) }
        : {}),
      usageRecords: [...this.usageRecords],
      refreshTokens: Array.from(this.refreshTokens.values()),
      securityEvents: [...this.securityEvents],
    };
  }

  /** Replace all in-memory state from a snapshot (used on hydrate). */
  importState(state: TenantStoreSnapshot): void {
    this.reset();
    if (!state || state.version !== 1) return;
    for (const o of state.orgs ?? []) this.orgs.set(o.id, o);
    for (const u of state.users ?? []) {
      this.users.set(u.id, u);
      this.usersByEmail.set(u.email.trim().toLowerCase(), u.id);
    }
    for (const m of state.memberships ?? []) this.memberships.set(m.id, m);
    for (const k of state.apiKeys ?? []) this.apiKeys.set(k.id, k);
    for (const p of state.projects ?? []) this.projects.set(p.id, p);
    for (const a of state.assets ?? []) this.assets.set(a.id, a);
    for (const [orgId, logs] of Object.entries(state.auditLogsByOrg ?? {})) {
      this.auditLogsByOrg.set(orgId, logs);
    }
    for (const [orgId, sub] of Object.entries(state.subscriptionsByOrg ?? {})) {
      this.subscriptionsByOrg.set(orgId, sub);
    }
    for (const [orgId, intent] of Object.entries(state.billingCheckoutIntentsByOrg ?? {})) {
      this.billingCheckoutIntentsByOrg.set(orgId, intent);
    }
    this.usageRecords = [...(state.usageRecords ?? [])];
    for (const t of state.refreshTokens ?? []) this.refreshTokens.set(t.id, t);
    this.securityEvents = [...(state.securityEvents ?? [])];
  }

  /**
   * Load the persisted singleton snapshot when PostgreSQL is configured.
   * Returns true when state was hydrated. No-op without a database.
   */
  private persistencePool(): TenantPersistencePool | null {
    // Explicit injection (tests) never touches the ambient Postgres pool.
    if (this.injectedPool !== undefined) return this.injectedPool;
    // D-01: unit tests run with NODE_ENV=test/VITEST and must never hydrate
    // from or flush to an ambient Postgres instance (test fixtures previously
    // leaked into tenant_state_snapshots and made the suite non-deterministic).
    if (process.env.NODE_ENV === "test" || process.env.VITEST) return null;
    if (process.env.QTRUST_TENANT_PERSISTENCE === "0") return null;
    if (!pgPool) return null;
    if (process.env.QTRUST_TENANT_PERSISTENCE === "1") {
      return pgPool as unknown as TenantPersistencePool;
    }
    return process.env.NODE_ENV === "production"
      ? (pgPool as unknown as TenantPersistencePool)
      : null;
  }

  /** Whether durable Postgres snapshot persistence is active (test seam). */
  persistenceEnabled(): boolean {
    return this.persistencePool() !== null;
  }

  async hydrateFromPostgres(): Promise<boolean> {
    const pool = this.persistencePool();
    if (!pool) return false;
    await pool.query(
      "CREATE TABLE IF NOT EXISTS tenant_state_snapshots (scope TEXT PRIMARY KEY, state JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())",
    );
    // D-02: snapshot rows carry a monotonically increasing version so a
    // writer that started from an older snapshot fails loudly instead of
    // overwriting newer state. Existing deployments get the column in place.
    await pool.query(
      "ALTER TABLE tenant_state_snapshots ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 0",
    );
    const res = await pool.query(
      "SELECT state, version FROM tenant_state_snapshots WHERE scope = 'singleton'",
    );
    const snapshotState = res.rowCount
      ? (res.rows[0].state as TenantStoreSnapshot)
      : null;
    const version = res.rowCount ? Number(res.rows[0].version ?? 0) : 0;

    // F-06: prefer the normalized per-table RLS state when it holds data.
    // The snapshot row stays authoritative for legacy/back-compat and extra
    // stores not yet normalized (security events), and holds the row version
    // used for D-02 conflict detection.
    let normalized: TenantStoreSnapshot | null = null;
    try {
      normalized = await hydrateNormalizedState(pool);
    } catch {
      normalized = null;
    }
    if (normalized) {
      if (snapshotState) {
        normalized.securityEvents = [...(snapshotState.securityEvents ?? [])];
        if (!normalized.refreshTokens?.length && snapshotState.refreshTokens?.length) {
          normalized.refreshTokens = [...snapshotState.refreshTokens];
        }
      }
      this.importState(normalized);
      this.persistedVersion = Number.isFinite(version) ? version : 0;
      this.lastPersistedHash = createHash("sha256")
        .update(JSON.stringify(normalized))
        .digest("hex");
      return true;
    }

    if (!snapshotState) {
      this.persistedVersion = 0;
      return false;
    }
    this.importState(snapshotState);
    this.persistedVersion = Number.isFinite(version) ? version : 0;
    this.lastPersistedHash = createHash("sha256")
      .update(JSON.stringify(snapshotState))
      .digest("hex");
    return true;
  }

  /**
   * Persist the current state to PostgreSQL when it changed. No-op without a
   * database. Called from the server's onSend/onClose hooks so a response is
   * only sent after the state change is durable.
   *
   * D-02 concurrency control: each flush runs in one transaction holding a
   * transaction-scoped advisory lock, checks that the row version still
   * matches the version this store last hydrated/wrote, and only then bumps
   * the version. A stale writer gets TenantPersistenceConflictError and the
   * newer snapshot is left untouched.
   */
  async flush(): Promise<void> {
    const pool = this.persistencePool();
    if (!pool) return;
    if (this.flushInFlight) {
      try {
        await this.flushInFlight;
      } catch {
        // fall through and retry with current state
      }
    }
    const json = JSON.stringify(this.exportState());
    // Change-detection digest of the persisted state snapshot — not a password
    // hash (API key digests inside the snapshot are HMAC-SHA256 of 256-bit
    // random secrets).
    // codeql[js/insufficient-password-hash]
    const hash = createHash("sha256").update(json).digest("hex");
    if (hash === this.lastPersistedHash) return;
    this.flushInFlight = (async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
          TENANT_SNAPSHOT_LOCK_KEY,
        ]);
        await client.query(
          "CREATE TABLE IF NOT EXISTS tenant_state_snapshots (scope TEXT PRIMARY KEY, state JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())",
        );
        await client.query(
          "ALTER TABLE tenant_state_snapshots ADD COLUMN IF NOT EXISTS version BIGINT NOT NULL DEFAULT 0",
        );
        const existing = await client.query(
          "SELECT version FROM tenant_state_snapshots WHERE scope = 'singleton' FOR UPDATE",
        );
        const actualVersion = existing.rowCount ? Number(existing.rows[0].version ?? 0) : 0;
        if (actualVersion !== this.persistedVersion) {
          throw new TenantPersistenceConflictError(this.persistedVersion, actualVersion);
        }
        const next = existing.rowCount
          ? await client.query(
              "UPDATE tenant_state_snapshots SET state = $1::jsonb, version = version + 1, updated_at = now() " +
                "WHERE scope = 'singleton' RETURNING version",
              [json],
            )
          : await client.query(
              "INSERT INTO tenant_state_snapshots (scope, state, version, updated_at) " +
                "VALUES ('singleton', $1::jsonb, 1, now()) RETURNING version",
              [json],
            );
        // F-06: keep normalized RLS tables consistent in the same transaction.
        await syncNormalizedState(
          client as unknown as TenantPersistenceClient,
          this.exportState(),
        );
        await client.query("COMMIT");
        this.persistedVersion = Number(next.rows[0]?.version ?? this.persistedVersion + 1);
        this.lastPersistedHash = hash;
      } catch (err) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // connection may already be gone; surface the original error
        }
        throw err;
      } finally {
        client.release();
      }
    })();
    try {
      await this.flushInFlight;
    } finally {
      this.flushInFlight = null;
    }
  }

  // ---- Organizations ----

  createOrganization(name: string, planTier: PlanTier = "free"): OrganizationRecord {
    const id = randomUUID();
    const now = new Date().toISOString();
    let slug = slugify(name);
    const existingSlugs = new Set(Array.from(this.orgs.values()).map((o) => o.slug));
    if (existingSlugs.has(slug)) {
      slug = `${slug}-${id.slice(0, 6)}`;
    }
    const org: OrganizationRecord = { id, name: name.trim(), slug, planTier, createdAt: now };
    this.orgs.set(id, org);

    const periodEnd = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();
    this.subscriptionsByOrg.set(id, {
      id: randomUUID(),
      orgId: id,
      planTier,
      status: planTier === "free" ? "active" : "trialing",
      billingCycle: "monthly",
      providerCustomerId: null,
      providerSubscriptionId: null,
      currentPeriodStart: now,
      currentPeriodEnd: periodEnd,
      updatedAt: now,
    });
    return org;
  }

  getOrganization(orgId: string): OrganizationRecord | null {
    return this.orgs.get(orgId) ?? null;
  }

  updateOrganizationPlan(orgId: string, planTier: PlanTier): OrganizationRecord | null {
    const org = this.orgs.get(orgId);
    if (!org) return null;
    org.planTier = planTier;
    return org;
  }

  // ---- Users & Memberships ----

  createUser(params: { email: string; fullName: string; passwordHash: string }): UserRecord {
    const normalized = params.email.trim().toLowerCase();
    if (this.usersByEmail.has(normalized)) {
      throw new Error("A user with this email already exists");
    }
    const user: UserRecord = {
      id: randomUUID(),
      email: normalized,
      fullName: params.fullName.trim(),
      passwordHash: params.passwordHash,
      createdAt: new Date().toISOString(),
    };
    this.users.set(user.id, user);
    this.usersByEmail.set(normalized, user.id);
    return user;
  }

  getUserByEmail(email: string): UserRecord | null {
    const id = this.usersByEmail.get(email.trim().toLowerCase());
    return id ? this.users.get(id) ?? null : null;
  }

  getUserById(userId: string): UserRecord | null {
    return this.users.get(userId) ?? null;
  }

  addMembership(orgId: string, userId: string, role: EnterpriseRole): MembershipRecord {
    const existing = Array.from(this.memberships.values()).find(
      (m) => m.orgId === orgId && m.userId === userId,
    );
    if (existing) {
      existing.role = role;
      return existing;
    }
    const rec: MembershipRecord = {
      id: randomUUID(),
      orgId,
      userId,
      role,
      createdAt: new Date().toISOString(),
    };
    this.memberships.set(rec.id, rec);
    return rec;
  }

  getMembershipForUser(userId: string, orgId?: string): MembershipRecord | null {
    for (const m of this.memberships.values()) {
      if (m.userId === userId && (!orgId || m.orgId === orgId)) {
        return m;
      }
    }
    return null;
  }

  getMembershipById(orgId: string, membershipId: string): MembershipRecord | null {
    const m = this.memberships.get(membershipId);
    if (!m || m.orgId !== orgId) return null;
    return m;
  }

  countOrgOwners(orgId: string): number {
    let count = 0;
    for (const m of this.memberships.values()) {
      if (m.orgId === orgId && m.role === "owner") count += 1;
    }
    return count;
  }

  updateMembershipRole(
    orgId: string,
    membershipId: string,
    role: EnterpriseRole,
  ): MembershipRecord | null {
    const m = this.memberships.get(membershipId);
    if (!m || m.orgId !== orgId) return null;
    m.role = role;
    return m;
  }

  removeMembership(orgId: string, membershipId: string): MembershipRecord | null {
    const m = this.memberships.get(membershipId);
    if (!m || m.orgId !== orgId) return null;
    this.memberships.delete(membershipId);
    return m;
  }

  listOrgMembers(orgId: string): Array<{
    membershipId: string;
    userId: string;
    email: string;
    fullName: string;
    role: EnterpriseRole;
    joinedAt: string;
  }> {
    const out: Array<{
      membershipId: string;
      userId: string;
      email: string;
      fullName: string;
      role: EnterpriseRole;
      joinedAt: string;
    }> = [];
    for (const m of this.memberships.values()) {
      if (m.orgId !== orgId) continue;
      const u = this.users.get(m.userId);
      if (!u) continue;
      out.push({
        membershipId: m.id,
        userId: u.id,
        email: u.email,
        fullName: u.fullName,
        role: m.role,
        joinedAt: m.createdAt,
      });
    }
    return out;
  }

  // ---- Scoped Tenant API Keys ----

  createTenantApiKey(params: {
    orgId: string;
    name: string;
    scopes: string[];
    createdBy: string;
  }): { record: TenantApiKeyRecord; plaintextKey: string } {
    const rawSecret = randomBytes(24).toString("base64url");
    const plaintextKey = `qt_ent_${rawSecret}`;
    const keyPrefix = plaintextKey.slice(0, 14);
    // API keys are 256-bit random secrets, not user passwords; a keyed
    // HMAC-SHA256 digest is appropriate (a slow password hash would be an
    // unnecessary per-request DoS vector).
    // codeql[js/insufficient-password-hash]
    const keyHash = createHmac("sha256", tenantKeyPepper()).update(plaintextKey).digest("hex");
    const record: TenantApiKeyRecord = {
      id: randomUUID(),
      orgId: params.orgId,
      name: params.name.trim(),
      keyPrefix,
      keyHash,
      scopes: params.scopes.length > 0 ? params.scopes : ["scan:read", "projects:read"],
      createdBy: params.createdBy,
      revokedAt: null,
      createdAt: new Date().toISOString(),
    };
    this.apiKeys.set(record.id, record);
    return { record, plaintextKey };
  }

  /**
   * Find the tenant API-key record whose stored digest matches the presented
   * plaintext key. The lookup hashes with the same server-side pepper used at
   * creation and compares every stored digest in constant time, so a probe
   * cannot learn a matching prefix/index from timing. Returns revoked records
   * too; callers decide how to refuse them (and must refuse them).
   */
  lookupTenantApiKey(plaintextKey: string): TenantApiKeyRecord | null {
    if (!plaintextKey) return null;
    // API keys are 256-bit random secrets, not user passwords; the keyed
    // digest here is the same lookup digest created in createTenantApiKey.
    // codeql[js/insufficient-password-hash]
    const presented = createHmac("sha256", tenantKeyPepper()).update(plaintextKey).digest();
    let found: TenantApiKeyRecord | null = null;
    for (const record of this.apiKeys.values()) {
      const stored = Buffer.from(record.keyHash, "hex");
      if (stored.length === presented.length && timingSafeEqual(stored, presented)) {
        found = record;
      }
    }
    return found;
  }

  listTenantApiKeys(orgId: string): TenantApiKeyRecord[] {
    return Array.from(this.apiKeys.values()).filter((k) => k.orgId === orgId);
  }

  revokeTenantApiKey(orgId: string, keyId: string): boolean {
    const key = this.apiKeys.get(keyId);
    if (!key || key.orgId !== orgId) return false;
    key.revokedAt = new Date().toISOString();
    return true;
  }

  // ---- Projects ----

  createProject(params: {
    orgId: string;
    name: string;
    description?: string;
    repositoryRef?: string;
    environment?: "production" | "staging" | "development";
    crqcHorizonYears?: number;
    createdBy: string;
  }): ProjectRecord {
    const now = new Date().toISOString();
    const project: ProjectRecord = {
      id: randomUUID(),
      orgId: params.orgId,
      name: params.name.trim(),
      description: (params.description ?? "").trim(),
      repositoryRef: (params.repositoryRef ?? "").trim(),
      environment: params.environment ?? "production",
      crqcHorizonYears: Math.max(1, Math.min(30, params.crqcHorizonYears ?? 8)),
      createdBy: params.createdBy,
      createdAt: now,
      updatedAt: now,
    };
    this.projects.set(project.id, project);
    return project;
  }

  listProjects(orgId: string): ProjectRecord[] {
    return Array.from(this.projects.values())
      .filter((p) => p.orgId === orgId)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  getProject(orgId: string, projectId: string): ProjectRecord | null {
    const p = this.projects.get(projectId);
    if (!p || p.orgId !== orgId) return null;
    return p;
  }

  updateProject(
    orgId: string,
    projectId: string,
    patch: Partial<Pick<ProjectRecord, "name" | "description" | "repositoryRef" | "environment" | "crqcHorizonYears">>,
  ): ProjectRecord | null {
    const p = this.getProject(orgId, projectId);
    if (!p) return null;
    if (patch.name !== undefined) p.name = patch.name.trim();
    if (patch.description !== undefined) p.description = patch.description.trim();
    if (patch.repositoryRef !== undefined) p.repositoryRef = patch.repositoryRef.trim();
    if (patch.environment !== undefined) p.environment = patch.environment;
    if (patch.crqcHorizonYears !== undefined) {
      p.crqcHorizonYears = Math.max(1, Math.min(30, patch.crqcHorizonYears));
    }
    p.updatedAt = new Date().toISOString();
    return p;
  }

  deleteProject(orgId: string, projectId: string): boolean {
    const p = this.getProject(orgId, projectId);
    if (!p) return false;
    this.projects.delete(projectId);
    for (const [id, asset] of this.assets.entries()) {
      if (asset.orgId === orgId && asset.projectId === projectId) {
        this.assets.delete(id);
      }
    }
    return true;
  }

  // ---- Cryptographic Asset Inventory ----

  createAsset(params: {
    orgId: string;
    projectId: string;
    name: string;
    algorithm: string;
    keySize?: number | null;
    criticality?: "Critical" | "High" | "Medium" | "Low";
    location?: string;
    internetFacing?: boolean;
    dataShelfLifeYears?: number;
    migrationStatus?: AssetMigrationStatus;
    notes?: string;
  }): CryptoAssetRecord {
    const project = this.getProject(params.orgId, params.projectId);
    if (!project) {
      throw new Error("Project not found in organization");
    }
    const now = new Date().toISOString();
    const asset: CryptoAssetRecord = {
      id: randomUUID(),
      orgId: params.orgId,
      projectId: params.projectId,
      name: params.name.trim(),
      algorithm: params.algorithm.trim(),
      keySize: params.keySize ?? null,
      criticality: params.criticality ?? "Medium",
      location: (params.location ?? "unspecified").trim(),
      internetFacing: Boolean(params.internetFacing),
      dataShelfLifeYears: Math.max(0, Math.min(50, params.dataShelfLifeYears ?? 7)),
      migrationStatus: params.migrationStatus ?? "discovered",
      notes: (params.notes ?? "").trim(),
      createdAt: now,
      updatedAt: now,
    };
    this.assets.set(asset.id, asset);
    return asset;
  }

  listAssets(orgId: string, projectId?: string): CryptoAssetRecord[] {
    return Array.from(this.assets.values()).filter(
      (a) => a.orgId === orgId && (!projectId || a.projectId === projectId),
    );
  }

  updateAsset(
    orgId: string,
    projectId: string,
    assetId: string,
    patch: Partial<
      Pick<
        CryptoAssetRecord,
        | "name"
        | "algorithm"
        | "keySize"
        | "criticality"
        | "location"
        | "internetFacing"
        | "dataShelfLifeYears"
        | "migrationStatus"
        | "notes"
      >
    >,
  ): CryptoAssetRecord | null {
    const asset = this.assets.get(assetId);
    if (!asset || asset.orgId !== orgId || asset.projectId !== projectId) return null;
    if (patch.name !== undefined) asset.name = patch.name.trim();
    if (patch.algorithm !== undefined) asset.algorithm = patch.algorithm.trim();
    if (patch.keySize !== undefined) asset.keySize = patch.keySize;
    if (patch.criticality !== undefined) asset.criticality = patch.criticality;
    if (patch.location !== undefined) asset.location = patch.location.trim();
    if (patch.internetFacing !== undefined) asset.internetFacing = patch.internetFacing;
    if (patch.dataShelfLifeYears !== undefined) {
      // QT-88: mirror createAsset's clamp so scoring inputs stay in range even
      // when a caller (or a future route) bypasses the request schema.
      asset.dataShelfLifeYears = Math.max(0, Math.min(50, patch.dataShelfLifeYears));
    }
    if (patch.migrationStatus !== undefined) asset.migrationStatus = patch.migrationStatus;
    if (patch.notes !== undefined) asset.notes = patch.notes.trim();
    asset.updatedAt = new Date().toISOString();
    return asset;
  }

  deleteAsset(orgId: string, projectId: string, assetId: string): boolean {
    const asset = this.assets.get(assetId);
    if (!asset || asset.orgId !== orgId || asset.projectId !== projectId) return false;
    this.assets.delete(assetId);
    return true;
  }

  // ---- Tamper-Evident Hash-Chained Audit Logs ----

  appendAuditLog(params: {
    orgId: string;
    actorUserId: string | null;
    actorEmail: string;
    action: string;
    resourceType: string;
    resourceId: string;
    metadata?: Record<string, unknown>;
  }): EnterpriseAuditLogRecord {
    const chain = this.auditLogsByOrg.get(params.orgId) ?? [];
    const prevHash = chain.length > 0 ? chain[chain.length - 1].entryHash : "GENESIS";
    const createdAt = new Date().toISOString();
    const metadata = params.metadata ?? {};
    const entryHash = hashAuditEntry({
      orgId: params.orgId,
      actorEmail: params.actorEmail,
      action: params.action,
      resourceType: params.resourceType,
      resourceId: params.resourceId,
      metadata,
      prevHash,
      createdAt,
    });
    const record: EnterpriseAuditLogRecord = {
      id: randomUUID(),
      orgId: params.orgId,
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      action: params.action,
      resourceType: params.resourceType,
      resourceId: params.resourceId,
      metadata,
      prevHash,
      entryHash,
      createdAt,
    };
    chain.push(record);
    this.auditLogsByOrg.set(params.orgId, chain);
    return record;
  }

  getAuditLogs(orgId: string, limit = 100): {
    entries: EnterpriseAuditLogRecord[];
    chainVerified: boolean;
    totalEntries: number;
  } {
    const chain = this.auditLogsByOrg.get(orgId) ?? [];
    let chainVerified = true;
    for (let i = 0; i < chain.length; i++) {
      const e = chain[i];
      const expectedPrev = i === 0 ? "GENESIS" : chain[i - 1].entryHash;
      if (e.prevHash !== expectedPrev) {
        chainVerified = false;
        break;
      }
      const recomputed = hashAuditEntry({
        orgId: e.orgId,
        actorEmail: e.actorEmail,
        action: e.action,
        resourceType: e.resourceType,
        resourceId: e.resourceId,
        metadata: e.metadata,
        prevHash: e.prevHash,
        createdAt: e.createdAt,
      });
      if (recomputed !== e.entryHash) {
        chainVerified = false;
        break;
      }
    }
    const capped = Math.max(1, Math.min(500, limit));
    return {
      entries: chain.slice(-capped).reverse(),
      chainVerified,
      totalEntries: chain.length,
    };
  }

  // ---- Subscriptions & Usage Metering ----

  getSubscription(orgId: string): SubscriptionRecord | null {
    return this.subscriptionsByOrg.get(orgId) ?? null;
  }

  /** F-12: map a payment-provider customer id back to its organisation. */
  getOrgIdByProviderCustomerId(providerCustomerId: string): string | null {
    if (!providerCustomerId) return null;
    for (const sub of this.subscriptionsByOrg.values()) {
      if (sub.providerCustomerId === providerCustomerId) return sub.orgId;
    }
    return null;
  }

  /** Reconcile provider subscription events even when customer metadata is absent. */
  getOrgIdByProviderSubscriptionId(providerSubscriptionId: string): string | null {
    if (!providerSubscriptionId) return null;
    for (const sub of this.subscriptionsByOrg.values()) {
      if (sub.providerSubscriptionId === providerSubscriptionId) return sub.orgId;
    }
    return null;
  }

  getBillingCheckoutIntent(orgId: string): BillingCheckoutIntentRecord | null {
    return this.billingCheckoutIntentsByOrg.get(orgId) ?? null;
  }

  saveBillingCheckoutIntent(intent: BillingCheckoutIntentRecord): BillingCheckoutIntentRecord {
    this.billingCheckoutIntentsByOrg.set(intent.orgId, intent);
    return intent;
  }

  async recordBillingCheckoutProviderSession(
    orgId: string,
    checkoutSessionId: string,
    session: Pick<BillingCheckoutIntentRecord, "provider" | "providerSessionId" | "checkoutUrl">,
  ): Promise<BillingCheckoutIntentRecord | null> {
    const intent = this.billingCheckoutIntentsByOrg.get(orgId);
    if (!intent || intent.checkoutSessionId !== checkoutSessionId) return null;
    const updatedAt = new Date().toISOString();
    let updated: BillingCheckoutIntentRecord = {
      ...intent,
      provider: session.provider,
      providerSessionId: session.providerSessionId,
      checkoutUrl: session.checkoutUrl,
      updatedAt,
    };
    const pool = this.persistencePool();
    if (pool) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
        const res = await client.query(
          "UPDATE billing_checkout_intents SET provider = $3, provider_session_id = $4, " +
            "checkout_url = $5, updated_at = $6 " +
            "WHERE org_id = $1 AND checkout_session_id = $2 " +
            "RETURNING org_id, checkout_session_id, target_plan, billing_cycle, amount_usd, " +
            "provider, provider_session_id, checkout_url, created_at, updated_at",
          [
            orgId,
            checkoutSessionId,
            session.provider,
            session.providerSessionId,
            session.checkoutUrl,
            updatedAt,
          ],
        );
        if (res.rows.length === 0) {
          await client.query("COMMIT");
          return null;
        }
        updated = billingCheckoutIntentFromRow(res.rows[0]);
        await client.query("COMMIT");
      } catch (err) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // preserve the original persistence error
        }
        if (err instanceof BillingCheckoutPersistenceError) throw err;
        throw new BillingCheckoutPersistenceError(
          "Billing checkout provider session could not be persisted",
          { cause: err },
        );
      } finally {
        client.release();
      }
    }
    this.billingCheckoutIntentsByOrg.set(orgId, updated);
    return updated;
  }

  /**
   * Clear a pending checkout once its paid subscription is confirmed. With
   * persistence enabled the delete is fenced by the claimed checkout session
   * or event timestamp so a stale replica cannot remove a newer intent.
   */
  async completeBillingCheckoutIntent(
    orgId: string,
    options: { expectedCheckoutSessionId?: string; notAfter?: string } = {},
  ): Promise<boolean> {
    const local = this.billingCheckoutIntentsByOrg.get(orgId);
    const expected = options.expectedCheckoutSessionId;
    const notAfterMs = options.notAfter ? Date.parse(options.notAfter) : Number.NaN;
    const localMatches =
      local !== undefined &&
      (expected
        ? local.checkoutSessionId === expected || local.providerSessionId === expected
        : Number.isFinite(notAfterMs)
          ? Date.parse(local.updatedAt) <= notAfterMs
          : true);
    const pool = this.persistencePool();
    let deleted = false;
    if (pool) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1), 0)", [
          `billing_checkout:${orgId}`,
        ]);
        await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
        let res: TenantPersistenceResult;
        if (expected) {
          res = await client.query(
            "DELETE FROM billing_checkout_intents WHERE org_id = $1 " +
              "AND (checkout_session_id = $2 OR provider_session_id = $2)",
            [orgId, expected],
          );
        } else if (Number.isFinite(notAfterMs)) {
          res = await client.query(
            "DELETE FROM billing_checkout_intents WHERE org_id = $1 AND updated_at <= $2::timestamptz",
            [orgId, options.notAfter],
          );
        } else {
          res = await client.query(
            "DELETE FROM billing_checkout_intents WHERE org_id = $1",
            [orgId],
          );
        }
        deleted = (res.rowCount ?? 0) > 0;
        await client.query("COMMIT");
      } catch (err) {
        try {
          await client.query("ROLLBACK");
        } catch {
          // preserve the original persistence error
        }
        if (err instanceof BillingCheckoutPersistenceError) throw err;
        throw new BillingCheckoutPersistenceError(
          "Billing checkout intent could not be completed",
          { cause: err },
        );
      } finally {
        client.release();
      }
    } else {
      if (!local || !localMatches) return false;
      deleted = true;
    }
    if (local && localMatches) {
      this.billingCheckoutIntentsByOrg.delete(orgId);
    }
    return deleted;
  }

  /**
   * Atomically claim the one durable checkout intent for an organisation.
   * The normalized table has org_id as its primary key; the per-org advisory
   * lock serializes readers/replacements across replicas. A fresh intent for
   * the same plan/cycle wins and is returned to every replica.
   */
  async claimBillingCheckoutIntent(
    intent: BillingCheckoutIntentRecord,
    reuseAfter: string,
  ): Promise<BillingCheckoutIntentRecord> {
    const reuseAfterMs = Date.parse(reuseAfter);
    const reusable = (candidate: BillingCheckoutIntentRecord): boolean => {
      if (
        candidate.targetPlan !== intent.targetPlan ||
        candidate.billingCycle !== intent.billingCycle
      ) {
        return false;
      }
      const candidateMs = Date.parse(candidate.updatedAt);
      return (
        Number.isFinite(candidateMs) &&
        Number.isFinite(reuseAfterMs) &&
        candidateMs >= reuseAfterMs
      );
    };

    const pool = this.persistencePool();
    if (!pool) {
      const existingLocal = this.billingCheckoutIntentsByOrg.get(intent.orgId);
      if (existingLocal && reusable(existingLocal)) return existingLocal;
      return this.saveBillingCheckoutIntent(intent);
    }

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const table = await client.query("SELECT to_regclass($1) AS reg", [
        "public.billing_checkout_intents",
      ]);
      if (!table.rows[0]?.reg) {
        throw new BillingCheckoutPersistenceError(
          "Billing checkout intent table is unavailable; apply migration 005 before creating checkout",
        );
      }
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1), 0)", [
        `billing_checkout:${intent.orgId}`,
      ]);
      await client.query("SELECT set_config('app.current_org_id', $1, true)", [
        intent.orgId,
      ]);
      const existing = await client.query(
        "SELECT org_id, checkout_session_id, target_plan, billing_cycle, amount_usd, provider, " +
          "provider_session_id, checkout_url, created_at, updated_at " +
          "FROM billing_checkout_intents WHERE org_id = $1 FOR UPDATE",
        [intent.orgId],
      );

      let canonical = intent;
      if (existing.rows.length > 0) {
        const persisted = billingCheckoutIntentFromRow(existing.rows[0]);
        if (reusable(persisted)) canonical = persisted;
      }

      if (canonical === intent) {
        await client.query(
          "INSERT INTO billing_checkout_intents (org_id, checkout_session_id, target_plan, billing_cycle, " +
            "amount_usd, provider, provider_session_id, checkout_url, created_at, updated_at) " +
            "VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (org_id) DO UPDATE SET " +
            "checkout_session_id = EXCLUDED.checkout_session_id, target_plan = EXCLUDED.target_plan, " +
            "billing_cycle = EXCLUDED.billing_cycle, amount_usd = EXCLUDED.amount_usd, " +
            "provider = EXCLUDED.provider, provider_session_id = EXCLUDED.provider_session_id, " +
            "checkout_url = EXCLUDED.checkout_url, created_at = EXCLUDED.created_at, " +
            "updated_at = EXCLUDED.updated_at",
          [
            intent.orgId,
            intent.checkoutSessionId,
            intent.targetPlan,
            intent.billingCycle,
            intent.amountUsd,
            intent.provider,
            intent.providerSessionId,
            intent.checkoutUrl,
            intent.createdAt,
            intent.updatedAt,
          ],
        );
      }
      await client.query("COMMIT");
      return this.saveBillingCheckoutIntent(canonical);
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // preserve the original persistence error
      }
      if (err instanceof BillingCheckoutPersistenceError) throw err;
      throw new BillingCheckoutPersistenceError(
        "Billing checkout intent could not be claimed",
        { cause: err },
      );
    } finally {
      client.release();
    }
  }

  upsertSubscription(
    orgId: string,
    patch: Partial<
      Pick<
        SubscriptionRecord,
        | "planTier"
        | "status"
        | "billingCycle"
        | "providerCustomerId"
        | "providerSubscriptionId"
        | "currentPeriodStart"
        | "currentPeriodEnd"
        | "lastProviderEventAt"
      >
    >,
  ): SubscriptionRecord | null {
    const sub = this.subscriptionsByOrg.get(orgId);
    if (!sub) return null;
    if (patch.planTier !== undefined) {
      sub.planTier = patch.planTier;
      this.updateOrganizationPlan(orgId, patch.planTier);
    }
    if (patch.status !== undefined) sub.status = patch.status;
    if (patch.billingCycle !== undefined) sub.billingCycle = patch.billingCycle;
    if (patch.providerCustomerId !== undefined) sub.providerCustomerId = patch.providerCustomerId;
    if (patch.providerSubscriptionId !== undefined) {
      sub.providerSubscriptionId = patch.providerSubscriptionId;
    }
    if (patch.currentPeriodStart !== undefined) sub.currentPeriodStart = patch.currentPeriodStart;
    if (patch.currentPeriodEnd !== undefined) sub.currentPeriodEnd = patch.currentPeriodEnd;
    if (patch.lastProviderEventAt !== undefined) {
      sub.lastProviderEventAt = patch.lastProviderEventAt;
    }
    sub.updatedAt = new Date().toISOString();
    return sub;
  }

  recordUsage(
    orgId: string,
    metric: UsageRecord["metric"],
    quantity = 1,
    periodKey = currentPeriodKey(),
  ): UsageRecord {
    const rec: UsageRecord = {
      id: randomUUID(),
      orgId,
      metric,
      quantity: Math.max(1, Math.round(quantity)),
      periodKey,
      recordedAt: new Date().toISOString(),
    };
    this.usageRecords.push(rec);
    return rec;
  }

  getMonthlyUsage(orgId: string, periodKey = currentPeriodKey()): Record<UsageRecord["metric"], number> {
    const totals: Record<UsageRecord["metric"], number> = {
      scans: 0,
      ai_queries: 0,
      reports: 0,
      kms_signs: 0,
    };
    for (const r of this.usageRecords) {
      if (r.orgId === orgId && r.periodKey === periodKey) {
        totals[r.metric] += r.quantity;
      }
    }
    return totals;
  }

  // ---- CTO-J: Refresh tokens & email verification ----

  createRefreshToken(params: {
    userId: string;
    orgId: string;
    tokenHash: string;
    familyId?: string;
    expiresAt: string;
  }): RefreshTokenRecord {
    const rec: RefreshTokenRecord = {
      id: randomUUID(),
      userId: params.userId,
      orgId: params.orgId,
      tokenHash: params.tokenHash,
      familyId: params.familyId ?? randomUUID(),
      expiresAt: params.expiresAt,
      revokedAt: null,
      replacedBy: null,
      createdAt: new Date().toISOString(),
    };
    this.refreshTokens.set(rec.id, rec);
    return rec;
  }

  getRefreshTokenByHash(tokenHash: string): RefreshTokenRecord | null {
    for (const rec of this.refreshTokens.values()) {
      if (rec.tokenHash === tokenHash) return rec;
    }
    return null;
  }

  getRefreshTokenById(id: string): RefreshTokenRecord | null {
    return this.refreshTokens.get(id) ?? null;
  }

  /** Mark a rotated token as consumed; retains replacedBy for reuse detection. */
  markRefreshTokenRotated(id: string, replacedById: string): void {
    const rec = this.refreshTokens.get(id);
    if (!rec) return;
    rec.replacedBy = replacedById;
    rec.revokedAt = new Date().toISOString();
  }

  revokeRefreshToken(id: string): boolean {
    const rec = this.refreshTokens.get(id);
    if (!rec) return false;
    rec.revokedAt = rec.revokedAt ?? new Date().toISOString();
    return true;
  }

  /** Revoke every token in a rotation family (reuse detection / logout). */
  revokeRefreshTokenFamily(familyId: string): number {
    const now = new Date().toISOString();
    let count = 0;
    for (const rec of this.refreshTokens.values()) {
      if (rec.familyId === familyId && !rec.revokedAt) {
        rec.revokedAt = now;
        count += 1;
      }
    }
    return count;
  }

  revokeAllRefreshTokensForUser(userId: string): number {
    const now = new Date().toISOString();
    let count = 0;
    for (const rec of this.refreshTokens.values()) {
      if (rec.userId === userId && !rec.revokedAt) {
        rec.revokedAt = now;
        count += 1;
      }
    }
    return count;
  }

  markUserEmailVerified(userId: string): boolean {
    const user = this.users.get(userId);
    if (!user) return false;
    if (user.emailVerified) return true;
    user.emailVerified = true;
    user.emailVerifiedAt = new Date().toISOString();
    return true;
  }

  // ---- Security Monitoring Events ----

  recordSecurityEvent(params: {
    orgId: string;
    severity: "info" | "warning" | "critical";
    category: string;
    message: string;
  }): void {
    this.securityEvents.push({
      id: randomUUID(),
      ...params,
      timestamp: new Date().toISOString(),
    });
    if (this.securityEvents.length > 2_000) {
      this.securityEvents.splice(0, this.securityEvents.length - 2_000);
    }
  }

  listSecurityEvents(orgId: string, limit = 50) {
    return this.securityEvents
      .filter((e) => e.orgId === orgId)
      .slice(-limit)
      .reverse();
  }
}

export const tenantStore = new TenantStore();
