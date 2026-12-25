# Security Threat Model & QA Findings (independent)

**Snapshot:** 2026-12-21. Scope: the Stage 1–8 SaaS layer added on
`feat/factory-saas-hardening` plus the pre-existing backend/frontend proxy/KMS/
verifier surfaces. I treat OpenCode's implementation as untrusted until proven.
This complements `SECURITY.md` and the Stage-8 `security-hardening.test.ts`.

---

## 1. Assets

- Tenant data (orgs, users, projects, crypto assets, audit logs).
- Enterprise credentials (JWTs, scoped tenant API keys, session tokens).
- KMS master key / envelope-encrypted secrets / hybrid signing identities.
- The server-side admin API key (`QTRUST_API_KEY`/`QTRUST_API_KEYS`) — the crown
  jewel behind the proxy.
- The on-chain attestation/verifier trust anchors.
- Billing/subscription state (currently simulated).

## 2. Trust boundaries

`browser → same-origin Next proxy → Fastify API → {in-memory TenantStore,
Postgres (migrations unused), ml-inference, scanner/planner, Base L2}`.
The proxy is the critical boundary: it decides whether the server admin key is
attached. The backend then decides JWT/RBAC or `requireApiKey`.

## 3. Findings (severity, evidence, fix)

### S-1 — Proxy lends admin key to `requireApiKey` routes — **HIGH / live**
- **Evidence:** `api-route-policy.ts:150-152` classifies `/v1/ai/` and
  `/v1/scan/dependencies` as `public-compute`; `ai-migration.ts:66,79` and
  `dependencies.ts:48` use `requireApiKey`; `route.ts` `forwardedHeaders()`
  attaches `serverApiKey()` for every `public-*` route.
- **Impact:** anonymous visitor reaches protected AI/dependency routes with the
  server admin key. Same class as the historical S-1 bug invariant #1 guards.
- **Fix:** operator-class those routes (keep GET ecosystems public-read), plus
  the cross-check test (S-2).

### S-2 — No machine cross-check of backend auth vs proxy policy — **MEDIUM**
- **Evidence:** `api-route-policy.test.ts` checks a manual list + UI-referenced
  endpoints; nothing enumerates backend `requireApiKey` routes. That is why S-1
  slipped through.
- **Fix:** test that enumerates every backend route with `requireApiKey` and
  asserts `classifyEndpoint(path, method) === "operator"`. Fail on mismatch.

### S-3 — `TenantStore` is in-memory; migrations/RLS unused — **HIGH (blocks SaaS)**
- **Evidence:** `tenant-store.ts` uses `Map`s; `withTenantTransaction`/`pgPool`
  only referenced, not used for CRUD.
- **Impact:** data loss on restart, cross-instance inconsistency, no real tenant
  isolation guarantee; "Dedicated PostgreSQL RLS" is currently false advertising.
- **Fix:** Postgres-backed store + RLS per existing migrations; restart test.

### S-4 — Billing webhook verified over re-serialized JSON; no replay — **MEDIUM**
- **Evidence:** `billing.ts` `verifyBillingWebhookSignature(JSON.stringify(body))`;
  no timestamp/idempotency.
- **Impact:** signature mismatch against real providers (they sign raw bytes);
  once a provider exists, replay could re-trigger state changes.
- **Fix:** raw body capture, HMAC over raw bytes, timestamp window + idempotency
  key store; reject missing signature strictly.

### S-5 — Audit logs stamp JWT-auth requests as `anonymous` — **MEDIUM**
- **Evidence:** observed in server logs during `security-hardening.test.ts`:
  `"auth":"anonymous"` on `/v1/billing/onboard` and `checkout`.
- **Impact:** forensic/audit trail understates who acted; the "tamper-evident
  audit log" tier feature is weaker than sold.
- **Fix:** audit plugin reads `request.enterpriseUser` (sub/orgId/role).

### S-6 — KMS: global keys, ephemeral rotation — **MEDIUM**
- **Evidence:** single global `keyId`, `rotateKey()` derives new key from
  `randomBytes(32)` not the master seed → lost on restart; all tenants share the
  key.
- **Fix:** per-tenant keys or documented single-tenant boundary; persist wrapped
  key material so rotation survives restart; proper KDF (HKDF) domain separation.

### S-7 — ML service fail-open auth + unpinned model — **MEDIUM**
- **Evidence:** `_check_auth` returns early if `API_KEY` empty; `MODEL_REVISION`
  defaults to `main`; no model hash.
- **Fix:** fail closed in production, pin revision SHA + ONNX hash; `ml-inference`
  is only exposed on `127.0.0.1:8010` in compose (good) but must stay not-public.

### S-8 — Auth hardening gaps — **MEDIUM**
- **Evidence:** `POST /v1/enterprise/auth/login` and `/register` and
  `/v1/billing/onboard` inherit only the global 120/min per-IP-per-path limit;
  no email verification; no JWT revocation (`jti`/token-version); 8h tokens;
  two separate registration endpoints (`enterprise/auth/register` vs
  `billing/onboard`) create user+org.
- **Fix:** tighter per-route login/register limits + lockout, email verification,
  short access token + refresh or `jti` revocation, unify registration.

### S-9 — Cross-tenant edge cases in enterprise routes — **verify**
- **Evidence:** routes use `claims.orgId` and `assertTenantScope`; I did not find
  an obvious cross-tenant read in a spot check, but project/asset ids are looked
  up via `tenantStore.getProject(claims.orgId, projectId)` — ensure *every*
  asset update/delete filters by `orgId` and add an explicit cross-tenant denial
  test set (A-org token reading/mutating B-org project/asset/key/audit).
- **Fix:** add an adversarial cross-tenant test matrix (owner of A vs resources
  of B for every CRUD route + KMS sign).

### S-10 — Fail-closed config only on standalone start — **LOW**
- **Evidence:** `assertEnterpriseConfig()` runs in the standalone `start()` path
  only; serverless path skips it (KMS constructor does throw in prod on bad key,
  but JWT/webhook secrets are checked only in `jwtSecret()`/webhook at use time).
- **Fix:** call `assertEnterpriseConfig()` in `buildServer()` too so every
  runtime fails fast and clearly.

### S-11 — PowerShell cache pollution — **resolved**
- **Evidence:** `.gitignore` now ignores `ModuleAnalysisCache`; dirs remain on disk.
- **Fix:** delete local dirs (owner action) — already untracked now.

### S-12 — Generic secret hygiene — **verified clean this pass**
- The Stage-8 diff removed default JWT/KMS/webhook secrets from compose and made
  production throw when unset (`enterprise-config.ts`, `kms-provider.ts`,
  `billing.ts`). Keep this; the `resolveBillingWebhookSecret` dev fallback is
  acceptable only when `NODE_ENV!==production`.

## 4. Cryptography review (new KMS)

- Hybrid Ed25519 + ML-DSA-65 signing is a good CNSA-transition pattern; verify is
  correctly fail-closed and now resolves the **registered** public key by keyId
  (F-03 fixed) — verified in the diff.
- Single master seed → all subkeys via `sha256("label:"+seed)`: acceptable
  domain separation but a raw hash, not HKDF. Recommend HKDF-Expand with
  per-purpose info strings; note ML-DSA signing seed handling should follow the
  library's expected seed length (32-byte ξ) — confirm against `@noble/post-quantum`
  version and add a known-answer test.
- AES-256-GCM envelope: 12-byte random IV per encryption, 16-byte tag — correct.
- No key destruction/zeroization on rotate; old keys kept in memory forever
  (fine for decrypt-only, but bound the list).

## 5. Verifier / contract invariants (spot-checked, previously audited)

- `assessment-verifier.ts` verdict union and fail-closed branches are present
  (VALID only at the end after all checks; empty issuers ⇒ INCOMPLETE; future-dated
  ⇒ INVALID; infra unavailable ⇒ UNVERIFIABLE). Good.
- Contract tests: 234 `function test`, forge unavailable here → **not verified**.
  Do not claim green until CI/anvil runs.

## 6. Independent QA / adversarial test scenarios to add

1. Policy↔backend matrix test (S-2) covering every `requireApiKey` route.
2. Cross-tenant denial matrix (S-9): A-org JWT on B-org project/asset/key/audit/
   KMS-sign/rotate — expect 403/404, never leak.
3. Privilege escalation: `auditor` attempting `assets:write`, `security_engineer`
   attempting `members:manage`/`kms:rotate`, `admin` vs `owner`-only rotate.
4. JWT tamper: alg confusion (`none`/`RS256`), expired, wrong issuer, signature
   swap, orgId claim forgery — expect 401.
5. Billing: paid onboarding rejected; `activateImmediately` field ignored/400;
   webhook bad signature; webhook replay (after fix: rejected); price tamper.
6. KMS: forged envelope (attacker keypair) rejected (F-03); rotated key survives
   restart (after fix); unknown keyId rejected; tampered payload digest mismatch.
7. Proxy path traversal: `..`, `%2e%2e%2f`, double-encoding, method mismatch on a
   `tenant`/`operator` path, anonymous call to operator route → 403
   `operator_key_required`; confirm no admin key on any `tenant`/`operator` call.
8. Prompt/taxonomy abuse: `identifyAlgorithm` with `"RSA-OAEP-256"`, `"ECDHE-P256"`,
   `"secp256r1"`, unknown → assert correct primitive and no false compliance pass.
9. DoS limits: oversized manifest bundle (413), 500-item batches, 1 MiB single
   manifest, rate-limit 429 behavior under parallel load (also address F-10 flake).
10. ML honesty: with `QTRUST_CODEBERT_URL` unset/unreachable, response must show
    `inferenceRan:false`, `modelId:null`, `probability:null` (never a fake score).

## 7. Secrets & supply chain

- `gitleaks` clean on the working tree per benchmark (139 MB) — re-run before
  merge; the new `.env.example` has no real secrets (verified placeholders only).
- Pin `ml-inference` model revision; pin container base images by digest if
  possible; `transformers==4.47.1` vs recent 5.x — confirm the ONNX export loads
  with the pinned libs and record the compatibility in the Dockerfile.
- CI: ensure Semgrep/Trivy run in CI (blocked locally by Windows App Control per
  factory state) and fail the build on High/Critical.

## 8. Overall security verdict

The Stage-8 hardening moved the right things to fail-closed and fixed four
critical/high defects (verified). **One HIGH invariant breach remains live
(S-1)**, and the SaaS layer cannot be called enterprise-ready while S-3 (no
persistence) and S-6 (ephemeral global KMS) are open. Recommend blocking public
exposure until S-1, S-2, S-4, S-5 and the S-9 matrix are done and green.
