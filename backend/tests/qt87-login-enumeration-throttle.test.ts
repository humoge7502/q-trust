import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  beginLoginAttempt,
  finishLoginAttempt,
  loginThrottleEntryCount,
  loginThrottleState,
  MAX_IN_FLIGHT_LOGIN_ATTEMPTS,
  MAX_TRACKED_LOGIN_ACCOUNTS,
  recordLoginFailure,
  resetLoginThrottleForTests,
} from "../src/services/login-throttle.js";

// The server module starts a standalone listener on import unless this is set.
// Route-level IP limits are disabled so these tests isolate the per-account
// throttle (each request below also uses its own remoteAddress).
process.env.QTRUST_STANDALONE = "0";
process.env.QTRUST_RATE_LIMIT_MAX = "0";

describe("QT-87 login enumeration and per-account throttling", () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    const { buildServer } = await import("../src/server.js");
    app = await buildServer({ logger: false });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    resetLoginThrottleForTests();
  });

  let ipCounter = 0;
  function login(email: string, password: string) {
    ipCounter += 1;
    return app.inject({
      method: "POST",
      url: "/v1/enterprise/auth/login",
      remoteAddress: `198.51.100.${20 + (ipCounter % 200)}`,
      payload: { email, password },
    });
  }

  async function onboard() {
    const uniq = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const email = `qt87-${uniq}@login.example`;
    const password = "StrongPassword2026!";
    const res = await app.inject({
      method: "POST",
      url: "/v1/billing/onboard",
      payload: {
        organizationName: `Qt87-${uniq}`,
        ownerEmail: email,
        ownerName: "Owner",
        password,
        initialProjectName: "Login",
      },
    });
    expect(res.statusCode).toBe(201);
    return { email, password };
  }

  it("answers unknown and known accounts with an identical 401 body", async () => {
    const { email } = await onboard();
    const unknown = await login(`nobody-${Date.now()}@login.example`, "wrong-password");
    const known = await login(email, "wrong-password");
    expect(unknown.statusCode).toBe(401);
    expect(known.statusCode).toBe(401);
    expect(unknown.json()).toEqual(known.json());
    expect(known.json()).toEqual({ error: "Invalid email or password" });
  });

  it("locks out an unknown and a known account identically after repeated failures", async () => {
    const known = await onboard();
    const other = await onboard();
    const unknownEmail = `ghost-${Date.now()}@login.example`;

    for (let i = 0; i < 5; i++) {
      expect((await login(unknownEmail, "wrong-password")).statusCode).toBe(401);
    }
    const lockedUnknown = await login(unknownEmail, "wrong-password");
    expect(lockedUnknown.statusCode).toBe(429);
    expect(Number(lockedUnknown.headers["retry-after"])).toBeGreaterThan(0);
    expect(lockedUnknown.json()).toEqual({ error: "Too many failed login attempts. Try again later." });

    // The lockout is per account: another account still logs in normally.
    expect((await login(other.email, other.password)).statusCode).toBe(200);

    for (let i = 0; i < 5; i++) {
      expect((await login(known.email, "wrong-password")).statusCode).toBe(401);
    }
    // Even the correct password is rejected while the account is locked.
    const lockedKnown = await login(known.email, known.password);
    expect(lockedKnown.statusCode).toBe(429);
    expect(lockedKnown.json()).toEqual(lockedUnknown.json());
  });

  it("clears the failure streak after a successful login", async () => {
    const { email, password } = await onboard();
    for (let i = 0; i < 4; i++) {
      expect((await login(email, "wrong-password")).statusCode).toBe(401);
    }
    expect((await login(email, password)).statusCode).toBe(200);
    for (let i = 0; i < 4; i++) {
      expect((await login(email, "wrong-password")).statusCode).toBe(401);
    }
    expect((await login(email, password)).statusCode).toBe(200);
  });

  it("atomically bounds concurrent verification slots per account", () => {
    resetLoginThrottleForTests();
    const now = 1_000_000;
    const attempts = Array.from({ length: MAX_IN_FLIGHT_LOGIN_ATTEMPTS + 3 }, () =>
      beginLoginAttempt("race@login.example", now),
    );
    const admitted = attempts.filter((attempt) => attempt.admitted);
    const rejected = attempts.filter((attempt) => !attempt.admitted);
    expect(admitted).toHaveLength(MAX_IN_FLIGHT_LOGIN_ATTEMPTS);
    expect(rejected.length).toBeGreaterThan(0);
    expect(rejected.every((attempt) => attempt.retryAfterSeconds > 0)).toBe(true);

    for (const attempt of admitted) {
      finishLoginAttempt("race@login.example", attempt.token);
    }
    expect(loginThrottleEntryCount()).toBe(0);
    expect(beginLoginAttempt("race@login.example", now).admitted).toBe(true);
  });

  it("throttles concurrent attempts for known and unknown accounts identically", async () => {
    const known = await onboard();
    const unknown = `concurrent-${Date.now()}@login.example`;

    async function burst(email: string) {
      const results = await Promise.all(
        Array.from({ length: 12 }, () => login(email, "wrong-password")),
      );
      const statuses = results.map((result) => result.statusCode);
      expect(statuses.every((status) => status === 401 || status === 429)).toBe(true);
      expect(statuses.filter((status) => status === 401).length).toBeLessThanOrEqual(
        MAX_IN_FLIGHT_LOGIN_ATTEMPTS,
      );
      expect(statuses.filter((status) => status === 429).length).toBeGreaterThan(0);
      const throttled = results.find((result) => result.statusCode === 429);
      expect(throttled?.json()).toEqual({
        error: "Too many failed login attempts. Try again later.",
      });
      expect(Number(throttled?.headers["retry-after"])).toBeGreaterThan(0);
    }

    await burst(known.email);
    await burst(unknown);
  });

  it("backs off exponentially, expires the lock, and forgets stale streaks", () => {
    resetLoginThrottleForTests();
    const t0 = 1_000_000;
    for (let i = 0; i < 4; i++) {
      expect(recordLoginFailure("user@login.example", t0).throttled).toBe(false);
    }
    const fifth = recordLoginFailure("user@login.example", t0);
    expect(fifth.throttled).toBe(true);
    expect(fifth.retryAfterSeconds).toBe(60);
    expect(loginThrottleState("USER@login.example", t0 + 59_000).throttled).toBe(true);
    expect(loginThrottleState("user@login.example", t0 + 60_000).throttled).toBe(false);

    // The next failure after expiry doubles the lockout.
    const sixth = recordLoginFailure("user@login.example", t0 + 60_000);
    expect(sixth.throttled).toBe(true);
    expect(sixth.retryAfterSeconds).toBe(120);

    // A streak older than the window is forgotten.
    expect(loginThrottleState("user@login.example", t0 + 16 * 60_000).throttled).toBe(false);
    expect(loginThrottleState("user@login.example", t0 + 16 * 60_000).throttled).toBe(false);
  });

  it("bounds the number of tracked accounts", () => {
    resetLoginThrottleForTests();
    for (let i = 0; i < 10_050; i++) {
      recordLoginFailure(`user-${i}@bound.example`, 1_000_000);
    }
    expect(loginThrottleEntryCount()).toBeLessThanOrEqual(MAX_TRACKED_LOGIN_ACCOUNTS);
  });

  it("rejects new accounts when every tracked entry has an in-flight verification", () => {
    resetLoginThrottleForTests();
    const now = 1_000_000;
    const tokens: Array<{ email: string; token: number }> = [];
    for (let i = 0; i < MAX_TRACKED_LOGIN_ACCOUNTS; i++) {
      const email = `active-${i}@capacity.example`;
      const attempt = beginLoginAttempt(email, now);
      expect(attempt.admitted).toBe(true);
      tokens.push({ email, token: attempt.token });
    }
    expect(loginThrottleEntryCount()).toBe(MAX_TRACKED_LOGIN_ACCOUNTS);

    const overflow = beginLoginAttempt("overflow@capacity.example", now);
    expect(overflow.admitted).toBe(false);
    expect(overflow.token).toBe(0);
    expect(overflow.retryAfterSeconds).toBeGreaterThan(0);
    expect(loginThrottleEntryCount()).toBe(MAX_TRACKED_LOGIN_ACCOUNTS);

    // Existing accounts stay bounded by the per-account in-flight limit and
    // never grow the map while the global capacity is full.
    const existing = beginLoginAttempt(tokens[0].email, now);
    expect(existing.admitted).toBe(true);
    expect(loginThrottleEntryCount()).toBe(MAX_TRACKED_LOGIN_ACCOUNTS);
    finishLoginAttempt(tokens[0].email, existing.token);
    finishLoginAttempt(tokens[0].email, tokens[0].token);
    expect(loginThrottleEntryCount()).toBe(MAX_TRACKED_LOGIN_ACCOUNTS - 1);

    const admittedAfterRelease = beginLoginAttempt("overflow@capacity.example", now);
    expect(admittedAfterRelease.admitted).toBe(true);
    expect(loginThrottleEntryCount()).toBe(MAX_TRACKED_LOGIN_ACCOUNTS);
    finishLoginAttempt("overflow@capacity.example", admittedAfterRelease.token);
  });
});
