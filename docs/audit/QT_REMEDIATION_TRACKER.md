# QT-47 – QT-109 remediation tracker

Status of the findings raised in the parent audit (#227, reviewed against
`b6124d8`). This file records **only what has been reproduced against current
`main` and verified with a test**, not estimates or intentions.

## How to read the status column

The mandate for this round allows five statuses. Because `main` requires a
code-owner approval and every remediation PR is still open, **no finding below
is `VERIFIED_FIXED` on `main`** — a fix sitting in an unmerged PR has not
reached the default branch. Rows with a ready fix therefore read `STILL_OPEN`
with the PR named, which is the honest state rather than an optimistic one.

| Status | Meaning here |
|---|---|
| `VERIFIED_FIXED` | Fix merged to `main` and covered by a test that fails without it |
| `ALREADY_FIXED` | Defect cannot be reproduced on current `main`; fixing commit identified |
| `INVALID_WITH_EVIDENCE` | Finding does not hold on current code, with the technical reason stated |
| `BLOCKED_EXTERNAL` | Needs infrastructure or credentials this environment does not have |
| `STILL_OPEN` | Not yet resolved on `main` |

## Method

Each fix followed the same sequence: locate the defect in current `main` (not
the audit's line numbers), write a regression test, **confirm the test fails on
unmodified `main`**, apply the minimal fix, confirm it passes, then run the full
suite for regressions. A test that passes before the fix proves nothing, so the
negative run is recorded for every row below.

## Reproduced and fixed — awaiting approval

| Finding | Issue | Severity | Component | Evidence on unmodified `main` | Fix | PR | Status |
|---|---|---|---|---|---|---|---|
| QT-47 acknowledged writes not durable | #229 | **Critical** | `backend/src/server.ts` | `onSend` caught every `flush()` rejection and logged only it, so a signup, key creation or role change returned 2xx while existing solely in memory | Mutation-path flush failures now return `503 state_not_durable`; reads and already-errored responses are untouched | #303 | STILL_OPEN |
| QT-49 last-owner demotion | #233 | High | `backend/src/routes/enterprise.ts` | `addMembership` overwrites an existing membership's role, so re-POSTing the sole owner's email with `role: "viewer"` demoted them, bypassing both `last_owner_protected` guards | POST returns `409 membership_exists`; PATCH stays the only role-change path | #318 | STILL_OPEN |
| QT-50 session outlives its issuing key | #232 | High | `backend/src/middleware/auth.ts`, `services/operator-sessions.ts` | An org-bound static key (`key=did:…`) mints sessions with `org.kind === 'did'`; after rotation the fingerprint missed but the org-existence fall-through returned `true`, keeping the session alive to its 24h cap | `SessionIssuer` recorded at mint; only `tenant-key` may use the org check. Legacy records read as `static` (fail-closed) | #319 | STILL_OPEN |
| QT-51 cross-tenant project creation | #231 | High | `backend/src/routes/enterprise.ts` | `createProject({ orgId: claims.orgId, ...body })` spread `body` **after** `orgId`, so a client-supplied `orgId` placed the project in another tenant. `createdBy` was injectable the same way | The five legitimate fields are named explicitly; no body key can reach `createProject` unless listed | #316 | STILL_OPEN |
| QT-52 membership not revalidated | #236 | High | `backend/src/middleware/rbac.ts` | `requireEnterpriseAuth` trusted the JWT's baked-in `role`/`orgId` for its 8h lifetime without consulting the store: a removed member's token still returned 200, and a demoted admin's token passed the permission check to the quota gate (402 instead of 403) | Membership re-read per protected request: gone → `401 membership_revoked`; `role` taken from the store | #322 | STILL_OPEN |
| QT-53 audit chain false tamper alarm | #235 | High | `backend/src/services/tenant-store.ts` | `hashAuditEntry` hashed `metadata` with plain `JSON.stringify`, but the chain is stored as JSONB, which does not preserve key order. After a round trip the digest no longer matched, so every org with history reported `integrity_alert` forever | `canonicalizeForHash` sorts object keys before hashing, so the digest depends on content not storage order | #321 | STILL_OPEN |

## New findings from this round

| Finding | Severity | Component | Evidence | Fix | PR | Status |
|---|---|---|---|---|---|---|
| CycloneDX 1.7 CBOM is schema-invalid | Medium | `inspector/qtrust_inspector/cyclonedx.py` | **22 schema violations** across three representative scans: invented vocabulary (`cryptoProperties.quantumSafe`, `algorithmProperties.name/oid/scheme/strength/version`), `null` where the spec requires strings, and `algorithmFamily: "unknown"` which the closed enum forbids. `AES` and `HMAC-SHA256` were misclassified as quantum-unsafe; output was not reproducible (random serial + wall-clock timestamp) | Emits only schema enum literals, moves certificate/material data to their spec homes, derives `serialNumber` from canonical content, reports the real package version | #297 | STILL_OPEN |
| `services/ml-inference` image cannot build | High | `services/ml-inference/requirements.txt`, `.github/workflows/ci.yml` | `transformers==5.25.0` with `huggingface_hub==0.27.1` is unresolvable (`ResolutionImpossible`; transformers 5.x needs `huggingface-hub>=2.4,<3`). The `Dockerfile` installs that exact file. The required check could not see it: it installed only `fastapi`/`pydantic`/`pytest`/`httpx` while `app.py` imports transformers lazily | Pins `huggingface_hub==2.8.0`; the ML job now resolves the real `requirements.txt` and fails on any incompatible pin | #302 | STILL_OPEN |
| Backend tests bind port 3001 and kill the worker | Medium | `backend/vitest.config.ts` | `server.ts` treats the module as standalone unless `QTRUST_STANDALONE=0`; each test worker bound `0.0.0.0:3001` and called `process.exit(1)` on `EADDRINUSE`, reporting a failed suite and silently skipping correct tests. Reproduced with only the new test file present on unmodified `main` | `vitest.config.ts` sets `QTRUST_STANDALONE=0` | #316 | STILL_OPEN |

## Verification runs

| Check | Command | Result |
|---|---|---|
| Backend typecheck (after each fix) | `npm run typecheck` (backend/) | pass |
| Backend full suite | `npm test` (backend/) | **66 files, 687 passed, 2 skipped** |
| Inspector full suite | `python -m pytest inspector/tests/` | **360 passed, 15 skipped** |
| Inspector lint | `python -m ruff check qtrust_inspector tests` | pass |
| `services/ml-inference` dependency resolution | `pip install --dry-run --ignore-installed -r services/ml-inference/requirements.txt` | resolves (and fails on the pre-fix pin set, proving the new gate works) |
| `services/ml-inference` tests | `pytest services/ml-inference/tests/` | 9 passed |
| Tokenizer contract under transformers 5.25.0 | `AutoTokenizer.from_pretrained('KRISHNAPURI/q-trust-crypto-detector')` | keys `{input_ids, attention_mask}`, int64, shape `(1,128)` |

## Not yet assessed

The remaining findings from #227 have **not** been verified against current
`main` in this round and are not claimed as fixed or invalid. Notably absent
from the table above, and still `STILL_OPEN` by default:

QT-48, QT-54 through QT-70, QT-72 through QT-96, QT-97 through QT-109 —
covering persistence scale, webhook outbox and delivery, blockchain reorg and
indexer leadership, KMS rotation, Stripe state mapping, evidence anchoring,
rate limiting, and the roadmap estimate defect.

## Remaining blockers

1. **Merge authority.** `main` requires one code-owner approval with
   `enforce_admins: true`. Every PR above is green on all required checks and
   blocked solely on `REVIEW_REQUIRED`. Nothing can reach `main` without a human
   approver.
2. **No live Postgres, Redis or RPC endpoint in this environment.** Durability,
   outbox and indexer findings are asserted at the store and handler boundary
   with fakes; they are **not** proven against real infrastructure and are not
   claimed to be. This is the main gap between "tested" and "production-verified".
3. **`QTRUST_DEPLOYER_PRIVATE_KEY` and production credentials are absent**, so
   no on-chain or deployment verification is claimed.
