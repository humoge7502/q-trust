import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { timingSafeEqual } from 'node:crypto';
import {
  isOperatorSessionToken,
  keyFingerprint,
  revokeSession,
  sha256Hex,
  validateSession,
} from '../services/operator-sessions.js';
import {
  verifyAccessTokenIgnoringFamilyRevocation,
  verifyAccessTokenShared,
} from '../services/enterprise-auth.js';
import { tenantStore } from '../services/tenant-store.js';
import {
  revalidatedEnterpriseUser,
  revalidatedEnterpriseUserAuthoritative,
} from './rbac.js';
import {
  operatorOnlyViolation,
  orgScopeViolation,
  parseOrgBinding,
  type OrgBinding,
} from '../services/org-binding.js';
import { isExplicitLocalDevelopment } from '../services/enterprise-config.js';

// Tenant scoping rules live in services/org-binding.ts; re-exported here so
// routes take authentication and authorisation from one import.
export {
  orgScopeViolation,
  operatorOnlyViolation,
  bindingAddress,
  subjectAddress,
  parseOrgBinding,
} from '../services/org-binding.js';

/**
 * Constant-time string comparison.
 *
 * Both sides are zero-padded to a common length so `timingSafeEqual` never
 * throws on a length mismatch and no comparison path short-circuits on
 * content. (The previous sha256-then-compare version also re-introduced a
 * plain `a === b` after the timing-safe step, which early-exits on the first
 * differing byte — defeating the point.)
 */
function safeEquals(a: string, b: string): boolean {
  const ab = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  const n = Math.max(ab.length, bb.length);
  const pa = Buffer.alloc(n);
  const pb = Buffer.alloc(n);
  ab.copy(pa);
  bb.copy(pb);
  return timingSafeEqual(pa, pb);
}

/**
 * How the current request authenticated. `static` means the credential
 * matched a configured QTRUST_API_KEYS entry; `session` means it was a
 * minted operator session token. The fingerprint (sha256 hex prefix) names
 * the credential for audit and per-key revocation without ever exposing the
 * key or the token itself.
 */
export interface OperatorAuth {
  type: 'static' | 'session' | 'tenant';
  keyFingerprint: string;
  /**
   * Present on a tenant credential (QTRUST_API_KEYS entry `key=binding`, a
   * session minted from one, or a tenant API key stored in TenantStore).
   * Absent on operator keys, which may act for every organisation. Routes that
   * act for an organisation pass their target to orgScopeViolation; see
   * services/org-binding.ts for the rules.
   */
  org?: OrgBinding;
  /** Stored tenant API-key record id when `type === 'tenant'`. */
  tenantApiKeyId?: string;
  /** Scopes declared on the tenant API-key record (informational for now). */
  scopes?: string[];
}

// Route handlers read request.operatorAuth to learn HOW the caller
// authenticated (e.g. revoke-all needs the static key's fingerprint to target
// the per-key revoke index). Declared here so every importer of the
// middleware picks up the augmentation with no extra d.ts file.
declare module 'fastify' {
  interface FastifyRequest {
    operatorAuth?: OperatorAuth;
  }
}

const KEY_CACHE_TTL_MS = 30_000;
interface ConfiguredKey {
  key: string;
  org?: OrgBinding;
}
let cachedKeys: { keys: ConfiguredKey[]; at: number; raw: string | undefined } = {
  keys: [],
  at: 0,
  raw: undefined,
};

/**
 * Parse QTRUST_API_KEYS. Each comma-separated entry is a bare operator key or
 * `key=binding`, where binding is a 0x organisation address or a DID.
 *
 * `=` separates a binding only when something follows it, so base64 keys with
 * trailing padding keep parsing as bare keys. An entry whose remainder is not
 * a valid binding is dropped: the key does not authenticate at all. Degrading
 * it to an unbound operator key would turn a typo in an organisation address
 * into full access, so the failure is loud instead.
 */
function parseConfiguredKeys(raw: string | undefined): ConfiguredKey[] {
  const keys: ConfiguredKey[] = [];
  let dropped = 0;
  for (const entry of (raw ?? '').split(',').map((k) => k.trim()).filter(Boolean)) {
    const eq = entry.lastIndexOf('=');
    if (eq === -1 || eq === entry.length - 1) {
      keys.push({ key: entry });
      continue;
    }
    const org = eq > 0 ? parseOrgBinding(entry.slice(eq + 1)) : null;
    if (org) keys.push({ key: entry.slice(0, eq), org });
    else dropped += 1;
  }
  if (dropped > 0) {
    // No key material in the message: the entries themselves are secrets.
    console.warn(
      `[auth] QTRUST_API_KEYS: ${dropped} entr${dropped === 1 ? 'y' : 'ies'} ignored — expected key=0xAddress or key=did:…`,
    );
  }
  return keys;
}

/**
 * True when the presented credential is an UNBOUND operator key (a bare
 * QTRUST_API_KEYS entry with no org binding). Used for optional-auth read
 * surfaces (QT-05 evidence ledger full view): operator-key holders see the
 * complete records; everyone else — anonymous, tenant-key, session, or JWT
 * callers — gets the public projection. Never sends a reply: callers decide
 * what an unprivileged view looks like.
 */
export function isUnboundOperatorKey(presented: string | undefined): boolean {
  if (!presented) return false;
  let matched = false;
  for (const k of configuredApiKeys()) {
    if (!k.org && safeEquals(k.key, presented)) matched = true;
  }
  return matched;
}

/** Parse QTRUST_API_KEYS with a short TTL cache so key rotation via env
 *  updates is picked up without re-parsing on every request. */
function configuredApiKeys(): ConfiguredKey[] {
  const raw = process.env.QTRUST_API_KEYS;
  if (
    cachedKeys.raw === raw &&
    Date.now() - cachedKeys.at < KEY_CACHE_TTL_MS
  ) {
    return cachedKeys.keys;
  }
  const keys = parseConfiguredKeys(raw);
  cachedKeys = { keys, at: Date.now(), raw };
  return keys;
}

/**
 * Stable pseudonym for the presented credential, for rate-limit bucketing
 * only. No hashing: a configured key is mapped to its position in
 * QTRUST_API_KEYS (found by constant-time comparison), so the bucket is a
 * non-reversible handle that is stable across replicas and restarts and
 * carries no key material. An unrecognised credential shares one bucket and
 * is rate-limited per IP like anonymous traffic; operator-session tokens are
 * classified further by the async variant below. keyFingerprint() (scrypt)
 * remains the identifier stored in sessions and audit records.
 */
export function presentedKeyBucket(request: Pick<FastifyRequest, "headers">): string {
  const provided = request.headers['x-api-key'];
  if (typeof provided !== 'string' || !provided) return 'anon';
  const keys = configuredApiKeys();
  for (let i = 0; i < keys.length; i++) {
    if (safeEquals(provided, keys[i].key)) return `k${i}`;
  }
  // Tenant API keys get their own bucket keyed by the persisted record id
  // (random UUID, no key material, stable across replicas/restarts).
  if (provided.startsWith(TENANT_KEY_PREFIX)) {
    const record = tenantStore.lookupTenantApiKey(provided);
    if (record) return `t${record.id}`;
  }
  return 'k?';
}

const SESSION_BUCKET_CACHE_TTL_MS = 10_000;
const MAX_SESSION_BUCKET_CACHE = 4096;
export const MAX_SESSION_LOOKUPS_PER_IP_PER_MINUTE = 120;
const SESSION_LOOKUP_WINDOW_MS = 60_000;
const MAX_SESSION_LOOKUP_IPS = 4096;

interface SessionBucketCacheEntry {
  bucket: string;
  expiresAt: number;
}

interface SessionLookupWindow {
  windowStart: number;
  count: number;
}

const sessionBucketCache = new Map<string, SessionBucketCacheEntry>();
const sessionLookupWindows = new Map<string, SessionLookupWindow>();

function consumeSessionLookupBudget(ip: string, now: number): boolean {
  const key = ip || 'unknown';
  let entry = sessionLookupWindows.get(key);
  if (!entry || now - entry.windowStart >= SESSION_LOOKUP_WINDOW_MS) {
    sessionLookupWindows.delete(key);
    entry = { windowStart: now, count: 0 };
  }
  if (entry.count >= MAX_SESSION_LOOKUPS_PER_IP_PER_MINUTE) {
    sessionLookupWindows.delete(key);
    sessionLookupWindows.set(key, entry);
    return false;
  }
  entry.count += 1;
  sessionLookupWindows.delete(key);
  sessionLookupWindows.set(key, entry);
  if (sessionLookupWindows.size > MAX_SESSION_LOOKUP_IPS) {
    const oldest = sessionLookupWindows.keys().next().value;
    if (oldest !== undefined && oldest !== key) sessionLookupWindows.delete(oldest);
  }
  return true;
}

function rememberSessionBucket(tokenHash: string, bucket: string, now: number): void {
  if (sessionBucketCache.size >= MAX_SESSION_BUCKET_CACHE) {
    const oldest = sessionBucketCache.keys().next().value;
    if (oldest !== undefined) sessionBucketCache.delete(oldest);
  }
  sessionBucketCache.set(tokenHash, {
    bucket,
    expiresAt: now + SESSION_BUCKET_CACHE_TTL_MS,
  });
}

/**
 * QT-97: async variant used by the rate-limiter key generator. Only a value
 * with the exact operator-session token shape can reach session storage;
 * malformed or unrelated API-key guesses stay on the synchronous path. A
 * per-IP lookup budget bounds storage work before validation, and successful
 * token-to-bucket mappings are cached briefly so the auth hook's own
 * validation is not repeated on every request.
 *
 * Static, tenant and anonymous credentials keep the synchronous
 * classification. A session-storage failure falls back to the anonymous `k?`
 * bucket rather than throwing from the rate-limit key generator.
 */
export async function presentedKeyBucketForRateLimit(
  request: Pick<FastifyRequest, 'headers'> & { ip?: string },
  now = Date.now(),
): Promise<string> {
  const sync = presentedKeyBucket(request);
  if (sync !== 'k?') return sync;
  const provided = request.headers['x-api-key'];
  if (typeof provided !== 'string' || !provided || !isOperatorSessionToken(provided)) return sync;

  const tokenHash = sha256Hex(provided);
  const cached = sessionBucketCache.get(tokenHash);
  if (cached) {
    if (cached.expiresAt > now) return cached.bucket;
    sessionBucketCache.delete(tokenHash);
  }

  if (!consumeSessionLookupBudget(request.ip ?? 'unknown', now)) return sync;
  try {
    const session = await validateSession(provided);
    if (!session || !(await sessionIssuerStillValid(session))) return sync;
    const keys = configuredApiKeys();
    let bucket = `s${session.keyFingerprint}`;
    for (let i = 0; i < keys.length; i++) {
      if (safeEquals(keyFingerprint(keys[i].key), session.keyFingerprint)) {
        bucket = `k${i}`;
        break;
      }
    }
    rememberSessionBucket(tokenHash, bucket, now);
    return bucket;
  } catch {
    return sync;
  }
}

const TENANT_KEY_PREFIX = 'qt_ent_';

type TenantKeyResolution =
  | { kind: 'ok'; auth: OperatorAuth }
  | { kind: 'revoked' }
  | { kind: 'unknown-tenant-key' }
  | { kind: 'none' };

/**
 * Resolve a presented credential against customer-minted tenant API keys.
 *
 * Keys are stored only as a keyed HMAC digest (see TenantStore). A match
 * yields an org-scoped credential bound to the owning organization; a revoked
 * record is refused; any other `qt_ent_`-shaped value is refused rather than
 * ignored (in dev-open mode, ignoring it would silently promote it to an
 * unbound operator credential).
 */
function resolveTenantKey(plaintextKey: string): TenantKeyResolution {
  const record = tenantStore.lookupTenantApiKey(plaintextKey);
  if (!record) {
    return plaintextKey.startsWith(TENANT_KEY_PREFIX)
      ? { kind: 'unknown-tenant-key' }
      : { kind: 'none' };
  }
  if (record.revokedAt) return { kind: 'revoked' };
  return {
    kind: 'ok',
    auth: {
      type: 'tenant',
      keyFingerprint: keyFingerprint(plaintextKey),
      org: { kind: 'did', did: `did:qtrust:org:${record.orgId}` },
      tenantApiKeyId: record.id,
      scopes: [...record.scopes],
    },
  };
}

/**
 * QT-10: a session token must not outlive the credential that minted it.
 * validateSession only proves the token record exists; this re-checks the
 * issuer against CURRENT configuration on every use:
 *  - static-key sessions (operator or tenant `key=binding`): the session
 *    fingerprint must match a currently configured QTRUST_API_KEYS entry —
 *    rotating/removing the key kills its sessions on the next request.
 *  - tenant-store sessions (minted from `qt_ent_` keys): the fingerprint is
 *    of the tenant-key plaintext and matches no static key, so validity is
 *    anchored to the owning organisation still existing (key revocation
 *    separately revokes that key's sessions via revokeSessionsForKey).
 *  - keyless local dev (no static keys, non-production): nothing to check
 *    against, sessions stay governed by TTL + absolute max age only.
 */
async function sessionIssuerStillValid(session: {
  keyFingerprint: string;
  org?: OrgBinding;
  issuer?: 'static' | 'tenant-key';
}): Promise<boolean> {
  const keys = configuredApiKeys();
  for (const k of keys) {
    if (safeEquals(keyFingerprint(k.key), session.keyFingerprint)) return true;
  }
  // QT-50: only a session minted from a CUSTOMER tenant key may fall through to
  // the organisation check. A session minted from a static QTRUST_API_KEYS
  // entry has a fingerprint that matches that entry, so reaching here means the
  // key was rotated out and the session must die on this request — not survive
  // until the 24h cap because the organisation still happens to exist.
  //
  // Records written before `issuer` existed carry no field and are treated as
  // 'static' (fail-closed), so an org-bound static session that predates this
  // fix is also terminated.
  if (
    session.issuer === 'tenant-key' &&
    session.org?.kind === 'did' &&
    session.org.did.startsWith('did:qtrust:org:')
  ) {
    const orgId = session.org.did.slice('did:qtrust:org:'.length);
    return tenantStore.getOrganization(orgId) !== null;
  }
  if (keys.length === 0 && isExplicitLocalDevelopment()) return true;
  return false;
}

/**
 * API-key gate usable both as a route `preHandler` and as an instance hook.
 * Halting is signaled by returning the (already-sent) reply.
 *
 * Audit M-10: this is now the SINGLE requireApiKey implementation for the
 * whole backend — server.ts imports this function instead of keeping its own
 * callback-style copy with divergent env-read semantics (module-load capture
 * vs per-call read) and divergent error codes (401 vs 500).
 *
 * Policy: fail-closed whenever QTRUST_API_KEYS is configured OR the process
 * has not explicitly opted into local development with QTRUST_LOCAL_DEV=1.
 * That explicit local mode with no key management stays open so the
 * scanner/GPU demo flows work out of the box. With keys configured, a static
 * match wins; otherwise the credential is tried as a minted operator session
 * token (validateSession) before the 401.
 */
export async function requireApiKey(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<unknown> {
  const localDev = isExplicitLocalDevelopment();
  const validKeys = configuredApiKeys();
  const providedHeader = request.headers['x-api-key'];
  const providedKey =
    typeof providedHeader === 'string' && providedHeader.length > 0
      ? providedHeader
      : null;

  if (!validKeys.length) {
    // Tenant API keys live in the tenant store rather than QTRUST_API_KEYS, so
    // they still authenticate when no static keys are configured — including
    // production, where the static-key-only gate below fails closed.
    if (providedKey !== null) {
      const tenant = resolveTenantKey(providedKey);
      if (tenant.kind === 'ok') {
        request.operatorAuth = tenant.auth;
        return undefined;
      }
      if (tenant.kind === 'revoked') {
        return reply.code(401).send({ error: 'API key has been revoked' });
      }
      if (tenant.kind === 'unknown-tenant-key') {
        return reply.code(401).send({ error: 'Invalid or missing API key' });
      }
    }
    if (localDev) {
      // Explicit local development with no key management: keep endpoints open.
      return undefined;
    }
    // Any strict deployment with no keys configured — refuse (fail-closed).
    return reply
      .code(401)
      .send({ error: 'API keys not configured — write routes disabled' });
  }

  if (providedKey === null) {
    return reply.code(401).send({ error: 'Invalid or missing API key' });
  }
  // Constant-time across all configured keys: always compare against every
  // key with safeEquals (hash + timingSafeEqual). Using Array.some would
  // short-circuit on first match and leak the matching index via timing.
  let matchedKey: ConfiguredKey | null = null;
  for (const k of validKeys) {
    if (safeEquals(k.key, providedKey)) matchedKey = k;
  }
  if (matchedKey === null) {
    // Not a configured static key — try a customer-minted tenant API key
    // (HMAC digest lookup in TenantStore, org-scoped, revocation enforced).
    const tenant = resolveTenantKey(providedKey);
    if (tenant.kind === 'ok') {
      request.operatorAuth = tenant.auth;
      return undefined;
    }
    if (tenant.kind === 'revoked') {
      return reply.code(401).send({ error: 'API key has been revoked' });
    }
    if (tenant.kind === 'unknown-tenant-key') {
      return reply.code(401).send({ error: 'Invalid or missing API key' });
    }
    // Accept a minted operator session token instead. Lookup is by
    // sha256(token), so probing with garbage costs one hash plus one store
    // miss, and a hit slides the session's expiry window forward
    // (sliding-window semantics live in operator-sessions.ts).
    const session = await validateSession(providedKey);
    if (session && (await sessionIssuerStillValid(session))) {
      request.operatorAuth = {
        type: 'session',
        keyFingerprint: session.keyFingerprint,
        ...(session.org ? { org: session.org } : {}),
      };
      return undefined;
    }
    if (session) {
      // Issuer key rotated/removed (QT-10): the session is dead — clean it
      // up so it cannot resurrect if the same key value is reconfigured.
      await revokeSession(providedKey).catch(() => false);
    }
    return reply.code(401).send({ error: 'Invalid or missing API key' });
  }
  request.operatorAuth = {
    type: 'static',
    keyFingerprint: keyFingerprint(matchedKey.key),
    ...(matchedKey.org ? { org: matchedKey.org } : {}),
  };
  return undefined;
}

/**
 * Static-key-only variant of requireApiKey for the session-minting route.
 * Identical env semantics (open without keys only under explicit local
 * development; fail-closed 401 otherwise) with one deliberate difference: a
 * valid SESSION token is
 * rejected with a distinct 401 instead of being accepted. If a stolen token
 * could call POST /v1/auth/session it could silently renew itself forever
 * and revocation would never catch up — only a real static key may mint.
 */
export async function requireStaticApiKey(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<unknown> {
  const localDev = isExplicitLocalDevelopment();
  const validKeys = configuredApiKeys();

  if (!validKeys.length) {
    if (localDev) {
      // Same local-mode behaviour as requireApiKey: explicit local dev with
      // no key management configured keeps endpoints open.
      return undefined;
    }
    return reply
      .code(401)
      .send({ error: 'API keys not configured — write routes disabled' });
  }

  const providedKey = request.headers['x-api-key'];
  if (typeof providedKey !== 'string') {
    return reply.code(401).send({ error: 'Invalid or missing API key' });
  }
  // Same no-short-circuit loop as requireApiKey: safeEquals runs against
  // every configured key so the timing profile is identical.
  let matchedKey: ConfiguredKey | null = null;
  for (const k of validKeys) {
    if (safeEquals(k.key, providedKey)) matchedKey = k;
  }
  if (matchedKey === null) {
    // Distinguish "this is a session token" from "this is garbage" so the
    // operator sees WHY the mint failed instead of a generic 401.
    const session = await validateSession(providedKey);
    if (session && (await sessionIssuerStillValid(session))) {
      return reply.code(401).send({
        error: 'Session tokens cannot mint sessions — authenticate with a static API key',
      });
    }
    return reply.code(401).send({ error: 'Invalid or missing API key' });
  }
  request.operatorAuth = {
    type: 'static',
    keyFingerprint: keyFingerprint(matchedKey.key),
    ...(matchedKey.org ? { org: matchedKey.org } : {}),
  };
  return undefined;
}

/**
 * preHandler for routes that act with the operator's own identity rather
 * than for a named organisation (the /v1/write/* relayer routes). It must
 * run after requireApiKey, which resolves the credential; a tenant key is
 * refused with 403 operator_only.
 *
 * D-13: superseded for /v1/write/* by requireOrgScopedWrite, which lets an
 * org-scoped credential (tenant API key or enterprise JWT) use the route
 * when it names its own organisation via body.orgDid. This operator-only
 * guard remains available for routes with no organisation to scope against.
 */
export async function requireOperatorKey(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<unknown> {
  const denied = operatorOnlyViolation(request.operatorAuth);
  if (denied) return reply.code(403).send({ error: denied, code: 'operator_only' });
  return undefined;
}

/**
 * Credential gate accepting either an API key (delegates to requireApiKey,
 * preserving its dev-open / prod fail-closed semantics) or an enterprise
 * Bearer JWT (D-13 programmatic access). A JWT resolves to an org-scoped
 * tenant credential bound to `did:qtrust:org:<orgId>` so downstream scope
 * checks treat API keys and JWTs identically.
 */
export async function requireApiKeyOrEnterprise(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<unknown> {
  const apiKey = request.headers['x-api-key'];
  if (typeof apiKey === 'string' && apiKey.length > 0) {
    return requireApiKey(request, reply);
  }
  const authorization = request.headers.authorization;
  if (typeof authorization === 'string' && authorization.startsWith('Bearer ')) {
    const claims = await verifyAccessTokenShared(authorization.slice('Bearer '.length).trim());
    if (!claims) {
      // A member removal revokes their refresh family as well as the
      // membership. Preserve the QT-52 membership_revoked error contract when
      // the signed token's membership is gone, while generic revoked families
      // with a live membership remain a generic 401 below.
      const signed = verifyAccessTokenIgnoringFamilyRevocation(
        authorization.slice('Bearer '.length).trim(),
      );
      if (signed && !revalidatedEnterpriseUser(signed)) {
        return reply.code(401).send({
          error: 'Membership is no longer active for this organisation',
          code: 'membership_revoked',
        });
      }
    }
    if (claims) {
      // QT-52: this is the second JWT entry point. Without the same
      // revalidation applied by requireEnterpriseAuth, a removed member's
      // still-valid token would keep authenticating through the mixed gate.
      let user;
      try {
        user = await revalidatedEnterpriseUserAuthoritative(claims);
      } catch (err) {
        // QT-86: keep authority outages distinct from revoked membership,
        // matching requireEnterpriseAuth.
        request.log.error({ err }, 'Enterprise membership authority lookup failed');
        return reply.code(503).send({
          error: 'Enterprise account state is temporarily unavailable',
          code: 'enterprise_authority_unavailable',
        });
      }
      if (!user) {
        return reply.code(401).send({
          error: 'Membership is no longer active for this organisation',
          code: 'membership_revoked',
        });
      }
      request.enterpriseUser = user;
      request.operatorAuth = {
        type: 'tenant',
        keyFingerprint: keyFingerprint(`${user.sub}:${user.orgId}`),
        org: { kind: 'did', did: `did:qtrust:org:${user.orgId}` },
        scopes: ['enterprise-jwt'],
      };
      return undefined;
    }
  }
  return reply.code(401).send({ error: 'Invalid or missing API key or enterprise token' });
}

/** Organisation named by a request body (`orgDid` preferred, `org` accepted). */
function bodyOrgBinding(body: unknown): OrgBinding | null {
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  const raw = typeof record.orgDid === 'string' ? record.orgDid : typeof record.org === 'string' ? record.org : null;
  return raw ? parseOrgBinding(raw) : null;
}

/**
 * D-13 scope guard for /v1/write/*: unbound operator credentials pass
 * (legacy behaviour, no org needed). An org-scoped credential (tenant API
 * key or enterprise JWT) must name its own organisation in body.orgDid —
 * missing/unparseable is 403 org_scope_required, another org's is
 * 403 org_scope_mismatch. Routes act with the operator's relayer identity
 * on-chain, so the org binding is the only thing tying the action to the
 * caller's tenant.
 */
export async function requireOrgScopedWrite(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<unknown> {
  const actor = request.operatorAuth;
  if (!actor?.org) return undefined;
  const binding = bodyOrgBinding(request.body);
  if (!binding) {
    return reply.code(403).send({
      error: 'orgDid (0x address or DID) is required for org-scoped write routes',
      code: 'org_scope_required',
    });
  }
  const denied = orgScopeViolation(
    actor,
    binding.kind === 'address' ? { address: binding.address } : { did: binding.did },
  );
  if (denied) return reply.code(403).send({ error: denied, code: 'org_scope_mismatch' });
  return undefined;
}

/**
 * D-13 scope guard for /v1/relay/*: the recovered EIP-712 signer and its
 * on-chain role are the authorisation (checked in the relay service), so an
 * org-scoped credential needs no orgDid. When the body does declare one
 * (CBOM/migration), it must match the credential's organisation.
 */
export async function requireOptionalOrgScope(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<unknown> {
  const actor = request.operatorAuth;
  if (!actor?.org) return undefined;
  const binding = bodyOrgBinding(request.body);
  if (!binding) return undefined;
  const denied = orgScopeViolation(
    actor,
    binding.kind === 'address' ? { address: binding.address } : { did: binding.did },
  );
  if (denied) return reply.code(403).send({ error: denied, code: 'org_scope_mismatch' });
  return undefined;
}

// Audit I-4: unused validateTarget/requestLogger/securityHeaders helpers
// were deleted — their functionality lives in scanner.ts validation and in
// the helmet plugin.

export function gracefulShutdown(
  server: FastifyInstance,
  signal: string,
  cleanup?: () => Promise<void>,
  options: { timeoutMs?: number } = {},
): () => Promise<void> {
  let shuttingDown = false;
  const handler = async () => {
    if (shuttingDown) {
      // QT-78: a repeated signal must not re-enter shutdown (or run cleanup twice).
      server.log.warn({ signal }, 'Shutdown already in progress; ignoring repeated signal');
      return;
    }
    shuttingDown = true;
    server.log.info({ signal }, 'Received signal, shutting down gracefully');
    const raw = Number(process.env.QTRUST_SHUTDOWN_TIMEOUT_MS);
    const timeoutMs =
      options.timeoutMs ?? (Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 10_000);
    const timer = setTimeout(() => {
      server.log.error('Graceful shutdown timed out; forcing exit');
      process.exit(1);
    }, timeoutMs);
    timer.unref?.();
    try {
      // QT-78: stop accepting connections and let in-flight requests finish
      // FIRST; only then release pools/clients that those requests (and the
      // onClose tenant flush) still use.
      await server.close();
      if (cleanup) {
        await cleanup();
      }
      clearTimeout(timer);
      server.log.info('Server closed successfully');
      process.exit(0);
    } catch (err) {
      clearTimeout(timer);
      server.log.error(err, 'Error during shutdown');
      process.exit(1);
    }
  };

  process.on('SIGTERM', handler);
  process.on('SIGINT', handler);
  return handler;
}
