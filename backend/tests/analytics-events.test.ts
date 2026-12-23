import { describe, expect, it } from "vitest";
import {
  sanitizeAnalyticsProps,
  trackAnalytics,
  type AnalyticsEvent,
} from "../src/services/analytics.js";

describe("launch analytics events (§3)", () => {
  it("keeps only allowlisted scalar properties and drops emails/code/secrets", () => {
    const safe = sanitizeAnalyticsProps("login_succeeded", {
      role: "owner",
      email: "victim@example.com",
      password: "hunter2",
      code: "crypto.createCipher",
      nested: { secret: true },
      array: ["a", "b"],
    });
    expect(safe).toEqual({ role: "owner" });
  });

  it("length-caps strings and ignores non-finite numbers", () => {
    const safe = sanitizeAnalyticsProps("readiness_report_generated", {
      asset_count: 12,
      readiness_bucket: "A".repeat(500),
      horizon_years: Number.NaN,
    });
    expect(safe.asset_count).toBe(12);
    expect(String(safe.readiness_bucket).length).toBe(120);
    expect(safe).not.toHaveProperty("horizon_years");
  });

  it("emits a single structured analytics log line with the event name", () => {
    const lines: Array<{ obj: Record<string, unknown>; msg: string }> = [];
    trackAnalytics(
      { info: (obj, msg) => lines.push({ obj, msg }) },
      "quota_exceeded",
      { resource: "scans", plan_tier: "free", email: "leak@example.com" },
    );
    expect(lines).toHaveLength(1);
    expect(lines[0].msg).toBe("analytics.event");
    expect(lines[0].obj).toEqual({
      analytics: { event: "quota_exceeded", resource: "scans", plan_tier: "free" },
    });
  });

  it("is a no-op without a logger and supports every declared event", () => {
    expect(() => trackAnalytics(undefined, "workspace_created", { plan_tier: "free" })).not.toThrow();
    const events: AnalyticsEvent[] = [
      "signup_started",
      "workspace_created",
      "login_succeeded",
      "login_failed",
      "dependency_scan_completed",
      "readiness_report_generated",
      "migration_plan_exported",
      "ai_assist_requested",
      "checkout_started",
      "checkout_pending",
      "subscription_activated",
      "audit_chain_verified",
      "kms_sign_verified",
      "quota_exceeded",
    ];
    for (const event of events) {
      const emitted: unknown[] = [];
      trackAnalytics({ info: (obj) => emitted.push(obj) }, event, {});
      expect(emitted, event).toHaveLength(1);
    }
  });
});
