#!/usr/bin/env node
/**
 * Verify that every public Q-Trust route actually serves the product.
 *
 * A route is not "live" because the file exists in the repository. This checks
 * the deployed URL: HTTP status *and* a content marker, so a soft 404 page or a
 * platform error page cannot pass.
 *
 *   node scripts/verify_live_routes.mjs https://q-trust-nu.vercel.app
 *   node scripts/verify_live_routes.mjs https://q-trust-nu.vercel.app --json
 *   QTRUST_WEB_URL=http://localhost:3000 node scripts/verify_live_routes.mjs
 *
 * Exit code 0 only when every route returns 200 and its content marker.
 * Exit code 1 when any route fails. Exit code 2 on bad usage.
 */

import http from "node:http";
import https from "node:https";

const ROUTES = [
  { path: "/", marker: "q-trust" },
  { path: "/scanner", marker: "scan" },
  { path: "/v", marker: "verif" },
  { path: "/certify", marker: "certif" },
  { path: "/passport", marker: "passport" },
  { path: "/pqc-lab", marker: "pqc" },
  { path: "/ledger", marker: "ledger" },
  { path: "/pricing", marker: "pric" },
  { path: "/research", marker: "research" },
  { path: "/evidence", marker: "evidence" },
  { path: "/compare", marker: "compare" },
];

const args = process.argv.slice(2);
const flags = new Set(args.filter((a) => a.startsWith("--")));
const positional = args.filter((a) => !a.startsWith("--"));

if (flags.has("--help") || flags.has("-h")) {
  console.log("usage: node scripts/verify_live_routes.mjs [base-url] [--json] [--timeout ms]");
  process.exit(0);
}

const base = (positional[0] || process.env.QTRUST_WEB_URL || "").replace(/\/+$/, "");
if (!base) {
  console.error("No base URL. Pass one, or set QTRUST_WEB_URL.");
  console.error("  node scripts/verify_live_routes.mjs https://q-trust-nu.vercel.app");
  process.exit(2);
}
if (!/^https?:\/\//.test(base)) {
  console.error(`Base URL must start with http:// or https:// (got "${base}").`);
  process.exit(2);
}

const timeoutArg = args.indexOf("--timeout");
const TIMEOUT = timeoutArg !== -1 ? Number(args[timeoutArg + 1]) || 15000 : 15000;

/** One GET, no keep-alive sockets, manual redirects. Resolves, never rejects. */
function get(url, redirectsLeft = 3) {
  return new Promise((resolve) => {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      resolve({ error: `malformed URL: ${url}` });
      return;
    }
    const lib = parsed.protocol === "https:" ? https : http;
    const req = lib.request(
      parsed,
      {
        method: "GET",
        agent: false,
        headers: {
          "user-agent": "qtrust-verify-live-routes/1.0",
          accept: "text/html,*/*",
          connection: "close",
        },
      },
      (res) => {
        const status = res.statusCode || 0;
        const location = res.headers.location;
        if (status >= 300 && status < 400 && location && redirectsLeft > 0) {
          res.resume();
          resolve(get(new URL(location, parsed).toString(), redirectsLeft - 1));
          return;
        }
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          resolve({ status, finalPath: parsed.pathname, body });
        });
        res.on("error", (err) => resolve({ error: err.code || err.message }));
      }
    );
    req.setTimeout(TIMEOUT, () => {
      req.destroy(Object.assign(new Error("timeout"), { code: `timeout after ${TIMEOUT}ms` }));
    });
    req.on("error", (err) => resolve({ error: err.code || err.message }));
    req.end();
  });
}

async function check(route) {
  const started = Date.now();
  const res = await get(base + route.path);
  const ms = Date.now() - started;
  if (res.error) {
    return {
      path: route.path,
      status: "ERR",
      marker: route.marker,
      markerFound: false,
      ok: false,
      ms,
      note: res.error,
    };
  }
  const markerFound = typeof res.body === "string" && res.body.toLowerCase().includes(route.marker);
  const ok = res.status === 200 && markerFound;
  return {
    path: route.path,
    status: res.status,
    marker: route.marker,
    markerFound,
    ok,
    ms,
    note:
      res.status !== 200
        ? "non-200"
        : markerFound
          ? ""
          : "content marker missing (soft 404 or error page)",
  };
}

const results = await Promise.all(ROUTES.map(check));
const failed = results.filter((r) => !r.ok);

if (flags.has("--json")) {
  console.log(
    JSON.stringify(
      { base, checkedAt: new Date().toISOString(), pass: failed.length === 0, results },
      null,
      2
    )
  );
} else {
  console.log(`\nQ-Trust live route check · ${base}`);
  console.log(`checked at ${new Date().toISOString()}\n`);
  const head = ["ROUTE", "STATUS", "MARKER", "MS", "RESULT"];
  const rows = results.map((r) => [
    r.path,
    String(r.status),
    r.markerFound ? `"${r.marker}"` : "missing",
    String(r.ms),
    r.ok ? "PASS" : `FAIL (${r.note})`,
  ]);
  const widths = head.map((h, i) => Math.max(h.length, ...rows.map((row) => row[i].length)));
  const line = (cells) => cells.map((c, i) => c.padEnd(widths[i])).join("  ").trimEnd();
  console.log(line(head));
  console.log(widths.map((w) => "-".repeat(w)).join("  "));
  rows.forEach((row) => console.log(line(row)));
  console.log(`\n${results.length - failed.length}/${results.length} routes pass.`);
  if (failed.length) {
    console.log(`\nNot live: ${failed.map((r) => r.path).join(", ")}`);
    console.log(
      "A 404 or missing marker means the deployment is not serving that route — do not describe it as live."
    );
    if (failed.some((r) => r.status === "ERR")) {
      console.log(
        "Fetch errors are usually an unresolvable host or no network — confirm the URL before blaming the app."
      );
    }
  }
}

process.exitCode = failed.length === 0 ? 0 : 1;
