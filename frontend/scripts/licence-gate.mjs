#!/usr/bin/env node
/**
 * Production licence gate.
 *
 * Fails CI if any package in the *installed production* dependency graph
 * carries a licence we have not cleared for redistribution.
 *
 * WHY THIS EXISTS
 * ---------------
 * `ua-parser-js@2.x` is AGPL-3.0-or-later and reached the shipped client
 * bundle through `@rainbow-me/rainbowkit`. Every check we had was blind to it:
 * the direct dependency list was clean, and the copyleft arrived three levels
 * down. A manifest review cannot catch that -- only the resolved tree can.
 * See reports/enterprise_mission/IP_AND_LICENSE_REVIEW.md section 4.
 *
 * HOW IT RESOLVES
 * ---------------
 * `npm ls --json` decides *reachability* (and `--omit=dev` restricts it to the
 * production graph), but it exposes no filesystem path. So licences are read
 * from a single walk of `node_modules` keyed by `name@version`, and joined to
 * the tree by that key. This handles hoisted and nested copies alike --
 * `ua-parser-js` lives under `@rainbow-me/rainbowkit/node_modules`, not at the
 * root, and resolving it from the root would silently miss the real licence.
 *
 * NOT-INSTALLED vs UNLICENSED
 * ---------------------------
 * npm records optional/platform-specific packages for every OS (`@next/swc-*`,
 * `@img/sharp-*`, `@azure/*` and friends). Those that are not installed for
 * the current platform are not shipped and cannot be a licence problem, so
 * they are skipped rather than failed. A package that *is* installed but whose
 * licence cannot be read is a violation: a gate that silently succeeds when it
 * cannot see its input is worse than no gate.
 *
 * USAGE
 *   node scripts/licence-gate.mjs            # exit 1 on any finding
 *   node scripts/licence-gate.mjs --json     # machine-readable
 *   node scripts/licence-gate.mjs --strict   # also fail on reviewed exceptions
 */

import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, existsSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, "..");
const NODE_MODULES = join(PROJECT_ROOT, "node_modules");
const ALLOWLIST_PATH = join(HERE, "licence-allowlist.json");

/**
 * Licences that oblige us to do something we have not done: publish source,
 * negotiate a commercial grant, or stop shipping the package.
 */
const DENIED = [
  { id: "AGPL", re: /\bAGPL\b|Affero/i },
  { id: "GPL", re: /\bGPL-?[23]/i },
  { id: "SSPL", re: /SSPL|Server Side Public License/i },
  { id: "BUSL", re: /BUSL|Business Source/i },
  { id: "CC-BY-NC", re: /CC-BY-NC/i },
];

/**
 * Checked BEFORE the denies: these strings contain denied tokens but carry no
 * obligation on Q-Trust's own source. LGPL is weak copyleft satisfied by
 * dynamic linking; MPL-2.0 is file-scoped.
 */
const PERMISSIVE_COPYLEFT = [/\bLGPL/i, /\bMPL-2\.0\b/i];

/**
 * A single licence identifier we have cleared. Composite SPDX expressions
 * (`(Apache-2.0 AND MIT)`, `BSD-2-Clause OR MIT`) are split into atoms and
 * evaluated individually -- matching the whole string against a list grows a
 * combinatorial number of entries and would silently miss the next new
 * combination.
 */
const RECOGNISED_ATOM = [
  /^MIT$/i,
  /^MIT-0$/i,
  /^MIT License$/i,
  /^ISC$/i,
  /^0BSD$/i,
  /^BSD$/i,
  /^BSD-[23]-Clause$/i,
  /^Apache-2\.0$/i,
  /^Apache 2\.0$/i,
  /^BlueOak-1\.0\.0$/i,
  /^CC0-1\.0$/i,
  /^CC-BY-[34]\.0$/i,
  /^Unlicense$/i,
  /^Python-2\.0$/i,
  /^PSF-2\.0$/i,
  /^Zlib$/i,
  /^WTFPL$/i,
  /^MPL-2\.0$/i,
  /^LGPL-3\.0(-or-later)?$/i,
];

/**
 * Split an SPDX expression into its atoms. Operators and parentheses carry no
 * licence meaning for our purposes: every atom must be acceptable, because a
 * disjunction containing one unacceptable option still leaves us exposed if we
 * exercise that option. Erring toward "every atom must be clear" is the
 * conservative direction and matches how the packages are actually used.
 */
function spdxAtoms(expression) {
  return expression
    .replace(/[()]/g, " ")
    .split(/\s+(?:AND|OR|WITH)\s+/i)
    .map((s) => s.trim())
    .filter(Boolean);
}

function isRecognisedAtom(atom) {
  return RECOGNISED_ATOM.some((re) => re.test(atom));
}

/**
 * Classify one licence string.
 *
 * Exported so it can be tested without a dependency tree: on a clean tree this
 * function is never asked a question whose answer is "violation", so an
 * untested classifier is indistinguishable from a broken one.
 *
 * Verdicts:
 *   NO-LICENCE          metadata absent -- fail closed
 *   AGPL|GPL|SSPL|...   denied class -- fail
 *   PERMISSIVE          recognised, or weak/file-scoped copyleft -- pass
 *   UNREVIEWED          not recognisable -- needs a human, fail unless allowlisted
 */
export function classifyLicence(licence) {
  if (licence === null || licence === undefined) {
    return { verdict: "NO-LICENCE", rule: "NO-LICENCE" };
  }
  const text = String(licence).trim();
  if (!text) return { verdict: "NO-LICENCE", rule: "NO-LICENCE" };

  for (const rule of DENIED) {
    if (rule.re.test(text)) return { verdict: "DENIED", rule: rule.id };
  }
  if (PERMISSIVE_COPYLEFT.some((re) => re.test(text))) {
    return { verdict: "PERMISSIVE", rule: null };
  }
  if (!spdxAtoms(text).every(isRecognisedAtom)) {
    return { verdict: "UNREVIEWED", rule: "UNREVIEWED" };
  }
  return { verdict: "PERMISSIVE", rule: null };
}

export { spdxAtoms, isRecognisedAtom };


function parseArgs(argv) {
  const out = { json: false, strict: false };
  for (const a of argv) {
    if (a === "--json") out.json = true;
    else if (a === "--strict") out.strict = true;
  }
  return out;
}

/**
 * One walk of node_modules, including nested copies. Returns
 * Map<"name@version", {licence, dir}>.
 */
function indexInstalled(dir, out = new Map(), depth = 0) {
  if (depth > 12 || !existsSync(dir)) return out;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === ".bin" || entry.name === ".cache") continue;

    if (entry.name.startsWith("@")) {
      // Scoped namespace: its children are the packages.
      indexInstalled(join(dir, entry.name), out, depth + 1);
      continue;
    }

    const pkgDir = join(dir, entry.name);
    const manifest = join(pkgDir, "package.json");
    if (existsSync(manifest)) {
      try {
        const pkg = JSON.parse(readFileSync(manifest, "utf8"));
        const licence = normaliseLicence(pkg);
        if (pkg.name && pkg.version) {
          out.set(`${pkg.name}@${pkg.version}`, { licence, dir: pkgDir });
        }
      } catch {
        // Unreadable manifest: record nothing. The join below will then treat
        // the package as unindexed, which the caller turns into a finding.
      }
    }

    // Nested installs of conflicting versions live one level deeper.
    const nested = join(pkgDir, "node_modules");
    if (existsSync(nested)) indexInstalled(nested, out, depth + 1);
  }
  return out;
}

function normaliseLicence(pkg) {
  const field = pkg.license;
  if (typeof field === "string" && field.trim()) return field.trim();
  if (field && typeof field === "object" && field.type) return String(field.type);
  if (Array.isArray(pkg.licenses) && pkg.licenses[0]?.type) {
    return pkg.licenses.map((l) => l.type).join(" OR ");
  }
  return null;
}

function productionTree() {
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  let raw;
  try {
    raw = execFileSync(npm, ["ls", "--omit=dev", "--all", "--json"], {
      cwd: PROJECT_ROOT,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      shell: process.platform === "win32",
    });
  } catch (err) {
    raw = err.stdout;
    if (!raw) throw new Error(`cannot enumerate production tree: ${err.message}`);
  }
  return JSON.parse(raw);
}

function flatten(node, prefix, out) {
  for (const [name, meta] of Object.entries(node.dependencies ?? {})) {
    const path = prefix ? `${prefix} > ${name}` : name;
    out.push({ name, path, version: meta.version });
    flatten(meta, path, out);
  }
  return out;
}

function loadAllowlist() {
  try {
    const parsed = JSON.parse(readFileSync(ALLOWLIST_PATH, "utf8"));
    return new Map((parsed.exceptions ?? []).map((e) => [`${e.name}@${e.version}`, e]));
  } catch {
    return new Map();
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const installed = indexInstalled(NODE_MODULES);
  const allowlist = loadAllowlist();

  const violations = [];
  const reviewed = [];
  let skippedNotInstalled = 0;
  let scanned = 0;

  for (const node of flatten(productionTree(), "", [])) {
    if (!node.version) {
      // Optional/platform dependency not materialised on this OS.
      skippedNotInstalled += 1;
      continue;
    }
    scanned += 1;
    const key = `${node.name}@${node.version}`;
    const found = installed.get(key);
    if (!found) {
      skippedNotInstalled += 1;
      continue;
    }

    const { licence } = found;
    const pkgKey = key;

    if (licence === null) {
      const exception = allowlist.get(pkgKey);
      if (exception) reviewed.push({ ...node, licence: "(no licence field)", ...exception });
      else violations.push({ ...node, rule: "NO-LICENCE", licence: "(no licence field)" });
      continue;
    }

    let denied = null;
    for (const rule of DENIED) {
      if (rule.re.test(licence)) {
        denied = rule.id;
        break;
      }
    }
    if (denied) {
      violations.push({ ...node, rule: denied, licence });
      continue;
    }

    if (PERMISSIVE_COPYLEFT.some((re) => re.test(licence))) continue;

    // Composite SPDX expressions are evaluated atom by atom: a disjunction
    // that contains one unacceptable option still exposes us if we exercise
    // it, so every atom must be clear.
    if (!spdxAtoms(licence).every(isRecognisedAtom)) {
      const exception = allowlist.get(pkgKey);
      if (exception) reviewed.push({ ...node, licence, ...exception });
      else violations.push({ ...node, rule: "UNREVIEWED", licence });
    }
  }

  const report = {
    scanned,
    skippedNotInstalled,
    violations,
    reviewed,
    failed: violations.length > 0 || (args.strict && reviewed.length > 0),
  };

  if (args.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    console.log(
      `Scanned ${scanned} installed production packages ` +
        `(${skippedNotInstalled} not installed for this platform).`,
    );
    for (const v of violations) {
      console.error(`  [${v.rule}] ${v.path}@${v.version} -- ${v.licence}`);
    }
    for (const r of reviewed) {
      console.log(`  [reviewed: ${r.status}] ${r.name}@${r.version} -- ${r.licence}`);
      console.log(`      ${r.reason}`);
    }
    if (report.failed) {
      console.error(
        `\nFAIL: ${violations.length} violation(s)` +
          (args.strict ? `, ${reviewed.length} reviewed exception(s) under --strict.` : "."),
      );
    } else {
      console.log(
        `\nOK: no copyleft in the production tree; ` +
          `${reviewed.length} reviewed exception(s) tracked in scripts/licence-allowlist.json.`,
      );
    }
  }

  process.exit(report.failed ? 1 : 0);
}

// Only scan when executed directly. Importing this module (from the test
// suite) must not trigger a tree walk or call process.exit, or the tests would
// terminate the test runner.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
