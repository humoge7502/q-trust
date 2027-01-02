#!/usr/bin/env node
/**
 * Backend lint gate with an explicit legacy-warning ratchet.
 *
 * Type-aware ESLint warnings are real debt, not a type-safety pass. This
 * wrapper fails on any ESLint error and on any increase in warning count
 * (overall or for an individual rule) relative to
 * `eslint-warnings-baseline.json`. Cleanup can lower the baseline:
 *
 *   npm run lint
 *   npm run lint:update-baseline
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { compareWarningBaseline, summarizeLintResults } from "./lint-warnings.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const baselinePath = path.join(root, "eslint-warnings-baseline.json");
const update = process.argv.includes("--update");
const eslint = new ESLint({ cwd: root });
const results = await eslint.lintFiles(["src", "tests"]);
const summary = summarizeLintResults(results);
const formatter = await eslint.loadFormatter("stylish");
const formatted = await formatter.format(results);
if (formatted) process.stdout.write(formatted);

if (summary.errors > 0) {
  console.error(`eslint-warnings: FAIL — ${summary.errors} ESLint error(s).`);
  process.exitCode = 1;
} else if (update) {
  const existingBaseline = fs.existsSync(baselinePath)
    ? JSON.parse(fs.readFileSync(baselinePath, "utf8"))
    : null;
  const comparison = existingBaseline ? compareWarningBaseline(summary, existingBaseline) : null;
  if (comparison && !comparison.ok) {
    console.error(
      `eslint-warnings: FAIL — refusing to raise the tracked warning baseline (${existingBaseline.total} -> ${summary.warnings}).`,
    );
    for (const regression of comparison.regressions) {
      console.error(`  ${regression.rule}: ${regression.allowed} allowed, ${regression.actual} found`);
    }
    console.error("Fix the new warning(s) instead; the baseline may only be lowered after cleanup.");
    process.exitCode = 1;
  } else {
    const baseline = {
      total: summary.warnings,
      updatedAt: new Date().toISOString(),
      byRule: summary.byRule,
    };
    fs.writeFileSync(baselinePath, JSON.stringify(baseline, null, 2) + "\n", "utf8");
    console.log(`eslint-warnings: baseline written = ${summary.warnings} warnings (errors are never baselined).`);
  }
} else if (!fs.existsSync(baselinePath)) {
  console.error(
    "eslint-warnings: FAIL — eslint-warnings-baseline.json is missing. " +
      "Run `npm run lint:update-baseline` to create it.",
  );
  process.exitCode = 1;
} else {
  const baseline = JSON.parse(fs.readFileSync(baselinePath, "utf8"));
  const comparison = compareWarningBaseline(summary, baseline);
  if (!comparison.ok) {
    console.error(
      `eslint-warnings: FAIL — warnings grew beyond the tracked baseline (${baseline.total} -> ${summary.warnings}).`,
    );
    for (const regression of comparison.regressions) {
      console.error(`  ${regression.rule}: ${regression.allowed} allowed, ${regression.actual} found`);
    }
    console.error(
      "Fix the new warning(s). If a cleanup lowered legacy debt, run " +
        "`npm run lint:update-baseline` and commit the lower baseline. " +
        "Warnings are tracked debt, not proof of type safety.",
    );
    process.exitCode = 1;
  } else {
    console.log(
      `eslint-warnings: OK — ${summary.warnings} warnings (baseline ${baseline.total}), ` +
        "0 errors; warnings are tracked legacy debt, not proof of type safety.",
    );
    for (const improvement of comparison.improvements) {
      console.log(`  improved ${improvement.rule}: ${improvement.allowed} -> ${improvement.actual}`);
    }
  }
}
