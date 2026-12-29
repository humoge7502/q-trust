import { describe, expect, it } from "vitest";
import { compareWarningBaseline, summarizeLintResults } from "../scripts/lint-warnings.mjs";

describe("QT-93 ESLint warning ratchet", () => {
  it("counts errors and warnings by rule, never treating warnings as errors", () => {
    const summary = summarizeLintResults([
      {
        messages: [
          { severity: 1, ruleId: "@typescript-eslint/no-unsafe-assignment" },
          { severity: 1, ruleId: "@typescript-eslint/no-unsafe-assignment" },
          { severity: 2, ruleId: "@typescript-eslint/no-floating-promises" },
        ],
      },
    ]);
    expect(summary).toEqual({
      errors: 1,
      warnings: 2,
      byRule: { "@typescript-eslint/no-unsafe-assignment": 2 },
    });
  });

  it("passes exactly at the tracked baseline", () => {
    const comparison = compareWarningBaseline(
      { errors: 0, warnings: 2, byRule: { "legacy-rule": 2 } },
      { total: 2, byRule: { "legacy-rule": 2 } },
    );
    expect(comparison.ok).toBe(true);
    expect(comparison.regressions).toEqual([]);
  });

  it("fails when a legacy rule grows or a new warning rule appears", () => {
    const grown = compareWarningBaseline(
      { errors: 0, warnings: 3, byRule: { "legacy-rule": 3 } },
      { total: 2, byRule: { "legacy-rule": 2 } },
    );
    expect(grown.ok).toBe(false);
    expect(grown.regressions).toContainEqual({
      rule: "legacy-rule",
      actual: 3,
      allowed: 2,
    });

    const newRule = compareWarningBaseline(
      { errors: 0, warnings: 1, byRule: { "new-rule": 1 } },
      { total: 1, byRule: {} },
    );
    expect(newRule.ok).toBe(false);
    expect(newRule.regressions).toContainEqual({
      rule: "new-rule",
      actual: 1,
      allowed: 0,
    });
  });

  it("reports cleanup as an improvement and still fails on ESLint errors", () => {
    const improved = compareWarningBaseline(
      { errors: 0, warnings: 1, byRule: { "legacy-rule": 1 } },
      { total: 2, byRule: { "legacy-rule": 2 } },
    );
    expect(improved.ok).toBe(true);
    expect(improved.improvements.length).toBeGreaterThan(0);

    const error = compareWarningBaseline(
      { errors: 1, warnings: 0, byRule: {} },
      { total: 0, byRule: {} },
    );
    expect(error.ok).toBe(false);
  });
});
