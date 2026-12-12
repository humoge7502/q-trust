# 12 — Independent Red-Team Review (Phase O, §16)

Method: a fresh adversarial reviewer agent (no authorship of the changes) was given the
cumulative Mission-2 diff (`d14664b..HEAD`) with instructions to reproduce — not speculate:
every finding required file:line plus a concrete input→output reproduction. All surviving
findings were then re-verified first-hand by the lead agent before inclusion here.

<!-- REDTEAM-VERDICTS: independent reviewer completed 2026-12-12; lead re-verified each -->
**Status: COMPLETE.** Independent reviewer verdicts below; every PARTIAL was reproduced
first-hand by the lead agent before disposition. The reviewer's closing "residual risk"
paragraph was incoherent filler (no technical content) and is discarded — the lead's
residual assessment follows the table.

| # | Attack | Reviewer | Lead re-verification |
|---|---|---|---|
| 1 | CSP nonce replay | HOLDS | Per-request `randomUUID` nonce (`proxy.ts`); headers differ per request (captured). Agree. |
| 2 | `strict-dynamic` undermined by layout hash | HOLDS | Hash applies only on the dynamic tier alongside the nonce; static tier never carries the hash (read `buildStaticCsp`/`buildDynamicCsp`). Agree. |
| 3 | Static tier leaks server data | HOLDS | Prerender manifest: dynamic = `/v/[id]`, `/certify` only; no backend data in static HTML. Agree. |
| 4 | SSRF `expandIpv6` odd spellings | HOLDS | Matches lead's own edge battery (§Lead spot-checks #1). Agree. |
| 5 | Port-pinning parser tricks | HOLDS | `parsed.port` checks; credentials rejected. Agree (one nuance: `:0443` normalizes to `""` in WHATWG URL — treated as default port; dial still pinned 443, SNI/Host hostname-only, so no oracle). |
| 6 | `:0443` injection | HOLDS | As #5: normalized away by the parser; pinned dial makes it harmless either way. Agree. |
| 7 | Per-route rate-limit engagement | HOLDS | `@fastify/rate-limit` global + per-route `config.rateLimit` is the plugin's documented override mode; backend suite exercises routes under the limiter. Agree. |
| 8 | `scheduleUpgrade` allowlist bypass | HOLDS | `_isRegisteredRegistry` over the ten immutable proxies, checked before scheduling. Agree. |
| 9 | Malicious UUPS impl passing the probe | PARTIAL (by design) | Probe is schedule-time compatibility, not execution-time integrity — correct scoping: a malicious impl is a *public-review* failure inside the 7-day window, not a probe failure. No change; noted in §07. |
| 10 | RevocationAnchor guard bypass | HOLDS | One-shot registration; signed + direct update paths both enforce `active`. Agree. |
| 11 | Deploy chainid-guard bypass | HOLDS | `_devGrantees()` reverts on non-local chainids before any grant path runs. Agree. |
| 12 | Missing 503 guards in read.ts | HOLDS | Grep-verified independently (lead spot-check #2). Agree. |
| 13 | did:web double-encoding | PARTIAL → **CONFIRMED → FIXED (G-11)** | Reproduced first-hand: `%252e%252e` decoded once to a `%2e%2e` segment that entered the URL; httpx sends it raw (safe on the wire today), but server-side double-decoders would traverse. Fix: reject any decoded segment/domain still containing `%`. +7 tests; SDK 109p/1s. |
| 14 | cli.py key-file race | HOLDS | `os.open(0600)` + chmod; no loose-permission window on POSIX. Agree (symlink-target write follows the link — acceptable for a CLI-owned output path; noted). |
| 15 | Global rate-limit state | HOLDS | Same mechanism as #7. Agree. |

**Lead residual assessment (replacing the reviewer's discarded closing paragraph):**
the highest-impact remaining risks are the documented owner-gated ones — deployer
PROPOSER retention (H-1), unverified on-chain state, and the static-tier CSP residual —
all carried in §17. No new code-level vulnerability was confirmed by the review beyond
G-11, which is fixed above.

## Lead-agent first-hand spot-checks (already completed)

1. **SSRF edge battery** (real `isPrivateIp`, backend twin): `0:0:0:0:0:0:0:1`→blocked,
   `::ffff:7f00:1`→blocked, `64:ff9b::a9fe:a9fe` (NAT64→169.254.169.254)→blocked,
   `fe80::1%25lo0`→blocked, `2001:4860:4860::8888`→allowed, malformed
   (`:::`, 9-hextet, `::ffff:999.1.1.1`)→blocked fail-closed. **HOLDS.**
2. **Unguarded sentinel routes**: grep of `CONTRACTS.` in `read.ts` — revocation, policy,
   schema (×2), trust-anchor all carry `isZeroAddress` guards; asset routes gained them in
   G-9. **HOLDS** (no remaining unguarded chain call in read.ts).
3. **Nonce replay**: per-request `crypto.randomUUID()` nonce; response differs per request
   (captured headers mismatch across calls). **HOLDS.**
4. **GPU hook scope**: `server.register(registerGPURoutes)` encapsulation confirmed.
   **HOLDS.**

## Attack-scenario coverage map (§16 list)

Proxy key-lending, traversal, planner DoS, SSRF rebinding/port-scan, CSP injection,
governance upgrade abuse, revocation rollback, dev-grantee env, VC status spoofing,
DID path traversal, key-file exposure, rate-limit evasion, error-shape info leak,
session minting from session token — each either fixed in Mission 1/2 with regression
tests, or dispositioned with evidence in §04–§07. Remaining named residuals are
consolidated in §17 (honest open list, no silent drops).
