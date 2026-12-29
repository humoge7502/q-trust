import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { PoolClient } from "pg";
import { pool as pgPool } from "./indexer.js";
import {
  credentialVersionForPasswordHash,
  type EnterpriseRole,
} from "./enterprise-auth.js";
import {
  hydrateNormalizedState,
  readNormalizedAuthUser,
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
  /** QT-86: random credential version rotated on password reset. */
  credentialVersion?: string;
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
 * Raised when an auth/lifecycle mutation cannot prove it is acting on the
 * durable tenant state (missing snapshot row/schema or an ambiguous read).
 * Callers must fail closed rather than authorize from a stale process copy.
 */
export class TenantAuthorityUnavailableError extends Error {
  readonly code = "TENANT_AUTHORITY_UNAVAILABLE";
  constructor(message = "Durable enterprise account state is unavailable") {
    super(message);
    this.name = "TenantAuthorityUnavailableError";
  }
}

type AuthoritativeDecision<T> =
  | { changed: false; result: T }
  | { changed: true; state: TenantStoreSnapshot; result: T };

export type PasswordResetAuthorityResult =
  | {
      ok: true;
      user: UserRecord;
      membership: MembershipRecord | null;
      refreshTokensRevoked: number;
    }
  | { ok: false; code: "invalid_token" };

export type InvitationAcceptanceAuthorityResult =
  | {
      status: "accepted";
      user: UserRecord;
      membership: MembershipRecord;
      organization: OrganizationRecord;
    }
  | { status: "membership_exists"; membershipId: string }
  | { status: "invitation_already_used" }
  | { status: "invitation_invalid" }
  | { status: "password_required" };

export type RefreshRotationAuthorityResult =
  | { ok: true; record: RefreshTokenRecord }
  | {
      ok: false;
      reason: "invalid" | "expired" | "revoked" | "reuse_detected";
      familyId?: string;
    };

function withDerivedCredentialVersions(state: TenantStoreSnapshot): TenantStoreSnapshot {
  return {
    ...state,
    users: (state.users ?? []).map((user) => ({
      ...user,
      credentialVersion: credentialVersionForPasswordHash(user.passwordHash),
    })),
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
  usageRecords: UsageRecord[];
  /** CTO-J: optional so snapshots written before refresh tokens still load. */
  refreshTokens?: RefreshTokenRecord[];
  /** QT-86: accepted invitation ids (single-use tokens). */
  consumedInvitationIds?: string[];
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
  private usageRecords: UsageRecord[] = [];
  private refreshTokens = new Map<string, RefreshTokenRecord>();
  private consumedInvitationIds = new Set<string>();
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
    this.usageRecords = [];
    this.refreshTokens.clear();
    this.consumedInvitationIds.clear();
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
      usageRecords: [...this.usageRecords],
      refreshTokens: Array.from(this.refreshTokens.values()),
      ...(this.consumedInvitationIds.size > 0
        ? { consumedInvitationIds: Array.from(this.consumedInvitationIds) }
        : {}),
      securityEvents: [...this.securityEvents],
    };
  }

  /** Replace all in-memory state from a snapshot (used on hydrate). */
  importState(state: TenantStoreSnapshot): void {
    this.reset();
    if (!state || state.version !== 1) return;
    for (const o of state.orgs ?? []) this.orgs.set(o.id, o);
    for (const rawUser of state.users ?? []) {
      // QT-86: the canonical password hash owns the credential version. Never
      // trust a credential version copied from an older snapshot/process.
      const u: UserRecord = {
        ...rawUser,
        credentialVersion: credentialVersionForPasswordHash(rawUser.passwordHash),
      };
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
    this.usageRecords = [...(state.usageRecords ?? [])];
    for (const t of state.refreshTokens ?? []) this.refreshTokens.set(t.id, t);
    for (const id of state.consumedInvitationIds ?? []) {
      if (typeof id === "string" && id.length > 0 && id.length <= 128) {
        this.consumeInvitation(id);
      }
    }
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
        // QT-86: normalized users are authoritative for credential versions;
        // they are derived from password_hash during import. Only fields not
        // yet normalized (security events, and single-use invitation ids) are
        // read from the durable snapshot row.
        normalized.securityEvents = [...(snapshotState.securityEvents ?? [])];
        if (!normalized.refreshTokens?.length && snapshotState.refreshTokens?.length) {
          normalized.refreshTokens = [...snapshotState.refreshTokens];
        }
        if (snapshotState.consumedInvitationIds?.length) {
          normalized.consumedInvitationIds = Array.from(
            new Set([
              ...(normalized.consumedInvitationIds ?? []),
              ...snapshotState.consumedInvitationIds,
            ]),
          );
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
      credentialVersion: credentialVersionForPasswordHash(params.passwordHash),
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

  listMembershipsForUser(userId: string): MembershipRecord[] {
    return Array.from(this.memberships.values()).filter((m) => m.userId === userId);
  }

  isInvitationConsumed(invitationId: string): boolean {
    return this.consumedInvitationIds.has(invitationId);
  }

  consumeInvitation(invitationId: string): void {
    if (this.consumedInvitationIds.has(invitationId)) return;
    if (this.consumedInvitationIds.size >= 10_000) {
      const oldest = this.consumedInvitationIds.values().next().value;
      if (oldest !== undefined) this.consumedInvitationIds.delete(oldest);
    }
    this.consumedInvitationIds.add(invitationId);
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

  updateUserPassword(userId: string, passwordHash: string): boolean {
    const user = this.users.get(userId);
    if (!user) return false;
    user.passwordHash = passwordHash;
    user.credentialVersion = credentialVersionForPasswordHash(passwordHash);
    return true;
  }

  // ---- QT-86: authoritative lifecycle mutations across replicas ----

  /**
   * Serialize an auth mutation against the durable singleton snapshot row.
   * The row lock/advisory lock matches flush(), so a concurrent replica cannot
   * interleave its own snapshot write. Both the snapshot and normalized tables
   * commit together, and only then is the local replica cache replaced.
   */
  private async withAuthoritativeStateTx<T>(
    decide: (state: TenantStoreSnapshot, now: string) => AuthoritativeDecision<T>,
  ): Promise<T> {
    if (this.flushInFlight) {
      try {
        await this.flushInFlight;
      } catch {
        // Re-read the durable authority below; a conflicting local flush is
        // discarded rather than overwriting newer cross-replica state.
      }
    }
    const pool = this.persistencePool();
    if (!pool) {
      throw new TenantAuthorityUnavailableError("Tenant persistence is not configured");
    }
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
        TENANT_SNAPSHOT_LOCK_KEY,
      ]);
      const existing = await client.query(
        "SELECT state, version FROM tenant_state_snapshots WHERE scope = 'singleton' FOR UPDATE",
      );
      if (!existing.rowCount) {
        throw new TenantAuthorityUnavailableError("Tenant snapshot row is missing");
      }
      const rawState = existing.rows[0].state as TenantStoreSnapshot;
      if (!rawState || rawState.version !== 1) {
        throw new TenantAuthorityUnavailableError("Tenant snapshot state is ambiguous");
      }
      const version = Number(existing.rows[0].version ?? 0);
      if (!Number.isFinite(version)) {
        throw new TenantAuthorityUnavailableError("Tenant snapshot version is invalid");
      }
      const current = withDerivedCredentialVersions(rawState);
      const outcome = decide(current, new Date().toISOString());
      if (!outcome.changed) {
        await client.query("COMMIT");
        return outcome.result;
      }
      const next = withDerivedCredentialVersions(outcome.state);
      const json = JSON.stringify(next);
      const updated = await client.query(
        "UPDATE tenant_state_snapshots SET state = $1::jsonb, version = version + 1, updated_at = now() " +
          "WHERE scope = 'singleton' RETURNING version",
        [json],
      );
      await syncNormalizedState(
        client as unknown as TenantPersistenceClient,
        next,
      );
      await client.query("COMMIT");
      this.importState(next);
      this.persistedVersion = Number(updated.rows[0]?.version ?? version + 1);
      // codeql[js/insufficient-password-hash]
      this.lastPersistedHash = createHash("sha256").update(json).digest("hex");
      return outcome.result;
    } catch (err) {
      try {
        await client.query("ROLLBACK");
      } catch {
        // surface the original failure
      }
      throw err;
    } finally {
      client.release();
    }
  }

  private async readAuthoritativeSnapshotState(
    pool: TenantPersistencePool,
  ): Promise<TenantStoreSnapshot | null> {
    const res = await pool.query(
      "SELECT state FROM tenant_state_snapshots WHERE scope = 'singleton'",
    );
    if (!res.rowCount) return null;
    const rawState = res.rows[0].state as TenantStoreSnapshot;
    if (!rawState || rawState.version !== 1) {
      throw new TenantAuthorityUnavailableError("Tenant snapshot state is ambiguous");
    }
    return withDerivedCredentialVersions(rawState);
  }

  /**
   * Read the durable user/membership authority used by JWT gates and login.
   * Normalized tables win whenever they exist; the durable snapshot row is used
   * only for legacy deployments without normalized tables. Without persistence
   * (local dev/tests) the in-process store remains the authority.
   */
  async getAuthoritativeAuthUserById(
    userId: string,
    orgId?: string,
  ): Promise<{ user: UserRecord; membership: MembershipRecord | null } | null> {
    const pool = this.persistencePool();
    if (!pool) {
      const user = this.getUserById(userId);
      if (!user) return null;
      const membership = orgId ? this.getMembershipForUser(userId, orgId) : null;
      return {
        user: { ...user, credentialVersion: credentialVersionForPasswordHash(user.passwordHash) },
        membership,
      };
    }
    const normalized = await readNormalizedAuthUser(pool, { userId, orgId });
    if (normalized !== null) {
      if (!normalized.user) return null;
      const membership = orgId
        ? normalized.memberships.find((m) => m.orgId === orgId) ?? null
        : normalized.memberships[0] ?? null;
      return { user: normalized.user, membership };
    }
    const state = await this.readAuthoritativeSnapshotState(pool);
    if (!state) return null;
    const user = state.users.find((u) => u.id === userId);
    if (!user) return null;
    const membership = orgId
      ? state.memberships.find((m) => m.userId === userId && m.orgId === orgId) ?? null
      : state.memberships.find((m) => m.userId === userId) ?? null;
    return { user, membership };
  }

  async getAuthoritativeAuthUserByEmail(
    email: string,
  ): Promise<{ user: UserRecord; memberships: MembershipRecord[] } | null> {
    const normalizedEmail = email.trim().toLowerCase();
    const pool = this.persistencePool();
    if (!pool) {
      const user = this.getUserByEmail(normalizedEmail);
      if (!user) return null;
      return {
        user: { ...user, credentialVersion: credentialVersionForPasswordHash(user.passwordHash) },
        memberships: this.listMembershipsForUser(user.id),
      };
    }
    const normalized = await readNormalizedAuthUser(pool, { email: normalizedEmail });
    if (normalized !== null) {
      if (!normalized.user) return null;
      return { user: normalized.user, memberships: normalized.memberships };
    }
    const state = await this.readAuthoritativeSnapshotState(pool);
    if (!state) return null;
    const user = state.users.find((u) => u.email.toLowerCase() === normalizedEmail);
    if (!user) return null;
    return {
      user,
      memberships: state.memberships.filter((m) => m.userId === user.id),
    };
  }

  /**
   * Atomically validate a recovery token's credential version and replace the
   * password, rotating the version and revoking all refresh tokens in the same
   * transaction. Two replicas replaying the same reset token therefore produce
   * exactly one success.
   */
  async resetPasswordAuthoritatively(params: {
    userId: string;
    email: string;
    credentialVersion: string;
    passwordHash: string;
  }): Promise<PasswordResetAuthorityResult> {
    const normalizedEmail = params.email.trim().toLowerCase();
    if (!this.persistenceEnabled()) {
      const user = this.users.get(params.userId);
      if (
        !user ||
        user.email.toLowerCase() !== normalizedEmail ||
        credentialVersionForPasswordHash(user.passwordHash) !== params.credentialVersion
      ) {
        return { ok: false, code: "invalid_token" };
      }
      user.passwordHash = params.passwordHash;
      user.credentialVersion = credentialVersionForPasswordHash(params.passwordHash);
      const refreshTokensRevoked = this.revokeAllRefreshTokensForUser(user.id);
      return {
        ok: true,
        user: { ...user },
        membership: this.getMembershipForUser(user.id),
        refreshTokensRevoked,
      };
    }
    return this.withAuthoritativeStateTx<PasswordResetAuthorityResult>((state, now) => {
      const existing = state.users.find((u) => u.id === params.userId);
      if (
        !existing ||
        existing.email.toLowerCase() !== normalizedEmail ||
        credentialVersionForPasswordHash(existing.passwordHash) !== params.credentialVersion
      ) {
        return { changed: false, result: { ok: false, code: "invalid_token" } };
      }
      const nextUser: UserRecord = {
        ...existing,
        passwordHash: params.passwordHash,
        credentialVersion: credentialVersionForPasswordHash(params.passwordHash),
      };
      let refreshTokensRevoked = 0;
      const refreshTokens = (state.refreshTokens ?? []).map((token) => {
        if (token.userId === existing.id && !token.revokedAt) {
          refreshTokensRevoked += 1;
          return { ...token, revokedAt: now };
        }
        return token;
      });
      const membership = state.memberships.find((m) => m.userId === existing.id) ?? null;
      return {
        changed: true,
        state: {
          ...state,
          users: state.users.map((u) => (u.id === existing.id ? nextUser : u)),
          refreshTokens,
        },
        result: {
          ok: true,
          user: nextUser,
          membership,
          refreshTokensRevoked,
        },
      };
    });
  }

  /**
   * Atomically consume an invitation, create the user/membership when needed,
   * and persist the consumed invitation id in the same locked transaction.
   * Keeping the user merge inside the lock closes both the same-token replay
   * race and the two-invitations-one-email duplicate user race across replicas.
   */
  async acceptInvitationAuthoritatively(params: {
    jti: string;
    orgId: string;
    email: string;
    fullName: string;
    role: EnterpriseRole;
    passwordHash?: string;
  }): Promise<InvitationAcceptanceAuthorityResult> {
    const normalizedEmail = params.email.trim().toLowerCase();
    if (!this.persistenceEnabled()) {
      if (this.isInvitationConsumed(params.jti)) {
        return { status: "invitation_already_used" };
      }
      const org = this.orgs.get(params.orgId);
      if (!org) return { status: "invitation_invalid" };
      let user = this.getUserByEmail(normalizedEmail);
      if (user) {
        const existing = this.getMembershipForUser(user.id, params.orgId);
        if (existing) {
          this.consumeInvitation(params.jti);
          return { status: "membership_exists", membershipId: existing.id };
        }
      } else if (!params.passwordHash) {
        return { status: "password_required" };
      }
      this.consumeInvitation(params.jti);
      if (!user) {
        user = this.createUser({
          email: normalizedEmail,
          fullName: params.fullName,
          passwordHash: params.passwordHash!,
        });
      }
      const membership = this.addMembership(params.orgId, user.id, params.role);
      return {
        status: "accepted",
        user: { ...user },
        membership: { ...membership },
        organization: { ...org },
      };
    }
    return this.withAuthoritativeStateTx<InvitationAcceptanceAuthorityResult>((state, now) => {
      const consumed = [...(state.consumedInvitationIds ?? [])];
      if (consumed.includes(params.jti)) {
        return { changed: false, result: { status: "invitation_already_used" } };
      }
      const org = state.orgs.find((o) => o.id === params.orgId);
      if (!org) return { changed: false, result: { status: "invitation_invalid" } };
      const existingUser = state.users.find(
        (u) => u.email.toLowerCase() === normalizedEmail,
      );
      if (existingUser) {
        const existingMembership = state.memberships.find(
          (m) => m.userId === existingUser.id && m.orgId === params.orgId,
        );
        if (existingMembership) {
          const nextConsumed = [...consumed];
          if (!nextConsumed.includes(params.jti)) {
            if (nextConsumed.length >= 10_000) nextConsumed.shift();
            nextConsumed.push(params.jti);
          }
          return {
            changed: true,
            state: { ...state, consumedInvitationIds: nextConsumed },
            result: {
              status: "membership_exists",
              membershipId: existingMembership.id,
            },
          };
        }
      } else if (!params.passwordHash) {
        return { changed: false, result: { status: "password_required" } };
      }
      const user: UserRecord =
        existingUser ?? {
          id: randomUUID(),
          email: normalizedEmail,
          fullName: params.fullName.trim(),
          passwordHash: params.passwordHash!,
          credentialVersion: credentialVersionForPasswordHash(params.passwordHash!),
          createdAt: now,
        };
      const membership: MembershipRecord = {
        id: randomUUID(),
        orgId: params.orgId,
        userId: user.id,
        role: params.role,
        createdAt: now,
      };
      const nextConsumed = [...consumed];
      if (!nextConsumed.includes(params.jti)) {
        if (nextConsumed.length >= 10_000) nextConsumed.shift();
        nextConsumed.push(params.jti);
      }
      return {
        changed: true,
        state: {
          ...state,
          users: existingUser ? state.users : [...state.users, user],
          memberships: [...state.memberships, membership],
          consumedInvitationIds: nextConsumed,
        },
        result: {
          status: "accepted",
          user,
          membership,
          organization: org,
        },
      };
    });
  }

  /**
   * Atomically rotate a refresh token against the durable state. A replica
   * that still has a pre-reset token in memory sees revoked_at from the
   * committed snapshot/normalized row and refuses it.
   */
  async rotateRefreshTokenAuthoritatively(params: {
    tokenHash: string;
    nextTokenHash: string;
    nextExpiresAt: string;
  }): Promise<RefreshRotationAuthorityResult> {
    return this.withAuthoritativeStateTx<RefreshRotationAuthorityResult>((state, now) => {
      const tokens = state.refreshTokens ?? [];
      const existing = tokens.find((t) => t.tokenHash === params.tokenHash);
      if (!existing) return { changed: false, result: { ok: false, reason: "invalid" } };
      if (existing.replacedBy) {
        let changed = false;
        const revoked = tokens.map((token) => {
          if (token.familyId === existing.familyId && !token.revokedAt) {
            changed = true;
            return { ...token, revokedAt: now };
          }
          return token;
        });
        return changed
          ? {
              changed: true,
              state: { ...state, refreshTokens: revoked },
              result: {
                ok: false,
                reason: "reuse_detected",
                familyId: existing.familyId,
              },
            }
          : {
              changed: false,
              result: {
                ok: false,
                reason: "reuse_detected",
                familyId: existing.familyId,
              },
            };
      }
      if (existing.revokedAt) {
        return {
          changed: false,
          result: { ok: false, reason: "revoked", familyId: existing.familyId },
        };
      }
      if (new Date(existing.expiresAt).getTime() <= Date.now()) {
        return {
          changed: true,
          state: {
            ...state,
            refreshTokens: tokens.map((token) =>
              token.id === existing.id ? { ...token, revokedAt: now } : token,
            ),
          },
          result: { ok: false, reason: "expired", familyId: existing.familyId },
        };
      }
      if (!state.users.some((u) => u.id === existing.userId)) {
        return { changed: false, result: { ok: false, reason: "invalid" } };
      }
      const next: RefreshTokenRecord = {
        id: randomUUID(),
        userId: existing.userId,
        orgId: existing.orgId,
        tokenHash: params.nextTokenHash,
        familyId: existing.familyId,
        expiresAt: params.nextExpiresAt,
        revokedAt: null,
        replacedBy: null,
        createdAt: now,
      };
      const nextTokens = tokens.map((token) =>
        token.id === existing.id
          ? { ...token, revokedAt: now, replacedBy: next.id }
          : token,
      );
      nextTokens.push(next);
      return {
        changed: true,
        state: { ...state, refreshTokens: nextTokens },
        result: { ok: true, record: next },
      };
    });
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
