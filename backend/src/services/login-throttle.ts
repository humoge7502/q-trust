/**
 * QT-87: per-account login failure backoff.
 *
 * The key is the normalized email exactly as tenantStore.getUserByEmail keys
 * it. Failures are recorded for unknown accounts too, and the throttle check
 * runs before password verification, so a locked-out unknown account behaves
 * the same as a locked-out existing account and the state does not reveal
 * membership.
 *
 * State is in-memory per process; the global IP rate limit still applies in
 * front of it, and this layer is what makes credential stuffing from rotating
 * IPs slow down for a single account. The map is bounded so a flood of distinct
 * emails cannot grow process memory without limit.
 */

interface FailureEntry {
  failures: number;
  firstFailureAt: number;
  lockedUntil: number;
}

/** A failure streak is forgotten after this long without a new failure. */
const WINDOW_MS = 15 * 60_000;
/** The Nth consecutive failure locks the account until the lock expires. */
const MAX_FAILURES = 5;
const BASE_LOCKOUT_MS = 60_000;
const MAX_LOCKOUT_MS = 15 * 60_000;
const MAX_ENTRIES = 10_000;

const failuresByEmail = new Map<string, FailureEntry>();

export interface LoginThrottleState {
  throttled: boolean;
  /** Seconds until the current lock ends; 0 when not throttled. */
  retryAfterSeconds: number;
}

function loginKey(email: string): string {
  return email.trim().toLowerCase();
}

function evictOldest(): void {
  if (failuresByEmail.size < MAX_ENTRIES) return;
  const oldest = failuresByEmail.keys().next().value;
  if (oldest !== undefined) failuresByEmail.delete(oldest);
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
  if (now - entry.firstFailureAt > WINDOW_MS) {
    failuresByEmail.delete(key);
  }
  return { throttled: false, retryAfterSeconds: 0 };
}

/**
 * QT-87: record one failed login. Returns the resulting lock state; the failed
 * request itself is still answered as invalid credentials, and the next request
 * is the one rejected with 429.
 */
export function recordLoginFailure(email: string, now = Date.now()): LoginThrottleState {
  const key = loginKey(email);
  let entry = failuresByEmail.get(key);
  if (!entry || now - entry.firstFailureAt > WINDOW_MS) {
    evictOldest();
    entry = { failures: 0, firstFailureAt: now, lockedUntil: 0 };
  } else {
    // Move to the most-recent position so eviction drops the stalest account.
    failuresByEmail.delete(key);
  }
  entry.failures += 1;
  if (entry.failures >= MAX_FAILURES) {
    const over = entry.failures - MAX_FAILURES;
    const growth = 2 ** Math.min(over, 10);
    entry.lockedUntil = now + Math.min(BASE_LOCKOUT_MS * growth, MAX_LOCKOUT_MS);
  }
  failuresByEmail.set(key, entry);
  return loginThrottleState(email, now);
}

/** QT-87: a successful login clears the account's failure streak. */
export function recordLoginSuccess(email: string): void {
  failuresByEmail.delete(loginKey(email));
}

/** Number of tracked accounts; exposed for the bounded-memory regression test. */
export function loginThrottleEntryCount(): number {
  return failuresByEmail.size;
}

/** Test-only reset; never called by application code. */
export function resetLoginThrottleForTests(): void {
  failuresByEmail.clear();
}
