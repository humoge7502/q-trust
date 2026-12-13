# 11 — UI / UX Functional Verification (Phase M)

Method: production frontend (`next start` :3022) + keyed backend (:3001) in the preview
browser pane, same build as CI-equivalent. Dev-server-only artifacts (hydration className
warning, Next first-boot interstitial) were distinguished from prod behavior and not counted.

## Flows exercised

| Flow | Result |
|---|---|
| `/` landing | renders, navigates; headers correct (static CSP tier) |
| `/scanner` | renders; anon "Run scan" → operator prompt path (403 `operator_key_required` from prod proxy) — Mission-1 fix intact post-upgrade |
| `/dashboard` unauthenticated | wallet-connect gate renders correctly (no crash, no fake data) |
| `/v` | example-ID fill + Verify navigation work |
| `/v/[id]` (unconfigured deployment) | **finding G-9/G-10** — see below |
| `/certify` | renders + hydrates under nonce CSP (27 nonced scripts) |
| `/passport`, `/evidence`, `/vendors`, `/ledger`, `/pqc-lab`, `/developers`, `/compare` | HTTP 200 sweep (12 routes) |

## Finding: misleading failure state on contracts-less deployments (fixed)

With no registry addresses configured (local/default deployments), `/v/[id]` claimed
"verification service is not responding" while the backend 500'd with a raw viem
`Address "0x0" is invalid` dump. Root cause chain: `config.ts` sentinel `0x0` → unguarded
`getAsset` chain call → 500 with internals → frontend had no way to say "not configured".
Fixes: backend 503 `contracts_not_configured` (G-9); frontend preserves body `code` in
`readErrorMessage` and renders a distinct honest state with the independent-CLI path
retained (G-10). Verified by curl (both routes), browser snapshot + screenshot
(`evidence/verify-not-configured.jpg`), and a new page unit test.

## Performance baseline (measured, no optimization claimed — Phase N)

Local warm numbers: all 12 probed routes 200 in 1.5–11.6 ms; backend `/health` <1 ms;
empty `risk/score` ~2 ms. JS chunks 311–420 KB raw per route (pre-gzip, build output).
These are local-loopback baselines for future comparison only — no speedups are claimed
or were needed. CSP proxy added one header pass per request (unmeasurable at this scale);
static prerendering was deliberately preserved (the nonce decision in §02).
