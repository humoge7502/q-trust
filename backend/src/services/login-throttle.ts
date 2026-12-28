/**
 * QT-87: per-account login failure backoff and bounded in-flight verification.
 *
 * The key is the normalized email exactly as tenantStore.getUserByEmail keys
 * it. Failures are recorded for unknown accounts too, and admission runs
 * before password verification, so a locked-out unknown account behaves the
 * same as a locked-out existing account and the state does not reveal
 * membership.
 *
 * Admission is synchronous and atomic within one Node process: each request
 * must reserve an in-flight slot before it starts the async password KDF, and
 * the route releases that slot in a finally block. This prevents a concurrent
 * burst from all passing the precheck before the first failure is recorded.
 * At most MAX_IN_FLIGHT_LOGIN_ATTEMPTS verifications run concurrently for one
 * account; excess requests get the same 429 response for known and unknown
 * accounts.
 *
 * State is in-memory per process; the global IP rate limit still applies in
 * front of it. Multi-replica deployments do not share this map: each replica
 * enforces its own per-account counter, so a cluster-wide account lockout would
 * require a shared store such as Redis or Postgres. The map is bounded so a
 * flood of distinct emails cannot grow process memory without limit. At map
 * saturation, if every tracked account has an in-flight verification, new
 * accounts are rejected until an entry is released; existing accounts may
 * continue while their own in-flight slots remain below the per-account cap.
 */

interface FailureEntry {
  failures: number;
  firstFailureAt: number;
  lockedUntil: number;
  inFlightTokens: Set<number>;
}

/** A failure streak is forgotten after this long without a new failure. */
const WINDOW_MS = 15 * 60_000;
/** The Nth consecutive failure locks the account until the lock expires. */
const MAX_FAILURES = 5;
const BASE_LOCKOUT_MS = 60_000;
const MAX_LOCKOUT_MS = 15 * 60_000;
/** Upper bound on concurrent password verifications for one account. */
export const MAX_IN_FLIGHT_LOGIN_ATTEMPTS = 4;
/** Upper bound on the number of tracked accounts (including in-flight ones). */
export const MAX_TRACKED_LOGIN_ACCOUNTS = 10_000;

const failuresByEmail = new Map<string, FailureEntry>();
let nextToken = 1;

export interface LoginThrottleState {
  throttled: boolean;
  /** Seconds until the current lock ends; 0 when not throttled. */
  retryAfterSeconds: number;
}

export interface LoginAttemptAdmission {
  admitted: boolean;
  /** Opaque slot token; pass it to finishLoginAttempt in a finally block. */
  token: number;
  retryAfterSeconds: number;
}

function loginKey(email: string): string {
  return email.trim().toLowerCase();
}

function removeIfIdle(key: string, entry: FailureEntry): void {
  if (entry.failures === 0 && entry.inFlightTokens.size === 0) {
    failuresByEmail.delete(key);
  }
}

function makeRoomForEntry(): boolean {
  if (failuresByEmail.size < MAX_TRACKED_LOGIN_ACCOUNTS) return true;
  for (const [key, entry] of failuresByEmail) {
    // Never evict an entry while an async verification may still account for
    // its outcome; those entries are transient and bounded by live requests.
    if (entry.inFlightTokens.size === 0) {
      failuresByEmail.delete(key);
      return true;
    }
  }
  return false;
}

function newEntry(): FailureEntry {
  return { failures: 0, firstFailureAt: 0, lockedUntil: 0, inFlightTokens: new Set() };
}

/** QT-87: check whether this account (known or unknown) is locked out. */
export function loginThrottleState(email: string, now = Date.now()): LoginThrottleState {
  const key = loginKey(email);
  const entry = failuresByEmail.get(key);
  if (!entry) return { throttled: false, retryAfterSeconds: 0 };
  if (entry.lockedUntil > now) {
    return {
      throttled: true,
      retryAfterSeconds: Math.max(1, Math.ceil((entry.lockedUntil - now) / 1000)),
    };
  }
  if (entry.failures > 0 && now - entry.firstFailureAt > WINDOW_MS) {
    entry.failures = 0;
    entry.firstFailureAt = 0;
    entry.lockedUntil = 0;
    removeIfIdle(key, entry);
  }
  return { throttled: false, retryAfterSeconds: 0 };
}

/**
 * QT-87: atomically reserve an in-flight verification slot for this account.
 * Callers must pair every admitted token with finishLoginAttempt.
 */
export function beginLoginAttempt(email: string, now = Date.now()): LoginAttemptAdmission {
  const key = loginKey(email);
  const state = loginThrottleState(email, now);
  if (state.throttled) {
    return { admitted: false, token: 0, retryAfterSeconds: state.retryAfterSeconds };
  }

  let entry = failuresByEmail.get(key);
  if (!entry) {
    // At capacity with every entry in-flight, do not allocate another map
    // entry or start another KDF: reject until a slot is released.
    if (!makeRoomForEntry()) {
      return { admitted: false, token: 0, retryAfterSeconds: 1 };
    }
    entry = newEntry();
  }
  if (entry.inFlightTokens.size >= MAX_IN_FLIGHT_LOGIN_ATTEMPTS) {
    return { admitted: false, token: 0, retryAfterSeconds: 1 };
  }

  // Move to the most-recent position so eviction drops the stalest account.
  failuresByEmail.delete(key);
  failuresByEmail.set(key, entry);
  const token = nextToken;
  nextToken += 1;
  entry.inFlightTokens.add(token);
  return { admitted: true, token, retryAfterSeconds: 0 };
}

/** QT-87: release an in-flight verification slot after success or failure. */
export function finishLoginAttempt(email: string, token: number): void {
  const key = loginKey(email);
  const entry = failuresByEmail.get(key);
  if (!entry) return;
  entry.inFlightTokens.delete(token);
  removeIfIdle(key, entry);
}

/**
 * QT-87: record one failed login. Returns the resulting lock state; the failed
 * request itself is still answered as invalid credentials, and the next request
 * is the one rejected with 429.
 */
export function recordLoginFailure(email: string, now = Date.now()): LoginThrottleState {
  const key = loginKey(email);
  let entry = failuresByEmail.get(key);
  if (!entry) {
    if (!makeRoomForEntry()) {
      // The route only records failures for an admitted attempt, which owns a
      // map entry. Keep this direct-call path bounded as well.
      return { throttled: true, retryAfterSeconds: 1 };
    }
    entry = newEntry();
  }
  if (entry.failures > 0 && now - entry.firstFailureAt > WINDOW_MS) {
    entry.failures = 0;
    entry.lockedUntil = 0;
  }
  if (entry.failures === 0) {
    entry.firstFailureAt = now;
  }
  entry.failures += 1;
  if (entry.failures >= MAX_FAILURES) {
    const over = entry.failures - MAX_FAILURES;
    const growth = 2 ** Math.min(over, 10);
    entry.lockedUntil = now + Math.min(BASE_LOCKOUT_MS * growth, MAX_LOCKOUT_MS);
  }
  // Move to the most-recent position so eviction drops the stalest account.
  failuresByEmail.delete(key);
  failuresByEmail.set(key, entry);
  return loginThrottleState(email, now);
}

/** QT-87: a successful login clears the account's failure streak. */
export function recordLoginSuccess(email: string): void {
  const key = loginKey(email);
  const entry = failuresByEmail.get(key);
  if (!entry) return;
  entry.failures = 0;
  entry.firstFailureAt = 0;
  entry.lockedUntil = 0;
  removeIfIdle(key, entry);
}

/** Number of tracked accounts; exposed for the bounded-memory regression test. */
export function loginThrottleEntryCount(): number {
  return failuresByEmail.size;
}

/** Test-only reset; never called by application code. */
export function resetLoginThrottleForTests(): void {
  failuresByEmail.clear();
}
