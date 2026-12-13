# 02 — Next.js & Frontend Security (Phase B)

## Advisory research (authoritative, 2026-12-12)

Queried `https://registry.npmjs.org/-/npm/v1/security/advisories/bulk` directly:

- Installed 16.4.3 ∈ vulnerable ranges of 7 moderate Nov-2026 advisories
  (all `<=16.4.4`): cache info disclosure (`unstable_cache`), nested `use cache` leak,
  SVG rejection bypass, HttpOnly cookie exposure (Edge), cross-client response injection
  (self-hosted), cross-user cache disclosure/poisoning, fallback-shell cache poisoning.
- Two earlier criticals already fixed pre-16.4.3 (Image Optimization RCE CVSS 9.5 in 16.4.1;
  `next/og` RCE in 16.3.6) — the in-framework gate still fired because it queries the live
  advisory DB per installed version.
- **next@16.5.1 = 0 advisories** (also 16.4.5/16.4.6 = 0). Publish dates verified:
  16.4.5 2026-11-03 → 16.5.1 2026-12-07.

## Exposure scoping (grep-verified before upgrade)

No `next/image`, no `use cache`/`unstable_cache`, no `next/og` usage in the app — the
advisories were framework-present but feature-unexercised. Upgrade still performed
(gate + defense in depth); no security gate suppressed.

## Upgrade executed (`fadada8`)

- `next`, `eslint-config-next`, `@next/eslint-plugin-next` → 16.5.1. React 19.3.1 untouched
  (peer `^19.0.0` satisfied). No major-version jump, no other dependency moved.
- Bundled Next-16 migration notes read (`node_modules/next/dist/docs/...`): Turbopack default,
  async Request APIs (already migrated in this codebase), `middleware`→`proxy` rename,
  image-default changes (no `next/image` usage → inert).
- Verification: `typegen` ✓, `tsc` rc=0, lint clean, 327 unit tests, **production build rc=0**,
  prod server routes 200, anon scan via proxy 403 `operator_key_required`.

## CSP / browser hardening — TD-18 (Phase D, commit `2752774`)

Constraint (bundled guide): nonces require dynamic rendering; static pages have no request
at build time. Prerender manifest measured: only `/v/[id]` and `/certify` are dynamic
(`force-dynamic`); 21 routes static.

Implemented two-tier policy in `frontend/src/proxy.ts` (Next-16 `proxy` convention);
removed CSP from `next.config.mjs headers()` (dual headers would intersect and silently
break the nonce tier):

- **Dynamic tier** (`/v/*`, `/certify`): per-request nonce + `'strict-dynamic'`, no
  `'unsafe-inline'`; the layout's constant inline script is hash-allowlisted
  (`sha256-Du+OJKJSbdUgz5nrHeWWINvez6XKDDU/tyj/5c2uvwo=`).
- **Static tier**: `'self' + 'unsafe-inline' + 'wasm-unsafe-eval'` — the documented TD-18
  residual, narrowed to prerendered pages with no server-rendered user-controlled HTML.
- Shared directives: `default-src 'self'`, `object-src 'none'`, `frame-ancestors 'none'`,
  `base-uri 'self'`, `form-action 'self'`, locked `connect-src` (API, Base Sepolia RPCs,
  WalletConnect), `frame-src` WalletConnect verify only.

Verified on production build: headers captured per tier
(`evidence/csp-headers.txt`); browser hydration on `/certify` (27 nonced scripts),
`/v` (24), `/scanner` static tier (js class set); screenshots
`evidence/csp-certify-page.jpg`, `evidence/csp-v-page.jpg`; anon scan still 403.

Residual (documented precisely): static-tier `'unsafe-inline'` remains because nonces are
architecturally impossible on prerendered HTML without forcing all-dynamic rendering
(perf/CDN regression). Revisit if the static surface starts server-rendering user data.
