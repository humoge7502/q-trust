/**
 * Rate-limit configuration for the backend process.
 *
 * The global limit is not a knob that should silently disappear in production:
 * `QTRUST_RATE_LIMIT_MAX=0` disables abuse protection entirely and is only
 * honoured outside production (the test suite uses it for isolated fixtures).
 * Malformed or out-of-range values fail startup rather than falling through a
 * `Number(x) || 120` path with an unintended limit.
 */
export const DEFAULT_RATE_LIMIT_MAX = 120;
export const MAX_RATE_LIMIT_MAX = 1_000_000;

export function resolveRateLimitMax(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.QTRUST_RATE_LIMIT_MAX?.trim();
  if (raw === undefined || raw === "") return DEFAULT_RATE_LIMIT_MAX;
  if (!/^\d+$/.test(raw)) {
    throw new Error("QTRUST_RATE_LIMIT_MAX must be a non-negative integer");
  }
  const max = Number(raw);
  if (!Number.isSafeInteger(max) || max > MAX_RATE_LIMIT_MAX) {
    throw new Error(`QTRUST_RATE_LIMIT_MAX must be between 0 and ${MAX_RATE_LIMIT_MAX}`);
  }
  if (max === 0 && env.NODE_ENV === "production") {
    throw new Error(
      "QTRUST_RATE_LIMIT_MAX=0 disables abuse protection and is refused in production",
    );
  }
  return max;
}
