# 04 — Backend / API Security (Phase F) + Database/Evidence (Phase I)

## Route-auth matrix (first-hand)

Consistent with the proxy invariant (Mission 1): every `requireApiKey` backend route is
`operator` in `frontend/src/lib/api-route-policy.ts`; `public-*` classes map only to
backend-open routes. Matrix verified route-by-route against
`backend/src/routes/{read,scanner,auth,webhooks,certify,assurance}.ts` and
`backend/src/services/gpu-service.ts`.

Notable dispositions:

- **GPU hook encapsulation resolved**: `server.register(registerGPURoutes)`
  (`backend/src/server.ts:260`) → encapsulated context; the `requireApiKey` preHandler
  (`gpu-service.ts:209`) cannot gate unrelated routes. No change needed.
- **`GET /v1/webhooks/subscribers`** is key-gated backend-side but unreachable via the
  proxy (policy exposes only POST `/v1/webhooks/*` as operator). No frontend caller exists
  (only generated `api-schema.ts` references it). Safe-direction breakage (closed, not
  open) — documented as-is; widening the proxy for zero UI need was rejected.
- **400-before-401 oracle**: Fastify JSON-schema validation precedes `preHandler` auth, so a
  malformed unauthenticated request to a keyed route gets 400, not 401. Exploitability low
  (valid bodies still require the key; no data oracle). Documented; not reordered (framework
  behavior, fix would require route restructuring disproportionate to risk).

## Auth primitives (verified sound)

- `timingSafeEqual` zero-padded, no-short-circuit comparison over all configured keys.
- Session tokens via SHA-256 hash lookup, sliding expiry (**known residual**: no absolute
  cap — §17). Prod without Redis → 503 `session_unavailable` (fail-closed).
- `requireStaticApiKey` for session minting (session tokens cannot mint sessions).

## Fixes applied (Mission 2)

- **G-8** (`251c039`): per-route 60/min limits on `risk/score`, `risk/summary`,
  `compliance/evaluate`, `compliance/full-report`, `roadmap/generate` (previously global
  120/min only). Matches the F5 pattern on keyed routes.
- **G-9** (`5d183dd`): asset read routes return honest
  `503 {code: contracts_not_configured}` when the registry address is the `0x0` sentinel,
  instead of a 500 leaking raw viem internals — completing the guard pattern already present
  on revocation/policy/schema/trust-anchor routes (all verified guarded).
- Error discipline re-verified: typed domain errors (`AssuranceInputError`→422,
  `CertificationPolicyError`→400, `CertificationRefusedError`→409) with server-side messages;
  unexpected errors collapse to generic 503/500 + server log. Repo-scan error messages are
  purpose-built literals (no path leakage).

## Database / evidence integrity (Phase I)

- All queries parameterized (no string-interpolated SQL found in services sampled;
  identifier validated against `/^[a-z_][a-z0-9_]*$/` allowlist where dynamic).
- Evidence-store chain append: explicit BEGIN/COMMIT + `pg_advisory_lock` (no lost-update
  race under concurrency). Schema DDL guarded by the same xact lock.
- No schema changes were needed or made in Mission 2. Residuals carried to §17
  (session absolute expiry; proxy whole-body buffering noted in Mission 1).
