/**
 * Pure helpers behind the backend ESLint warning ratchet. Keeping the counting
 * and comparison separate makes the baseline policy deterministic and testable
 * without spawning ESLint.
 */

export function summarizeLintResults(results) {
  let errors = 0;
  let warnings = 0;
  const counts = new Map();
  for (const result of results) {
    for (const message of result.messages ?? []) {
      if (message.severity === 2) {
        errors += 1;
      } else if (message.severity === 1) {
        warnings += 1;
        const rule = message.ruleId ?? "(fatal)";
        counts.set(rule, (counts.get(rule) ?? 0) + 1);
      }
    }
  }
  return {
    errors,
    warnings,
    byRule: Object.fromEntries([...counts.entries()].sort(([left], [right]) => left.localeCompare(right))),
  };
}

export function compareWarningBaseline(summary, baseline) {
  const regressions = [];
  const improvements = [];
  const rules = new Set([
    ...Object.keys(summary.byRule),
    ...Object.keys(baseline.byRule ?? {}),
  ]);
  for (const rule of [...rules].sort()) {
    const actual = summary.byRule[rule] ?? 0;
    const allowed = baseline.byRule?.[rule] ?? 0;
    if (actual > allowed) regressions.push({ rule, actual, allowed });
    else if (actual < allowed) improvements.push({ rule, actual, allowed });
  }
  const totalAllowed = typeof baseline.total === "number" ? baseline.total : 0;
  if (summary.warnings > totalAllowed) {
    regressions.push({ rule: "(total)", actual: summary.warnings, allowed: totalAllowed });
  } else if (summary.warnings < totalAllowed) {
    improvements.push({ rule: "(total)", actual: summary.warnings, allowed: totalAllowed });
  }
  return {
    ok: summary.errors === 0 && regressions.length === 0,
    regressions,
    improvements,
  };
}
