import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { pool as pgPool } from "./indexer.js";
import type { EnterpriseRole } from "./enterprise-auth.js";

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
export type SubscriptionStatus = "active" | "trialing" | "past_due" | "canceled";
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
    this.securityEvents = [];
    this.lastPersistedHash = "";
  }

  private lastPersistedHash = "";
  private flushInFlight: Promise<void> | null = null;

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
    this.usageRecords = [...(state.usageRecords ?? [])];
    this.securityEvents = [...(state.securityEvents ?? [])];
  }

  /**
   * Load the persisted singleton snapshot when PostgreSQL is configured.
   * Returns true when state was hydrated. No-op without a database.
   */
  private persistenceEnabled(): boolean {
    // D-01: unit tests run with NODE_ENV=test/VITEST and must never hydrate
    // from or flush to an ambient Postgres instance (test fixtures previously
    // leaked into tenant_state_snapshots and made the suite non-deterministic).
    if (process.env.NODE_ENV === "test" || process.env.VITEST) return false;
    if (process.env.QTRUST_TENANT_PERSISTENCE === "0") return false;
    if (!pgPool) return false;
    if (process.env.QTRUST_TENANT_PERSISTENCE === "1") return true;
    return process.env.NODE_ENV === "production";
  }

  async hydrateFromPostgres(): Promise<boolean> {
    if (!this.persistenceEnabled()) return false;
    const pool = pgPool;
    if (!pool) return false;
    await pool.query(
      "CREATE TABLE IF NOT EXISTS tenant_state_snapshots (scope TEXT PRIMARY KEY, state JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())",
    );
    const res = await pool.query(
      "SELECT state FROM tenant_state_snapshots WHERE scope = 'singleton'",
    );
    if (!res.rowCount) return false;
    const state = res.rows[0].state as TenantStoreSnapshot;
    this.importState(state);
    this.lastPersistedHash = createHash("sha256").update(JSON.stringify(state)).digest("hex");
    return true;
  }

  /**
   * Persist the current state to PostgreSQL when it changed. No-op without a
   * database. Called from the server's onSend/onClose hooks so a response is
   * only sent after the state change is durable.
   */
  async flush(): Promise<void> {
    if (!this.persistenceEnabled()) return;
    const pool = pgPool;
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
      await pool.query(
        "CREATE TABLE IF NOT EXISTS tenant_state_snapshots (scope TEXT PRIMARY KEY, state JSONB NOT NULL, updated_at TIMESTAMPTZ NOT NULL DEFAULT now())",
      );
      await pool.query(
        "INSERT INTO tenant_state_snapshots (scope, state, updated_at) VALUES ('singleton', $1::jsonb, now()) " +
          "ON CONFLICT (scope) DO UPDATE SET state = EXCLUDED.state, updated_at = now()",
        [json],
      );
      this.lastPersistedHash = hash;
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
    if (patch.dataShelfLifeYears !== undefined) asset.dataShelfLifeYears = patch.dataShelfLifeYears;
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
