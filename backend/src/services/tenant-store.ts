import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { PoolClient } from "pg";
import { pool as pgPool } from "./indexer.js";
import type { EnterpriseRole } from "./enterprise-auth.js";
import {
  hydrateNormalizedState,
  syncNormalizedState,
} from "./tenant-normalized-store.js";
import {
  DEV_JWT_SECRET,
  DEV_TENANT_KEY_PEPPER,
  LOCAL_DEV_ENV,
  isExplicitLocalDevelopment,
} from "./enterprise-config.js";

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
  /**
   * Digest algorithm version. Absent (or 1) means the entry was hashed with
   * the original insertion-order algorithm; 2 means key-order-independent
   * canonicalization. Stored so historical entries keep verifying with the
   * algorithm that produced them instead of being silently invalidated.
   */
  hashVersion?: number;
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

export type BillingWebhookProvider = "stripe" | "internal";

export interface BillingWebhookInboxRecord {
  eventKey: string;
  provider: BillingWebhookProvider;
  eventType: string;
  orgId: string | null;
  processedAt: string;
}

/**
 * QT-99: fenced checkout-intent deletion queued with a pending billing
 * webhook. It is applied in the same transaction as the inbox row and
 * snapshot, and restored if that transaction rolls back.
 */
export interface BillingCheckoutIntentCompletion {
  orgId: string;
  expectedCheckoutSessionId?: string;
  notAfter?: string;
  previousIntent: BillingCheckoutIntentRecord | null;
}

/** Exact in-memory transition that must be reverted if its event is not durable. */
export interface BillingTransitionRollback {
  orgId: string;
  previousSubscription: SubscriptionRecord | null;
  previousOrgPlan: PlanTier | null;
  auditEntryId: string | null;
  /** Optional QT-99 checkout completion to commit/roll back with the inbox row. */
  checkoutIntentCompletion?: BillingCheckoutIntentCompletion | null;
}

interface PendingBillingWebhookEntry {
  record: BillingWebhookInboxRecord;
  queuedAtMs: number;
  transition: BillingTransitionRollback | null;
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
 * (for example migration 013 has not been applied). Callers must fail closed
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

async function deleteBillingCheckoutIntentOnClient(
  client: TenantPersistenceClient,
  orgId: string,
  options: { expectedCheckoutSessionId?: string; notAfter?: string },
): Promise<boolean> {
  await client.query("SELECT pg_advisory_xact_lock(hashtext($1), 0)", [
    `billing_checkout:${orgId}`,
  ]);
  await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
  const expected = options.expectedCheckoutSessionId;
  const notAfterMs = options.notAfter ? Date.parse(options.notAfter) : Number.NaN;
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
  return (res.rowCount ?? 0) > 0;
}

async function loadCanonicalBillingCheckoutIntents(
  pool: TenantPersistencePool,
  orgIds: string[],
): Promise<Record<string, BillingCheckoutIntentRecord>> {
  const intents: Record<string, BillingCheckoutIntentRecord> = {};
  if (orgIds.length === 0) return intents;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const orgId of orgIds) {
      await client.query("SELECT set_config('app.current_org_id', $1, true)", [orgId]);
      const res = await client.query(
        "SELECT org_id, checkout_session_id, target_plan, billing_cycle, amount_usd, provider, " +
          "provider_session_id, checkout_url, created_at, updated_at " +
          "FROM billing_checkout_intents WHERE org_id = $1",
        [orgId],
      );
      if (res.rowCount && res.rows[0]) {
        intents[orgId] = billingCheckoutIntentFromRow(res.rows[0]);
      }
    }
    await client.query("COMMIT");
    return intents;
  } catch (err) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // preserve the original persistence error
    }
    throw err;
  } finally {
    client.release();
  }
}

/**

 * QT-100: a billing webhook event id was already committed by another writer.
 * Raised inside the persistence transaction so the in-memory subscription
 * transition is rolled back instead of being applied twice.
 */
export class BillingWebhookDuplicateError extends Error {
  readonly code = "BILLING_WEBHOOK_DUPLICATE";
  constructor(readonly eventKeys: string[]) {
    super(`Billing webhook event already processed: ${eventKeys.join(", ")}`);
    this.name = "BillingWebhookDuplicateError";
  }
}

export const MAX_PENDING_BILLING_WEBHOOKS = 256;
/** Uncommitted inbox entries and their in-memory transitions expire after 5 minutes. */
export const PENDING_BILLING_WEBHOOK_TTL_MS = 5 * 60 * 1000;

export class BillingWebhookCapacityError extends Error {
  readonly code = "BILLING_WEBHOOK_CAPACITY";
  constructor() {
    super(`Too many uncommitted billing webhook events (limit ${MAX_PENDING_BILLING_WEBHOOKS})`);
    this.name = "BillingWebhookCapacityError";
  }
}

/** QT-100 recovery: the three-way merge cannot resolve a same-entity edit. */
export class TenantRecoveryConflictError extends Error {
  readonly code = "TENANT_RECOVERY_CONFLICT";
  constructor(readonly field: string) {
    super(`Cannot automatically merge concurrent mutation to ${field}`);
    this.name = "TenantRecoveryConflictError";
  }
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

/**
 * QT-48: usage rows are coalesced into one counter per org/metric/period and
 * old periods are pruned. Quota enforcement only needs the current period;
 * the default 13-month window also keeps a rolling year of rollover billing
 * context. Override with QTRUST_USAGE_RETENTION_MONTHS (1..120).
 */
const DEFAULT_USAGE_RETENTION_MONTHS = 13;
const MAX_USAGE_RETENTION_MONTHS = 120;
const USAGE_PRUNE_INTERVAL_MS = 60 * 60 * 1000;
const REFRESH_TOKEN_PRUNE_INTERVAL_MS = 5 * 60 * 1000;
const PERIOD_KEY_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

export function usageRetentionMonths(env: NodeJS.ProcessEnv = process.env): number {
  const raw = Number(env.QTRUST_USAGE_RETENTION_MONTHS);
  if (!Number.isFinite(raw) || raw < 1) return DEFAULT_USAGE_RETENTION_MONTHS;
  return Math.min(MAX_USAGE_RETENTION_MONTHS, Math.floor(raw));
}

/** Oldest period key still retained for a given retention window. */
function usageCutoffPeriodKey(now: Date, retentionMonths: number): string {
  const cutoff = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (retentionMonths - 1), 1),
  );
  return currentPeriodKey(cutoff);
}

function slugify(name: string): string {
  let base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  while (base.startsWith("-")) base = base.slice(1);
  while (base.endsWith("-")) base = base.slice(0, -1);
  base = base.slice(0, 40);
  while (base.endsWith("-")) base = base.slice(0, -1);
  return base || "org";
}

/**
 * Server-side pepper for tenant API-key digests. QT-90 adds a dedicated
 * purpose-scoped pepper; until an existing deployment sets it, the previous
 * effective pepper (the JWT secret) remains the fallback so pre-existing
 * digests keep resolving.
 */
function tenantKeyPepper(): string {
  const localDev = isExplicitLocalDevelopment();
  const p = process.env.QTRUST_TENANT_KEY_PEPPER?.trim() ?? "";
  if (p.length > 0) {
    if (p.length < 16) {
      throw new Error("QTRUST_TENANT_KEY_PEPPER must be at least 16 characters when set");
    }
    if (!localDev && p === DEV_TENANT_KEY_PEPPER) {
      throw new Error("QTRUST_TENANT_KEY_PEPPER must not use the known development placeholder");
    }
    return p;
  }
  const jwt = process.env.QTRUST_JWT_SECRET?.trim() ?? "";
  if (jwt.length >= 16) {
    if (!localDev && jwt === DEV_JWT_SECRET) {
      throw new Error("QTRUST_JWT_SECRET must not use the known development placeholder");
    }
    return jwt;
  }
  if (localDev) return DEV_TENANT_KEY_PEPPER;
  throw new Error(
    `QTRUST_TENANT_KEY_PEPPER (>= 16 chars) or QTRUST_JWT_SECRET must be configured outside explicit local development (set ${LOCAL_DEV_ENV}=1 for local runs)`,
  );
}

/**
 * QT-90 transition: accept digests made with the previously effective pepper
 * while rolling out the dedicated one. `QTRUST_TENANT_KEY_PEPPER_PREVIOUS` may
 * carry one or more comma-separated retired peppers (>=16 chars); the JWT
 * secret remains an implicit legacy candidate because it was the fallback
 * pepper before QT-90. A successful legacy lookup is rehashed with the
 * current pepper below, so credentials migrate without reissue.
 */
function legacyTenantKeyPeppers(): string[] {
  const current = tenantKeyPepper();
  const candidates: string[] = [];
  const add = (value: string | undefined): void => {
    const trimmed = value?.trim();
    if (trimmed && trimmed.length >= 16 && trimmed !== current && !candidates.includes(trimmed)) {
      candidates.push(trimmed);
    }
  };
  for (const previous of (process.env.QTRUST_TENANT_KEY_PEPPER_PREVIOUS ?? "").split(",")) {
    const trimmed = previous.trim();
    if (trimmed.length === 0) continue;
    if (trimmed.length < 16) {
      throw new Error(
        "QTRUST_TENANT_KEY_PEPPER_PREVIOUS entries must be at least 16 characters when set",
      );
    }
    if (trimmed === DEV_TENANT_KEY_PEPPER && !isExplicitLocalDevelopment()) {
      throw new Error(
        "QTRUST_TENANT_KEY_PEPPER_PREVIOUS must not use the known development placeholder",
      );
    }
    add(trimmed);
  }
  add(process.env.QTRUST_JWT_SECRET);
  return candidates;
}

/**
 * Rebuild a value with object keys in sorted order.
 *
 * QT-53: the audit hash covers `metadata`, which is round-tripped through
 * Postgres `JSONB`. JSONB does not preserve key order, so the same logical
 * object can stringify two different ways. Sorting keys makes the digest a
 * function of content only, so a rehydrated chain still verifies while a
 * changed value still fails.
 */
function canonicalizeForHash<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeForHash(item)) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const source = value as Record<string, unknown>;
    // Null-prototype record plus defineProperty: with a plain `{}` and
    // `out[key] = ...`, a JSON own key named "__proto__" hits the inherited
    // setter and is not stored as data, so a change to that field could
    // disappear from the digest entirely.
    const out: Record<string, unknown> = Object.create(null) as Record<string, unknown>;
    for (const key of Object.keys(source).sort()) {
      Object.defineProperty(out, key, {
        value: canonicalizeForHash(source[key]),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return out as unknown as T;
  }
  return value;
}

/** Digest algorithm version stamped on newly appended entries. */
const LEGACY_AUDIT_HASH_VERSION = 1;
const CURRENT_AUDIT_HASH_VERSION = 2;

/**
 * Original digest algorithm, retained verbatim.
 *
 * Entries written before versioning were hashed with insertion-ordered
 * metadata. They must keep verifying under the algorithm that produced them:
 * re-canonicalizing a stored entry would invalidate every historical digest
 * and destroy the evidence value of the chain.
 */
function hashAuditEntryV1(entry: {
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
  // codeql[js/insufficient-password-hash]
  return createHash("sha256").update(canonical).digest("hex");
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
    // QT-53: metadata is persisted as JSONB, which does NOT preserve object key
    // order — it normalises on write and returns keys in its own order. Hashing
    // the raw object meant a rehydrated entry stringified differently and
    // hashed differently, so every organisation with audit history reported
    // "integrity_alert" forever and a real tamper was indistinguishable from
    // the false positive. Sort keys first so the digest depends on content,
    // not on storage order.
    metadata: canonicalizeForHash(entry.metadata),
    prevHash: entry.prevHash,
    createdAt: entry.createdAt,
  });
  // Integrity digest of the audit hash chain over public event fields — not
  // a password hash.
  // codeql[js/insufficient-password-hash]
  return createHash("sha256").update(canonical).digest("hex");
}

/**
 * Verify one entry under the algorithm it was written with.
 *
 * Entries are never re-hashed under the current algorithm: a stored digest is
 * evidence, and silently upgrading it would destroy the ability to show that
 * a historical entry was not altered.
 */
function hashAuditEntryForVersion(
  version: number | undefined,
  entry: Parameters<typeof hashAuditEntry>[0],
): string {
  const resolved = version ?? LEGACY_AUDIT_HASH_VERSION;
  if (resolved === LEGACY_AUDIT_HASH_VERSION) return hashAuditEntryV1(entry);
  if (resolved === CURRENT_AUDIT_HASH_VERSION) return hashAuditEntry(entry);
  throw new Error(`Unsupported audit hash version: ${String(version)}`);
}

/** Defensive copy so callers cannot mutate the in-memory audit chain. */
function copyAuditLogRecord(entry: EnterpriseAuditLogRecord): EnterpriseAuditLogRecord {
  return {
    ...entry,
    metadata: JSON.parse(JSON.stringify(entry.metadata ?? {})) as Record<string, unknown>,
  };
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

function cloneValue<T>(value: T): T {
  return structuredClone(value);
}

function mergeKeyedArray<T>(
  label: string,
  keyOf: (value: T) => string,
  base: T[] | undefined,
  local: T[] | undefined,
  remote: T[] | undefined,
): T[] {
  const b = new Map((base ?? []).map((value) => [keyOf(value), value]));
  const l = new Map((local ?? []).map((value) => [keyOf(value), value]));
  const r = new Map((remote ?? []).map((value) => [keyOf(value), value]));
  const keys = new Set<string>([...l.keys(), ...r.keys(), ...b.keys()]);
  const out: T[] = [];
  for (const key of keys) {
    const bv = b.get(key);
    const lv = l.get(key);
    const rv = r.get(key);
    let chosen: T | undefined;
    if (isDeepStrictEqual(lv, rv)) chosen = lv;
    else if (isDeepStrictEqual(lv, bv)) chosen = rv;
    else if (isDeepStrictEqual(rv, bv)) chosen = lv;
    else throw new TenantRecoveryConflictError(`${label}[${key}]`);
    if (chosen !== undefined) out.push(cloneValue(chosen));
  }
  return out;
}

function mergeKeyedRecord<T>(
  label: string,
  base: Record<string, T> | undefined,
  local: Record<string, T> | undefined,
  remote: Record<string, T> | undefined,
): Record<string, T> {
  const b = base ?? {};
  const l = local ?? {};
  const r = remote ?? {};
  const keys = new Set([...Object.keys(l), ...Object.keys(r), ...Object.keys(b)]);
  const out: Record<string, T> = {};
  for (const key of keys) {
    const bv = b[key];
    const lv = l[key];
    const rv = r[key];
    let chosen: T | undefined;
    if (isDeepStrictEqual(lv, rv)) chosen = lv;
    else if (isDeepStrictEqual(lv, bv)) chosen = rv;
    else if (isDeepStrictEqual(rv, bv)) chosen = lv;
    else throw new TenantRecoveryConflictError(`${label}[${key}]`);
    if (chosen !== undefined) out[key] = cloneValue(chosen);
  }
  return out;
}

/**
 * QT-100 conflict recovery: merge disjoint local and database changes relative
 * to the last committed snapshot. Same-entity edits fail closed so a stale
 * process cannot choose an authority or silently discard user work.
 */
export function mergeTenantSnapshots(
  base: TenantStoreSnapshot,
  local: TenantStoreSnapshot,
  remote: TenantStoreSnapshot,
): TenantStoreSnapshot {
  const merged = {
    version: 1,
    orgs: mergeKeyedArray("orgs", (v) => v.id, base.orgs, local.orgs, remote.orgs),
    users: mergeKeyedArray("users", (v) => v.id, base.users, local.users, remote.users),
    memberships: mergeKeyedArray(
      "memberships",
      (v) => v.id,
      base.memberships,
      local.memberships,
      remote.memberships,
    ),
    apiKeys: mergeKeyedArray("apiKeys", (v) => v.id, base.apiKeys, local.apiKeys, remote.apiKeys),
    projects: mergeKeyedArray(
      "projects",
      (v) => v.id,
      base.projects,
      local.projects,
      remote.projects,
    ),
    assets: mergeKeyedArray("assets", (v) => v.id, base.assets, local.assets, remote.assets),
    auditLogsByOrg: mergeKeyedRecord(
      "auditLogsByOrg",
      base.auditLogsByOrg,
      local.auditLogsByOrg,
      remote.auditLogsByOrg,
    ),
    subscriptionsByOrg: mergeKeyedRecord(
      "subscriptionsByOrg",
      base.subscriptionsByOrg,
      local.subscriptionsByOrg,
      remote.subscriptionsByOrg,
    ),
    usageRecords: mergeKeyedArray(
      "usageRecords",
      (v) => v.id,
      base.usageRecords,
      local.usageRecords,
      remote.usageRecords,
    ),
    refreshTokens: mergeKeyedArray(
      "refreshTokens",
      (v) => v.id,
      base.refreshTokens,
      local.refreshTokens,
      remote.refreshTokens,
    ),
    securityEvents: mergeKeyedArray(
      "securityEvents",
      (v) => v.id,
      base.securityEvents,
      local.securityEvents,
      remote.securityEvents,
    ),
  } as TenantStoreSnapshot & {
    /** QT-99 / #376 adds per-org checkout intents; merge them when present. */
    billingCheckoutIntentsByOrg?: Record<string, unknown>;
  };
  const ext = (snapshot: TenantStoreSnapshot) =>
    snapshot as TenantStoreSnapshot & {
      billingCheckoutIntentsByOrg?: Record<string, unknown>;
    };
  const baseIntents = ext(base).billingCheckoutIntentsByOrg;
  const localIntents = ext(local).billingCheckoutIntentsByOrg;
  const remoteIntents = ext(remote).billingCheckoutIntentsByOrg;
  if (
    baseIntents !== undefined ||
    localIntents !== undefined ||
    remoteIntents !== undefined
  ) {
    const intents = mergeKeyedRecord(
      "billingCheckoutIntentsByOrg",
      baseIntents,
      localIntents,
      remoteIntents,
    );
    if (Object.keys(intents).length > 0) {
      merged.billingCheckoutIntentsByOrg = intents;
    }
  }
  return merged;
}

export class TenantStore {
  private orgs = new Map<string, OrganizationRecord>();
  private users = new Map<string, UserRecord>();
  private usersByEmail = new Map<string, string>();
  private memberships = new Map<string, MembershipRecord>();
  private apiKeys = new Map<string, TenantApiKeyRecord>();
  /**
   * QT-48: digest → API-key record id. The digest is the same keyed HMAC
   * stored on the record; lookup is an O(1) map probe followed by one
   * constant-time comparison, instead of scanning every tenant key.
   */
  private apiKeyIdByDigest = new Map<string, string>();
  private projects = new Map<string, ProjectRecord>();
  private assets = new Map<string, CryptoAssetRecord>();
  private auditLogsByOrg = new Map<string, EnterpriseAuditLogRecord[]>();
  /**
   * QT-48: incremental chain verification state per org. `count` entries from
   * genesis have been verified; the chain is append-only inside this store and
   * reads/export return defensive copies, so verified prefixes stay valid.
   */
  private auditVerificationByOrg = new Map<string, { count: number; valid: boolean }>();
  private auditEntriesVerified = 0;
  private subscriptionsByOrg = new Map<string, SubscriptionRecord>();
  private billingCheckoutIntentsByOrg = new Map<string, BillingCheckoutIntentRecord>();
  private usageRecords: UsageRecord[] = [];
  /** QT-48: per-org/per-period metric totals, maintained on every mutation. */
  private usageByOrgPeriod = new Map<string, Record<UsageRecord["metric"], number>>();
  /** QT-48: coalesced usage counter per org/period/metric. */
  private usageRecordByKey = new Map<string, UsageRecord>();
  private refreshTokens = new Map<string, RefreshTokenRecord>();
  /** QT-48: indexed refresh-token lookups (by hash, family and user). */
  private refreshTokenIdByHash = new Map<string, string>();
  private refreshTokenIdsByFamily = new Map<string, Set<string>>();
  private refreshTokenIdsByUser = new Map<string, Set<string>>();
  private processedBillingWebhookEvents = new Map<string, BillingWebhookInboxRecord>();
  private pendingBillingWebhookEvents = new Map<string, PendingBillingWebhookEntry>();
  private securityEvents: Array<{
    id: string;
    orgId: string;
    severity: "info" | "warning" | "critical";
    category: string;
    message: string;
    timestamp: string;
  }> = [];
  /** Set by every state mutator; a clean flush skips all serialization. */
  private dirty = false;
  private lastUsagePruneAt = 0;
  private lastRefreshTokenPruneAt = 0;
  /** Lightweight diagnostics used by tests and operators (not persisted). */
  private readonly metrics = {
    flushesRequested: 0,
    stateSerializations: 0,
    durableWrites: 0,
    cleanFlushesSkipped: 0,
  };

  reset(): void {
    this.orgs.clear();
    this.users.clear();
    this.usersByEmail.clear();
    this.memberships.clear();
    this.apiKeys.clear();
    this.apiKeyIdByDigest.clear();
    this.projects.clear();
    this.assets.clear();
    this.auditLogsByOrg.clear();
    this.auditVerificationByOrg.clear();
    this.auditEntriesVerified = 0;
    this.subscriptionsByOrg.clear();
    this.billingCheckoutIntentsByOrg.clear();
    this.usageRecords = [];
    this.usageByOrgPeriod.clear();
    this.usageRecordByKey.clear();
    this.refreshTokens.clear();
    this.refreshTokenIdByHash.clear();
    this.refreshTokenIdsByFamily.clear();
    this.refreshTokenIdsByUser.clear();
    this.processedBillingWebhookEvents.clear();
    this.pendingBillingWebhookEvents.clear();
    this.securityEvents = [];
    this.lastUsagePruneAt = 0;
    this.lastRefreshTokenPruneAt = 0;
    this.lastPersistedJson = "";
    this.persistedVersion = 0;
    this.committedSnapshot = null;
    this.dirty = true;
    this.metrics.flushesRequested = 0;
    this.metrics.stateSerializations = 0;
    this.metrics.durableWrites = 0;
    this.metrics.cleanFlushesSkipped = 0;
  }

  private lastPersistedJson = "";
  private committedSnapshot: TenantStoreSnapshot | null = null;
  private flushInFlight: Promise<void> | null = null;
  /** Snapshot row version last observed from (or written to) PostgreSQL. */
  private persistedVersion = 0;
  private readonly injectedPool: TenantPersistencePool | null | undefined;

  private markDirty(): void {
    this.dirty = true;
  }

  /** Whether this instance has unpersisted in-memory changes. */
  hasUnsavedChanges(): boolean {
    return this.dirty;
  }

  /**
   * QT-48 instrumentation: counts prove unchanged requests skip whole-state
   * serialization, while mutations perform exactly one snapshot write.
   */
  persistenceMetrics(): {
    flushesRequested: number;
    stateSerializations: number;
    durableWrites: number;
    cleanFlushesSkipped: number;
    dirty: boolean;
  } {
    return { ...this.metrics, dirty: this.dirty };
  }

  /** QT-48 diagnostics: how many audit entries have been hash-recomputed. */
  auditVerificationMetrics(): { entriesVerified: number } {
    return { entriesVerified: this.auditEntriesVerified };
  }

  private static usagePeriodKey(orgId: string, periodKey: string): string {
    return `${orgId}\u0000${periodKey}`;
  }

  private static usageRecordKey(
    orgId: string,
    periodKey: string,
    metric: UsageRecord["metric"],
  ): string {
    return `${orgId}\u0000${periodKey}\u0000${metric}`;
  }

  private addUsageTotal(
    record: Pick<UsageRecord, "orgId" | "periodKey" | "metric" | "quantity">,
  ): void {
    const key = TenantStore.usagePeriodKey(record.orgId, record.periodKey);
    let totals = this.usageByOrgPeriod.get(key);
    if (!totals) {
      totals = { scans: 0, ai_queries: 0, reports: 0, kms_signs: 0 };
      this.usageByOrgPeriod.set(key, totals);
    }
    totals[record.metric] += record.quantity;
  }

  /**
   * Index one usage row during import. Legacy snapshots can hold one row per
   * metered call; those rows are folded into a single per-period counter so
   * state is bounded without changing the snapshot schema.
   */
  private addImportedUsageRecord(raw: UsageRecord): void {
    const key = TenantStore.usageRecordKey(raw.orgId, raw.periodKey, raw.metric);
    const existing = this.usageRecordByKey.get(key);
    if (existing) {
      existing.quantity += raw.quantity;
      if (raw.recordedAt > existing.recordedAt) existing.recordedAt = raw.recordedAt;
      this.addUsageTotal(raw);
      return;
    }
    const rec: UsageRecord = { ...raw };
    this.usageRecords.push(rec);
    this.usageRecordByKey.set(key, rec);
    this.addUsageTotal(rec);
  }

  private indexRefreshToken(rec: RefreshTokenRecord, overwriteHash = true): void {
    if (overwriteHash || !this.refreshTokenIdByHash.has(rec.tokenHash)) {
      this.refreshTokenIdByHash.set(rec.tokenHash, rec.id);
    }
    let family = this.refreshTokenIdsByFamily.get(rec.familyId);
    if (!family) {
      family = new Set<string>();
      this.refreshTokenIdsByFamily.set(rec.familyId, family);
    }
    family.add(rec.id);
    let user = this.refreshTokenIdsByUser.get(rec.userId);
    if (!user) {
      user = new Set<string>();
      this.refreshTokenIdsByUser.set(rec.userId, user);
    }
    user.add(rec.id);
  }

  private unindexRefreshToken(rec: RefreshTokenRecord): void {
    if (this.refreshTokenIdByHash.get(rec.tokenHash) === rec.id) {
      this.refreshTokenIdByHash.delete(rec.tokenHash);
    }
    const family = this.refreshTokenIdsByFamily.get(rec.familyId);
    if (family) {
      family.delete(rec.id);
      if (family.size === 0) this.refreshTokenIdsByFamily.delete(rec.familyId);
    }
    const user = this.refreshTokenIdsByUser.get(rec.userId);
    if (user) {
      user.delete(rec.id);
      if (user.size === 0) this.refreshTokenIdsByUser.delete(rec.userId);
    }
  }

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
      auditLogsByOrg: Object.fromEntries(
        Array.from(this.auditLogsByOrg, ([orgId, logs]) => [
          orgId,
          logs.map(copyAuditLogRecord),
        ]),
      ),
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
    for (const k of state.apiKeys ?? []) {
      this.apiKeys.set(k.id, k);
      this.apiKeyIdByDigest.set(k.keyHash.toLowerCase(), k.id);
    }
    for (const p of state.projects ?? []) this.projects.set(p.id, p);
    for (const a of state.assets ?? []) this.assets.set(a.id, a);
    for (const [orgId, logs] of Object.entries(state.auditLogsByOrg ?? {})) {
      // Copy so a caller-owned snapshot cannot mutate the internal chain after
      // import (the incremental verification cache assumes append-only state).
      this.auditLogsByOrg.set(orgId, logs.map(copyAuditLogRecord));
    }
    for (const [orgId, sub] of Object.entries(state.subscriptionsByOrg ?? {})) {
      this.subscriptionsByOrg.set(orgId, sub);
    }
    for (const [orgId, intent] of Object.entries(state.billingCheckoutIntentsByOrg ?? {})) {
      this.billingCheckoutIntentsByOrg.set(orgId, intent);
    }
    // Rebuild the usage counters/index from the imported rows. Legacy snapshots
    // with one row per call are coalesced during this pass.
    this.usageRecords = [];
    for (const raw of state.usageRecords ?? []) this.addImportedUsageRecord(raw);
    for (const t of state.refreshTokens ?? []) {
      this.refreshTokens.set(t.id, t);
      this.indexRefreshToken(t, false);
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
    const normalized = await hydrateNormalizedState(pool);
    if (normalized) {
      if (snapshotState) {
        normalized.securityEvents = [...(snapshotState.securityEvents ?? [])];
        if (!normalized.refreshTokens?.length && snapshotState.refreshTokens?.length) {
          normalized.refreshTokens = [...snapshotState.refreshTokens];
        }
      }
      this.importState(normalized);
      this.persistedVersion = Number.isFinite(version) ? version : 0;
      // Retain the canonical export text (same shape/key order flush will
      // produce) so an unchanged post-hydrate request skips a rewrite.
      const hydrated = this.exportState();
      this.lastPersistedJson = JSON.stringify(hydrated);
      this.committedSnapshot = cloneValue(hydrated);
      this.dirty = false;
      return true;
    }

    if (!snapshotState) {
      this.persistedVersion = 0;
      this.committedSnapshot = null;
      return false;
    }
    this.importState(snapshotState);
    this.persistedVersion = Number.isFinite(version) ? version : 0;
    const hydrated = this.exportState();
    this.lastPersistedJson = JSON.stringify(hydrated);
    this.committedSnapshot = cloneValue(hydrated);
    this.dirty = false;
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
    if (!pool) {
      this.pruneExpiredPendingBillingWebhookEvents();
      this.commitPendingBillingWebhookEvents();
      return;
    }
    this.metrics.flushesRequested += 1;
    this.pruneExpiredPendingBillingWebhookEvents();
    if (this.flushInFlight) {
      try {
        await this.flushInFlight;
      } catch {
        // fall through and retry with current state
      }
      this.pruneExpiredPendingBillingWebhookEvents();
    }
    const pendingBatch = new Map(this.pendingBillingWebhookEvents);
    // Clean responses do no state work at all. Retention pruning is throttled
    // on the write paths that grow this state (recordUsage / createRefreshToken),
    // so a read never pays a whole-store scan.
    if (!this.dirty && pendingBatch.size === 0) {
      this.metrics.cleanFlushesSkipped += 1;
      return;
    }
    const state = this.exportState();
    this.metrics.stateSerializations += 1;
    const json = JSON.stringify(state);
    // Exact serialized-state change detection: this is not a credential
    // digest, and comparing the JSON avoids hashing password-shaped records
    // that live in the tenant snapshot.
    const stateChanged = json !== this.lastPersistedJson;
    if (!stateChanged && pendingBatch.size === 0) {
      this.dirty = false;
      this.metrics.cleanFlushesSkipped += 1;
      return;
    }
    // Mark clean before awaiting the DB: any mutation during the await sets
    // dirty again and is picked up by the next flush.
    this.dirty = false;
    this.flushInFlight = (async () => {
      let client: TenantPersistenceClient | null = null;
      let committed = false;
      try {
        client = await pool.connect();
        await client.query("BEGIN");
        await client.query("SELECT pg_advisory_xact_lock($1::bigint)", [
          TENANT_SNAPSHOT_LOCK_KEY,
        ]);
        const existing = await client.query(
          "SELECT version FROM tenant_state_snapshots WHERE scope = 'singleton' FOR UPDATE",
        );
        const actualVersion = existing.rowCount ? Number(existing.rows[0].version ?? 0) : 0;
        if (actualVersion !== this.persistedVersion) {
          throw new TenantPersistenceConflictError(this.persistedVersion, actualVersion);
        }
        if (pendingBatch.size > 0) {
          const conflicts: string[] = [];
          for (const entry of pendingBatch.values()) {
            const event = entry.record;
            const inserted = await client.query(
              "INSERT INTO billing_webhook_events " +
                "(event_key, provider, event_type, org_id, processed_at) " +
                "VALUES ($1, $2, $3, $4, $5::timestamptz) " +
                "ON CONFLICT (event_key) DO NOTHING RETURNING event_key",
              [
                event.eventKey,
                event.provider,
                event.eventType,
                event.orgId,
                event.processedAt,
              ],
            );
            if (!inserted.rowCount) conflicts.push(event.eventKey);
          }
          if (conflicts.length > 0) {
            throw new BillingWebhookDuplicateError(conflicts);
          }
          await client.query(
            "DELETE FROM billing_webhook_events WHERE processed_at < now() - interval '30 days'",
          );
          await client.query(
            "DELETE FROM billing_webhook_events WHERE event_key IN (" +
              "SELECT event_key FROM billing_webhook_events " +
              "ORDER BY processed_at DESC, event_key DESC OFFSET 100000)",
          );
        }
        let snapshotVersion = this.persistedVersion;
        if (stateChanged) {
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
          snapshotVersion = Number(next.rows[0]?.version ?? this.persistedVersion + 1);
          // F-06: keep normalized RLS tables consistent in the same transaction.
          await syncNormalizedState(
            client as unknown as TenantPersistenceClient,
            state,
          );
        }
        // QT-99: complete checkout intents in the same transaction as the
        // pending billing inbox rows and snapshot. The DELETE is fenced by the
        // claimed checkout/provider session id or event timestamp, so an
        // independent or stale replica cannot remove a newer canonical intent.
        const checkoutCompletions = new Map<string, BillingCheckoutIntentCompletion>();
        for (const entry of pendingBatch.values()) {
          const completion = entry.transition?.checkoutIntentCompletion;
          if (completion) checkoutCompletions.set(completion.orgId, completion);
        }
        for (const completion of checkoutCompletions.values()) {
          await deleteBillingCheckoutIntentOnClient(
            client as unknown as TenantPersistenceClient,
            completion.orgId,
            completion,
          );
        }

        await client.query("COMMIT");
        committed = true;
        if (stateChanged) {
          this.persistedVersion = snapshotVersion;
          this.lastPersistedJson = json;
          this.metrics.durableWrites += 1;
        }
        this.committedSnapshot = cloneValue(state);
        for (const entry of pendingBatch.values()) {
          const event = entry.record;
          if (this.pendingBillingWebhookEvents.get(event.eventKey) === entry) {
            this.pendingBillingWebhookEvents.delete(event.eventKey);
          }
          this.rememberProcessedBillingWebhookEvent(event);
        }
      } catch (err) {
        this.dirty = true;
        if (client) {
          try {
            await client.query("ROLLBACK");
          } catch {
            // connection may already be gone; surface the original error
          }
        }
        if (!committed) {
          // A failed or ambiguous commit must not leave an unacknowledged
          // transition in memory or a pending inbox entry that a later flush
          // could persist without its event. The provider retries the event.
          this.rollbackPendingBillingWebhookBatch(pendingBatch);
        }
        throw err;
      } finally {
        client?.release();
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
    this.markDirty();
    return org;
  }

  getOrganization(orgId: string): OrganizationRecord | null {
    return this.orgs.get(orgId) ?? null;
  }

  updateOrganizationPlan(orgId: string, planTier: PlanTier): OrganizationRecord | null {
    const org = this.orgs.get(orgId);
    if (!org) return null;
    org.planTier = planTier;
    this.markDirty();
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
    this.markDirty();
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
      this.markDirty();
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
    this.markDirty();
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
    this.markDirty();
    return m;
  }

  removeMembership(orgId: string, membershipId: string): MembershipRecord | null {
    const m = this.memberships.get(membershipId);
    if (!m || m.orgId !== orgId) return null;
    this.memberships.delete(membershipId);
    this.markDirty();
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
    this.apiKeyIdByDigest.set(record.keyHash.toLowerCase(), record.id);
    this.markDirty();
    return { record, plaintextKey };
  }

  /**
   * Find the tenant API-key record whose stored digest matches the presented
   * plaintext key. QT-48: the lookup hashes with the same server-side pepper
   * used at creation and probes the digest → record-id index in O(1), then
   * confirms the stored digest with one constant-time comparison. Returns
   * revoked records too; callers decide how to refuse them (and must refuse
   * them).
   */
  lookupTenantApiKey(plaintextKey: string): TenantApiKeyRecord | null {
    if (!plaintextKey) return null;
    // API keys are 256-bit random secrets, not user passwords; the keyed
    // digest here is the same lookup digest created in createTenantApiKey.
    const currentPepper = tenantKeyPepper();
    // codeql[js/insufficient-password-hash]
    const presented = createHmac("sha256", currentPepper).update(plaintextKey).digest();
    // QT-48: digest-indexed lookup (O(1)) with one constant-time confirmation
    // of the stored digest. A probe still learns only whether the presented
    // 256-bit secret matches — never a matching prefix or index.
    const id = this.apiKeyIdByDigest.get(presented.toString("hex"));
    if (id) {
      const record = this.apiKeys.get(id);
      if (record) {
        const stored = Buffer.from(record.keyHash, "hex");
        if (stored.length === presented.length && timingSafeEqual(stored, presented)) {
          return record;
        }
      }
    }
    const legacyPresented = legacyTenantKeyPeppers().map((pepper) => {
      // API keys are 256-bit random secrets, not user passwords; the legacy
      // lookup uses the same keyed HMAC-SHA256 digest, never a password hash.
      // codeql[js/insufficient-password-hash]
      return createHmac("sha256", pepper).update(plaintextKey).digest();
    });
    let found: TenantApiKeyRecord | null = null;
    let needsRehash = false;
    for (const record of this.apiKeys.values()) {
      const stored = Buffer.from(record.keyHash, "hex");
      if (stored.length === presented.length && timingSafeEqual(stored, presented)) {
        found = record;
        needsRehash = false;
      } else if (
        found === null &&
        legacyPresented.some(
          (legacy) => stored.length === legacy.length && timingSafeEqual(stored, legacy),
        )
      ) {
        found = record;
        needsRehash = true;
      }
    }
    if (found && needsRehash) {
      // Lazily upgrade the at-rest digest to the current dedicated pepper; the
      // next snapshot flush persists it. Until then the legacy lookup remains
      // valid, so a crash before persistence cannot lock the key out.
      found.keyHash = presented.toString("hex");
      this.apiKeyIdByDigest.set(found.keyHash.toLowerCase(), found.id);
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
    this.markDirty();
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
    this.markDirty();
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
    this.markDirty();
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
    this.markDirty();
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
    this.markDirty();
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
    this.markDirty();
    return asset;
  }

  deleteAsset(orgId: string, projectId: string, assetId: string): boolean {
    const asset = this.assets.get(assetId);
    if (!asset || asset.orgId !== orgId || asset.projectId !== projectId) return false;
    this.assets.delete(assetId);
    this.markDirty();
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
    const metadata = JSON.parse(JSON.stringify(params.metadata ?? {})) as Record<string, unknown>;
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
      // Stamp the algorithm that produced entryHash so verification never has
      // to guess, and so a future change cannot silently reinterpret history.
      hashVersion: CURRENT_AUDIT_HASH_VERSION,
    };
    chain.push(record);
    this.auditLogsByOrg.set(params.orgId, chain);
    this.markDirty();
    return copyAuditLogRecord(record);
  }

  getAuditLogs(orgId: string, limit = 100): {
    entries: EnterpriseAuditLogRecord[];
    chainVerified: boolean;
    totalEntries: number;
  } {
    const chain = this.auditLogsByOrg.get(orgId) ?? [];
    let verification = this.auditVerificationByOrg.get(orgId);
    if (!verification) {
      verification = { count: 0, valid: true };
      this.auditVerificationByOrg.set(orgId, verification);
    }
    // QT-48: only entries appended since the last verified read are checked;
    // the full chain is verified once after hydration/import. A failed chain
    // stays failed until the state is replaced (import/reset).
    if (verification.valid) {
      if (verification.count > chain.length) verification.count = chain.length;
      for (let i = verification.count; i < chain.length; i++) {
        const e = chain[i];
        const expectedPrev = i === 0 ? "GENESIS" : chain[i - 1].entryHash;
        if (e.prevHash !== expectedPrev) {
          verification.valid = false;
          break;
        }
        // Verify with the algorithm the entry was written under. Historical
        // entries (no version, or version 1) were hashed with insertion-ordered
        // metadata; re-hashing them under the canonical form would invalidate
        // every stored digest and turn a genuine tamper into indistinguishable
        // noise.
        let recomputed: string;
        try {
          recomputed = hashAuditEntryForVersion(e.hashVersion, {
            orgId: e.orgId,
            actorEmail: e.actorEmail,
            action: e.action,
            resourceType: e.resourceType,
            resourceId: e.resourceId,
            metadata: e.metadata,
            prevHash: e.prevHash,
            createdAt: e.createdAt,
          });
        } catch {
          // Unknown digest versions are rejected, never interpreted as v2.
          verification.valid = false;
          break;
        }
        this.auditEntriesVerified += 1;
        if (recomputed !== e.entryHash) {
          verification.valid = false;
          break;
        }
      }
      if (verification.valid) {
        verification.count = chain.length;
      }
    }
    const capped = Math.max(1, Math.min(500, limit));
    return {
      entries: chain.slice(-capped).reverse().map(copyAuditLogRecord),
      chainVerified: verification.valid,
      totalEntries: chain.length,
    };
  }

  // ---- Subscriptions & Usage Metering ----

  getSubscription(orgId: string): SubscriptionRecord | null {
    return this.subscriptionsByOrg.get(orgId) ?? null;
  }

  /** QT-100: an event whose transition is in memory but not yet committed. */
  getPendingBillingWebhookEvent(eventKey: string): BillingWebhookInboxRecord | null {
    this.pruneExpiredPendingBillingWebhookEvents();
    return this.pendingBillingWebhookEvents.get(eventKey)?.record ?? null;
  }

  isBillingWebhookProcessedInCache(eventKey: string): boolean {
    return this.processedBillingWebhookEvents.has(eventKey);
  }

  pendingBillingWebhookCount(): number {
    this.pruneExpiredPendingBillingWebhookEvents();
    return this.pendingBillingWebhookEvents.size;
  }

  hasPendingBillingWebhookCapacity(eventKey: string): boolean {
    this.pruneExpiredPendingBillingWebhookEvents();
    return (
      this.pendingBillingWebhookEvents.has(eventKey) ||
      this.pendingBillingWebhookEvents.size < MAX_PENDING_BILLING_WEBHOOKS
    );
  }

  discardPendingBillingWebhookEvent(eventKey: string): void {
    // Removes only the inbox entry. Callers that queued a transition must
    // roll it back (see billingPersistenceFailure) or let flush do so.
    this.pendingBillingWebhookEvents.delete(eventKey);
  }

  /**
   * QT-100: fail closed when PostgreSQL is configured but the durable inbox
   * schema has not been applied. No billing DDL is created at runtime.
   */
  async assertBillingWebhookInboxSchema(): Promise<void> {
    const pool = this.persistencePool();
    if (!pool) throw new Error("Durable billing persistence is unavailable");
    const res = await pool.query(
      "SELECT to_regclass('public.billing_webhook_events') AS reg",
    );
    if (!res.rowCount || !res.rows[0]?.reg) {
      throw new Error(
        "billing_webhook_events is missing; apply migration 011_billing_webhook_inbox.sql",
      );
    }
  }

  /**
   * QT-100: look up a previously committed provider event. The database is
   * authoritative across replicas/restarts; the in-memory map is a cache.
   */
  async findProcessedBillingWebhookEvent(
    eventKey: string,
    options: { bypassCache?: boolean } = {},
  ): Promise<BillingWebhookInboxRecord | null> {
    if (!options.bypassCache) {
      const cached = this.processedBillingWebhookEvents.get(eventKey);
      if (cached) return cached;
    }
    const pool = this.persistencePool();
    if (!pool) return null;
    const res = await pool.query(
      "SELECT event_key, provider, event_type, org_id, processed_at " +
        "FROM billing_webhook_events WHERE event_key = $1",
      [eventKey],
    );
    if (!res.rowCount) return null;
    const row = res.rows[0];
    const rawProcessedAt = row.processed_at;
    const parsed = rawProcessedAt instanceof Date
      ? rawProcessedAt
      : new Date(String(rawProcessedAt));
    const record: BillingWebhookInboxRecord = {
      eventKey: String(row.event_key),
      provider: row.provider === "stripe" ? "stripe" : "internal",
      eventType: String(row.event_type),
      orgId: typeof row.org_id === "string" ? row.org_id : null,
      processedAt: Number.isNaN(parsed.getTime())
        ? new Date(0).toISOString()
        : parsed.toISOString(),
    };
    this.rememberProcessedBillingWebhookEvent(record);
    return record;
  }

  /**
   * QT-100: record a transition that must commit atomically on next flush.
   * Pending work is bounded by entry count and TTL; expiry rolls back the
   * associated transition so it cannot be persisted without its inbox row.
   */
  queueBillingWebhookEvent(
    record: BillingWebhookInboxRecord,
    transition: BillingTransitionRollback | null = null,
  ): void {
    this.pruneExpiredPendingBillingWebhookEvents();
    if (this.processedBillingWebhookEvents.has(record.eventKey)) return;
    if (this.pendingBillingWebhookEvents.has(record.eventKey)) return;
    if (
      !this.pendingBillingWebhookEvents.has(record.eventKey) &&
      this.pendingBillingWebhookEvents.size >= MAX_PENDING_BILLING_WEBHOOKS
    ) {
      throw new BillingWebhookCapacityError();
    }
    this.pendingBillingWebhookEvents.set(record.eventKey, {
      record,
      queuedAtMs: Date.now(),
      transition,
    });
  }

  /**
   * QT-100: undo exactly one billing transition after an uncommitted write
   * failure, preserving unrelated local tenant mutations. Removing a
   * non-terminal audit entry re-links the remaining hash chain.
   */
  rollbackBillingTransition(params: BillingTransitionRollback): void {
    if (params.previousSubscription) {
      this.subscriptionsByOrg.set(params.orgId, cloneValue(params.previousSubscription));
    } else {
      this.subscriptionsByOrg.delete(params.orgId);
    }
    const org = this.orgs.get(params.orgId);
    if (org && params.previousOrgPlan) org.planTier = params.previousOrgPlan;
    const completion = params.checkoutIntentCompletion;
    if (
      completion?.previousIntent &&
      !this.billingCheckoutIntentsByOrg.has(completion.orgId)
    ) {
      this.billingCheckoutIntentsByOrg.set(
        completion.orgId,
        cloneValue(completion.previousIntent),
      );
    }

    if (params.auditEntryId) {
      const logs = this.auditLogsByOrg.get(params.orgId);
      const index = logs?.findIndex((entry) => entry.id === params.auditEntryId) ?? -1;
      if (logs && index >= 0) {
        logs.splice(index, 1);
        let prevHash = index > 0 ? logs[index - 1].entryHash : "GENESIS";
        for (let i = index; i < logs.length; i += 1) {
          const entry = logs[i];
          entry.prevHash = prevHash;
          entry.entryHash = hashAuditEntry({ ...entry, prevHash });
          prevHash = entry.entryHash;
        }
        if (logs.length === 0) {
          this.auditLogsByOrg.delete(params.orgId);
        }
      }
    }
  }

  /**
   * QT-100: expire uncommitted pending work after PENDING_BILLING_WEBHOOK_TTL_MS.
   * Entries are rolled back newest-first; if an older entry for an organisation
   * expires, newer pending transitions for that same organisation are rolled
   * back too because they were applied on top of it. Providers retry them.
   */
  pruneExpiredPendingBillingWebhookEvents(nowMs: number = Date.now()): void {
    if (this.pendingBillingWebhookEvents.size === 0) return;
    const expiredOrgs = new Set<string>();
    const remove: Array<[string, PendingBillingWebhookEntry]> = [];
    for (const [key, entry] of this.pendingBillingWebhookEvents) {
      const orgKey = entry.transition?.orgId ?? entry.record.orgId ?? `event:${key}`;
      if (nowMs - entry.queuedAtMs >= PENDING_BILLING_WEBHOOK_TTL_MS) {
        expiredOrgs.add(orgKey);
        remove.push([key, entry]);
      } else if (expiredOrgs.has(orgKey)) {
        remove.push([key, entry]);
      }
    }
    for (const [key, entry] of remove.reverse()) {
      if (this.pendingBillingWebhookEvents.get(key) !== entry) continue;
      if (entry.transition) this.rollbackBillingTransition(entry.transition);
      this.pendingBillingWebhookEvents.delete(key);
    }
  }

  private rollbackPendingBillingWebhookBatch(
    batch: Map<string, PendingBillingWebhookEntry>,
  ): void {
    for (const [key, entry] of Array.from(batch.entries()).reverse()) {
      if (this.pendingBillingWebhookEvents.get(key) !== entry) continue;
      if (entry.transition) this.rollbackBillingTransition(entry.transition);
      this.pendingBillingWebhookEvents.delete(key);
    }
  }

  /**
   * QT-100: reconcile a stale local snapshot with the latest committed row.
   * Disjoint local changes (another tenant's project/asset/member/etc.) are
   * preserved and merged over newer database state. A same-entity edit on
   * both sides fails closed instead of discarding either mutation.
   */
  async recoverFromPersistenceConflict(): Promise<void> {
    const persistence = this.persistencePool();
    if (!persistence) throw new Error("Durable tenant persistence is unavailable");
    this.pruneExpiredPendingBillingWebhookEvents();
    const base = this.committedSnapshot;
    if (!base) throw new TenantRecoveryConflictError("committed snapshot");
    const result = await persistence.query(
      "SELECT state, version FROM tenant_state_snapshots WHERE scope = 'singleton'",
    );
    const remote = result.rowCount
      ? (result.rows[0].state as TenantStoreSnapshot)
      : null;
    if (!remote || remote.version !== 1) {
      throw new TenantRecoveryConflictError("persisted snapshot missing");
    }
    const remoteVersion = Number(result.rows[0].version ?? 0);
    const pending = new Map(this.pendingBillingWebhookEvents);
    const processed = new Map(this.processedBillingWebhookEvents);
    const checkoutTable = await persistence.query(
      "SELECT to_regclass($1) AS reg",
      ["public.billing_checkout_intents"],
    );
    const hasCanonicalCheckoutIntents = Boolean(
      checkoutTable.rowCount && checkoutTable.rows[0]?.reg,
    );
    // QT-99: snapshot copies of checkout intents are legacy only. When the
    // canonical table exists, keep it authoritative during recovery instead of
    // letting stale snapshot copies block unrelated tenant-write recovery.
    const withoutSnapshotIntents = (snapshot: TenantStoreSnapshot): TenantStoreSnapshot => {
      if (!hasCanonicalCheckoutIntents) return snapshot;
      const copy = { ...snapshot };
      delete copy.billingCheckoutIntentsByOrg;
      return copy;
    };
    const merged = mergeTenantSnapshots(
      withoutSnapshotIntents(base),
      withoutSnapshotIntents(this.exportState()),
      withoutSnapshotIntents(remote),
    );
    if (hasCanonicalCheckoutIntents) {
      const canonicalIntents = await loadCanonicalBillingCheckoutIntents(
        persistence,
        merged.orgs.map((org) => org.id),
      );
      if (Object.keys(canonicalIntents).length > 0) {
        merged.billingCheckoutIntentsByOrg = canonicalIntents;
      } else {
        delete merged.billingCheckoutIntentsByOrg;
      }
    }

    this.importState(merged);
    // importState resets in-memory caches. Pending billing work and the
    // processed cache are not part of the snapshot, so preserve them across
    // version-conflict recovery instead of discarding unrelated events.
    this.pendingBillingWebhookEvents = pending;
    this.processedBillingWebhookEvents = processed;
    this.persistedVersion = Number.isFinite(remoteVersion) ? remoteVersion : 0;
    this.lastPersistedJson = JSON.stringify(remote);
    this.committedSnapshot = cloneValue(remote);
  }

  private rememberProcessedBillingWebhookEvent(record: BillingWebhookInboxRecord): void {
    this.processedBillingWebhookEvents.set(record.eventKey, record);
    const cutoff = Date.now() - 30 * 24 * 60 * 60 * 1000;
    for (const [key, entry] of this.processedBillingWebhookEvents) {
      if (new Date(entry.processedAt).getTime() <= cutoff) {
        this.processedBillingWebhookEvents.delete(key);
      }
    }
    while (this.processedBillingWebhookEvents.size > 50000) {
      const oldest = this.processedBillingWebhookEvents.keys().next().value;
      if (oldest === undefined) break;
      this.processedBillingWebhookEvents.delete(oldest);
    }
  }

  private commitPendingBillingWebhookEvents(): void {
    for (const entry of this.pendingBillingWebhookEvents.values()) {
      this.rememberProcessedBillingWebhookEvent(entry.record);
    }
    this.pendingBillingWebhookEvents.clear();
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

  private durableBillingRequired(): boolean {
    return process.env.NODE_ENV === "production" || process.env.QTRUST_TENANT_PERSISTENCE === "1";
  }

  private billingCheckoutIntentMatchesFence(
    intent: BillingCheckoutIntentRecord,
    options: { expectedCheckoutSessionId?: string; notAfter?: string },
  ): boolean {
    const expected = options.expectedCheckoutSessionId;
    if (expected) {
      return (
        intent.checkoutSessionId === expected || intent.providerSessionId === expected
      );
    }
    const notAfterMs = options.notAfter ? Date.parse(options.notAfter) : Number.NaN;
    if (Number.isFinite(notAfterMs)) {
      return Date.parse(intent.updatedAt) <= notAfterMs;
    }
    return true;
  }

  /**
   * QT-99: capture and locally clear a checkout intent as part of a pending
   * billing webhook transition. The fenced canonical DELETE runs in the same
   * transaction as the webhook inbox row and snapshot; rollback restores the
   * captured in-memory intent.
   */
  beginBillingCheckoutIntentCompletion(
    orgId: string,
    fence: { expectedCheckoutSessionId?: string; notAfter?: string },
  ): BillingCheckoutIntentCompletion {
    const local = this.billingCheckoutIntentsByOrg.get(orgId);
    const matches = local
      ? this.billingCheckoutIntentMatchesFence(local, fence)
      : false;
    if (local && matches) this.billingCheckoutIntentsByOrg.delete(orgId);
    return {
      orgId,
      ...(fence.expectedCheckoutSessionId
        ? { expectedCheckoutSessionId: fence.expectedCheckoutSessionId }
        : {}),
      ...(fence.notAfter ? { notAfter: fence.notAfter } : {}),
      previousIntent: local && matches ? cloneValue(local) : null,
    };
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
    const pool = this.persistencePool();
    if (!pool && this.durableBillingRequired()) {
      throw new BillingCheckoutPersistenceError(
        "Billing checkout durable persistence is unavailable; apply migration 013 before recording a provider session",
      );
    }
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
    const localMatches = local
      ? this.billingCheckoutIntentMatchesFence(local, options)
      : false;
    const pool = this.persistencePool();
    if (!pool && this.durableBillingRequired()) {
      throw new BillingCheckoutPersistenceError(
        "Billing checkout durable persistence is unavailable; apply migration 013 before completing checkout",
      );
    }
    let deleted = false;
    if (pool) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        deleted = await deleteBillingCheckoutIntentOnClient(client, orgId, options);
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
      if (this.durableBillingRequired()) {
        throw new BillingCheckoutPersistenceError(
          "Billing checkout durable persistence is unavailable; apply migration 013 before creating checkout",
        );
      }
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
          "Billing checkout intent table is unavailable; apply migration 013 before creating checkout",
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
    this.markDirty();
    return sub;
  }

  recordUsage(
    orgId: string,
    metric: UsageRecord["metric"],
    quantity = 1,
    periodKey = currentPeriodKey(),
  ): UsageRecord {
    this.maybePruneUsage();
    const rounded = Math.max(1, Math.round(quantity));
    const key = TenantStore.usageRecordKey(orgId, periodKey, metric);
    const now = new Date().toISOString();
    const existing = this.usageRecordByKey.get(key);
    if (existing) {
      // QT-48: coalesce metered calls into one counter per org/metric/period
      // instead of appending an unbounded row per call.
      existing.quantity += rounded;
      existing.recordedAt = now;
      this.addUsageTotal({ orgId, periodKey, metric, quantity: rounded });
      this.markDirty();
      return existing;
    }
    const rec: UsageRecord = {
      id: randomUUID(),
      orgId,
      metric,
      quantity: rounded,
      periodKey,
      recordedAt: now,
    };
    this.usageRecords.push(rec);
    this.usageRecordByKey.set(key, rec);
    this.addUsageTotal(rec);
    this.markDirty();
    return rec;
  }

  /**
   * Drop usage counters older than the retention window. Returns the number of
   * rows removed. Malformed period keys are kept (fail-safe), and the current
   * period is never pruned.
   */
  pruneUsageRecords(now: Date = new Date()): number {
    const cutoff = usageCutoffPeriodKey(now, usageRetentionMonths());
    const kept: UsageRecord[] = [];
    const removed: UsageRecord[] = [];
    for (const rec of this.usageRecords) {
      if (PERIOD_KEY_PATTERN.test(rec.periodKey) && rec.periodKey < cutoff) {
        removed.push(rec);
      } else {
        kept.push(rec);
      }
    }
    if (removed.length === 0) return 0;
    this.usageRecords = kept;
    for (const rec of removed) {
      this.usageRecordByKey.delete(
        TenantStore.usageRecordKey(rec.orgId, rec.periodKey, rec.metric),
      );
      const periodKey = TenantStore.usagePeriodKey(rec.orgId, rec.periodKey);
      const totals = this.usageByOrgPeriod.get(periodKey);
      if (totals) {
        totals[rec.metric] -= rec.quantity;
        if (
          totals.scans === 0 &&
          totals.ai_queries === 0 &&
          totals.reports === 0 &&
          totals.kms_signs === 0
        ) {
          this.usageByOrgPeriod.delete(periodKey);
        }
      }
    }
    this.markDirty();
    return removed.length;
  }

  private maybePruneUsage(now: Date = new Date()): void {
    if (now.getTime() - this.lastUsagePruneAt < USAGE_PRUNE_INTERVAL_MS) return;
    this.lastUsagePruneAt = now.getTime();
    this.pruneUsageRecords(now);
  }

  getMonthlyUsage(orgId: string, periodKey = currentPeriodKey()): Record<UsageRecord["metric"], number> {
    const totals = this.usageByOrgPeriod.get(TenantStore.usagePeriodKey(orgId, periodKey));
    if (!totals) {
      return { scans: 0, ai_queries: 0, reports: 0, kms_signs: 0 };
    }
    return { ...totals };
  }

  // ---- CTO-J: Refresh tokens & email verification ----

  createRefreshToken(params: {
    userId: string;
    orgId: string;
    tokenHash: string;
    familyId?: string;
    expiresAt: string;
  }): RefreshTokenRecord {
    this.maybePruneRefreshTokens();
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
    this.indexRefreshToken(rec);
    this.markDirty();
    return rec;
  }

  getRefreshTokenByHash(tokenHash: string): RefreshTokenRecord | null {
    const id = this.refreshTokenIdByHash.get(tokenHash);
    return id ? this.refreshTokens.get(id) ?? null : null;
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
    this.markDirty();
  }

  revokeRefreshToken(id: string): boolean {
    const rec = this.refreshTokens.get(id);
    if (!rec) return false;
    rec.revokedAt = rec.revokedAt ?? new Date().toISOString();
    this.markDirty();
    return true;
  }

  /** Revoke every token in a rotation family (reuse detection / logout). */
  revokeRefreshTokenFamily(familyId: string): number {
    const now = new Date().toISOString();
    let count = 0;
    const ids = this.refreshTokenIdsByFamily.get(familyId);
    if (!ids) return 0;
    for (const id of ids) {
      const rec = this.refreshTokens.get(id);
      if (rec && !rec.revokedAt) {
        rec.revokedAt = now;
        count += 1;
      }
    }
    if (count > 0) this.markDirty();
    return count;
  }

  /**
   * True when a known refresh family has no unrevoked, unexpired token left.
   * An unknown family is not treated as locally revoked; callers resolve that
   * state through the authoritative shared store (or fail closed there).
   */
  isRefreshTokenFamilyRevoked(familyId: string, now: number = Date.now()): boolean {
    let found = false;
    for (const rec of this.refreshTokens.values()) {
      if (rec.familyId !== familyId) continue;
      found = true;
      if (!rec.revokedAt) {
        const expiresAt = Date.parse(rec.expiresAt);
        if (Number.isFinite(expiresAt) && expiresAt > now) return false;
      }
    }
    return found;
  }

  /** Active refresh-token families for a user within one organisation. */
  getActiveRefreshTokenFamiliesForUserInOrg(userId: string, orgId: string): string[] {
    const families = new Set<string>();
    for (const rec of this.refreshTokens.values()) {
      if (rec.userId === userId && rec.orgId === orgId && !rec.revokedAt) {
        families.add(rec.familyId);
      }
    }
    return [...families];
  }

  /** Revoke one user's active refresh tokens for a single organisation. */
  revokeRefreshTokensForUserInOrg(userId: string, orgId: string): number {
    const now = new Date().toISOString();
    let count = 0;
    for (const rec of this.refreshTokens.values()) {
      if (rec.userId === userId && rec.orgId === orgId && !rec.revokedAt) {
        rec.revokedAt = now;
        count += 1;
      }
    }
    return count;
  }

  revokeAllRefreshTokensForUser(userId: string): number {
    const now = new Date().toISOString();
    let count = 0;
    const ids = this.refreshTokenIdsByUser.get(userId);
    if (!ids) return 0;
    for (const id of ids) {
      const rec = this.refreshTokens.get(id);
      if (rec && !rec.revokedAt) {
        rec.revokedAt = now;
        count += 1;
      }
    }
    if (count > 0) this.markDirty();
    return count;
  }

  /**
   * QT-48: expired refresh tokens can no longer be rotated or reused to prove
   * theft, so they are pruned from memory (and the snapshot on the next flush).
   * Records are retained until expiry so rotation-reuse detection and logout
   * keep working throughout their usable lifetime.
   */
  pruneExpiredRefreshTokens(now: number = Date.now()): number {
    let removed = 0;
    for (const [id, rec] of this.refreshTokens) {
      const expiresAt = Date.parse(rec.expiresAt);
      if (Number.isFinite(expiresAt) && expiresAt <= now) {
        this.refreshTokens.delete(id);
        this.unindexRefreshToken(rec);
        removed += 1;
      }
    }
    if (removed > 0) this.markDirty();
    return removed;
  }

  private maybePruneRefreshTokens(now: number = Date.now()): void {
    if (now - this.lastRefreshTokenPruneAt < REFRESH_TOKEN_PRUNE_INTERVAL_MS) return;
    this.lastRefreshTokenPruneAt = now;
    this.pruneExpiredRefreshTokens(now);
  }

  markUserEmailVerified(userId: string): boolean {
    const user = this.users.get(userId);
    if (!user) return false;
    if (user.emailVerified) return true;
    user.emailVerified = true;
    user.emailVerifiedAt = new Date().toISOString();
    this.markDirty();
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
    this.markDirty();
  }

  listSecurityEvents(orgId: string, limit = 50) {
    return this.securityEvents
      .filter((e) => e.orgId === orgId)
      .slice(-limit)
      .reverse();
  }
}

export const tenantStore = new TenantStore();
