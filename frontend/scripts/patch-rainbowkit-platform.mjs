#!/usr/bin/env node
/**
 * Restore RainbowKit's macOS detection under the pinned MIT ua-parser-js.
 *
 * WHY THIS EXISTS
 * ---------------
 * `ua-parser-js` 2.x is AGPL-3.0-or-later. RainbowKit 2.2.11 declares
 * `ua-parser-js@^2.0.9`, so the AGPL copy lands in the shipped client bundle
 * (see reports/enterprise_mission/IP_AND_LICENSE_REVIEW.md section 4.1).
 * `frontend/package.json` therefore pins `ua-parser-js` to the last MIT line
 * via `overrides`.
 *
 * The pin has exactly one behavioural consequence. RainbowKit's
 * `src/utils/platforms.ts` does:
 *
 *     var ua = UAParser();
 *     var { os } = ua;
 *     function isMacOS() { return os.name === "macOS"; }
 *
 * `ua-parser-js` 2.x reports Apple platforms as `"macOS"`; 1.x reports
 * `"Mac OS"`. Under the pin, `isMacOS()` is always false, so macOS visitors
 * fall through to the generic `desktop` wallet-download link and icon inside
 * RainbowKit's "Get a wallet" screen. Nothing else in RainbowKit, and nothing
 * in Q-Trust's own code, consumes the parsed OS value.
 *
 * This script widens that one comparison to accept both strings, which
 * restores exact 2.x behaviour. It touches no other line.
 *
 * FAIL-CLOSED POLICY
 * ------------------
 * If the anchor is present but not unique, or the package is installed but the
 * anchor is gone, this exits non-zero. A silent no-op is the failure mode that
 * matters: an upstream restructure would leave macOS silently degraded, and
 * nobody would notice because the wallet tests mock RainbowKit entirely.
 *
 * Set QTRUST_SKIP_RAINBOWKIT_PATCH=1 to bypass (e.g. while evaluating a
 * RainbowKit upgrade).
 *
 * Idempotent: re-running is a no-op once patched.
 */

import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const FRONTEND_ROOT = resolve(HERE, "..");

const PACKAGE = "@rainbow-me/rainbowkit";
const DIST = join(FRONTEND_ROOT, "node_modules", PACKAGE, "dist");

const ANCHOR = 'return os.name === "macOS";';
const PATCHED = 'return os.name === "macOS" || os.name === "Mac OS";';

/** Marker used to detect an already-patched file without re-counting anchors. */
const PATCH_MARKER = 'os.name === "Mac OS"';

function log(msg) {
  console.log(`[rainbowkit-platform-patch] ${msg}`);
}

function bail(msg) {
  console.error(`[rainbowkit-platform-patch] ERROR: ${msg}`);
  console.error(
    "[rainbowkit-platform-patch] The ua-parser-js MIT override is still required; " +
      "re-evaluate this patch before removing it. See IP_AND_LICENSE_REVIEW.md section 4.1.",
  );
  process.exit(1);
}

function countOccurrences(haystack, needle) {
  let count = 0;
  let idx = haystack.indexOf(needle);
  while (idx !== -1) {
    count += 1;
    idx = haystack.indexOf(needle, idx + needle.length);
  }
  return count;
}

function main() {
  if (process.env.QTRUST_SKIP_RAINBOWKIT_PATCH === "1") {
    log("skipped via QTRUST_SKIP_RAINBOWKIT_PATCH=1");
    return;
  }

  if (!existsSync(DIST)) {
    // Not an error: a partial install (or a workspace that pruned the package)
    // simply has nothing to patch. The build would fail loudly later anyway.
    log(`${PACKAGE} is not installed; nothing to patch.`);
    return;
  }

  const candidates = readdirSync(DIST).filter((f) => f.endsWith(".js"));
  let patchedFiles = 0;
  let alreadyPatched = 0;
  let anchorHosts = 0;

  for (const file of candidates) {
    const path = join(DIST, file);
    const source = readFileSync(path, "utf8");

    if (source.includes(PATCH_MARKER)) {
      alreadyPatched += 1;
      continue;
    }

    const hits = countOccurrences(source, ANCHOR);
    if (hits === 0) continue;
    anchorHosts += 1;

    if (hits !== 1) {
      bail(
        `expected exactly 1 occurrence of the isMacOS anchor in dist/${file}, found ${hits}. ` +
          "RainbowKit's platform helper has changed shape.",
      );
    }

    writeFileSync(path, source.replace(ANCHOR, PATCHED), "utf8");
    patchedFiles += 1;
    log(`patched dist/${file}`);
  }

  if (patchedFiles === 0 && alreadyPatched > 0) {
    log("already patched; nothing to do.");
    return;
  }

  if (anchorHosts === 0) {
    bail(
      `the isMacOS anchor ${JSON.stringify(ANCHOR)} was not found in dist/*.js. ` +
        `${PACKAGE} is installed but no longer compares os.name to "macOS" -- ` +
        "either it was upgraded, or it no longer uses ua-parser-js.",
    );
  }

  log(`done (${patchedFiles} file(s) patched).`);
}

main();
