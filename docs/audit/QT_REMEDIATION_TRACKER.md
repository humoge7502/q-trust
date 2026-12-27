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
the audit's line numbers), write a regression test, apply the minimal fix,
confirm the suite passes, then run the full suite for regressions.

**The negative run is only claimed where it was actually performed.** For two
fixes (#322, #321) the production file was reverted with the new test left in
place, and the observed failure is recorded verbatim below. For the other
open PRs the negative run was **not** independently reproduced by this
revision, and those rows are marked accordingly rather than asserting a claim
the evidence does not support.

Every row names the **PR head SHA** it was verified against, because the state
of a review branch changes and a status without a commit is not traceable.

## Reproduced and fixed — awaiting approval

| Finding | Issue | Severity | Component | Fix | PR + head SHA | Negative run reproduced | Status |
|---|---|---|---|---|---|---|---|
| QT-52 membership not revalidated | #236 | High | `middleware/rbac.ts`, `middleware/auth.ts` | Membership re-read per protected request: gone → `401 membership_revoked`; `role` taken from the store. Applies to **both** JWT entry points | #322 `a406bae3f1d1` | **Yes.** Reverting only `auth.ts` → `expected 422 to be 401` (removed member still authenticated through the mixed API-key/JWT gate) | STILL_OPEN |
| QT-53 audit chain false tamper alarm | #235 | High | `services/tenant-store.ts` | Versioned digest. `hashVersion` stamped per entry, original insertion-order algorithm kept verbatim as `hashAuditEntryV1`, verification selects by recorded version. `canonicalizeForHash` uses a null-prototype record so `__proto__` survives | #321 `03423dd75cb1` | **Yes.** Reverting `tenant-store.ts` → legacy chain `false`, mixed chain `false`, `__proto__` tamper `true` (**undetected collision**) | STILL_OPEN |
| QT-47 acknowledged writes not durable | #229 | **Critical** | `backend/src/server.ts` | Mutation-path flush failures now return `503 state_not_durable`; reads and already-errored responses are untouched | #303 `1db170326553` | **Not reproduced by this revision** — the blocking review holds that the test mirrors its own predicate instead of exercising the real `onSend` hook | STILL_OPEN |
| QT-49 last-owner demotion | #233 | High | `routes/enterprise.ts` | POST returns `409 membership_exists`; PATCH stays the only role-change path | #318 `e0bfa25b59c1` | Not verified by this revision | STILL_OPEN |
| QT-50 session outlives its issuing key | #232 | High | `middleware/auth.ts`, `services/operator-sessions.ts` | `SessionIssuer` recorded at mint; only `tenant-key` may use the org check. Legacy records read as `static` (fail-closed) | #319 `08fe39285a1a` | Not verified by this revision | STILL_OPEN |
| QT-51 cross-tenant project creation | #231 | High | `routes/enterprise.ts` | The five legitimate fields are named explicitly; no body key can reach `createProject` unless listed | #316 `ed8314d9123c` | Not verified by this revision | STILL_OPEN |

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
   `enforce_admins: true` and no bypass actors, so nothing reaches the default
   branch without a human approver. Every row above is therefore `STILL_OPEN`
   even where the fix is complete and tested.

2. **Substantive review blockers — not merely `REVIEW_REQUIRED`.** Several PRs
   carry `CHANGES_REQUESTED` with findings that must be fixed before merge, and
   they are *not* waiting only on an approval:

   | PR | Review state | Outstanding finding |
   |---|---|---|
   | #303 | CHANGES_REQUESTED | Regression defines its own `shouldFailClosed` instead of exercising the real `onSend` hook, so it cannot detect reverting the fix; `reply.send()` is called again inside the send lifecycle |
   | #297 | CHANGES_REQUESTED | `_from_cyclonedx` prefers `classicalSecurityLevel` over material size, so RSA-2048 reimports as 112 bits; bare RSA/AES are labelled with cipher schemes that were never observed |
   | #320 | CHANGES_REQUESTED | This file previously overstated its evidence (claiming every negative run was reproduced, and describing review-blocked PRs as approval-only) |
   | #316 | CHANGES_REQUESTED | Field-allowlisting criticism resolved; open points remain on explicit allowlisting rationale |
   | #321 | CHANGES_REQUESTED | Historical-hash compatibility and `__proto__` canonicalization — **both now addressed** in `03423dd75cb1`; awaiting re-review |
   | #322 | CHANGES_REQUESTED | Second JWT gate (`requireApiKeyOrEnterprise`) — **now addressed** in `a406bae3f1d1`; awaiting re-review |

3. **No live Postgres, Redis or RPC endpoint in this environment.** Durability,
   outbox, indexer and JSONB round-trip findings are asserted at the store and
   handler boundary with fakes and simulated key reordering. They are **not**
   proven against real infrastructure and are not claimed to be. This is the
   main gap between "tested" and "production-verified".

4. **`QTRUST_DEPLOYER_PRIVATE_KEY` and production credentials are absent**, so
   no on-chain or deployment verification is claimed.

5. **Automated dependency-update coverage is currently switched off.**
   `dependabot_security_updates` is disabled repository-wide and open PR #326
   would delete `.github/dependabot.yml` entirely. Vulnerability alerts remain
   enabled, but no automated upgrade or security-fix PRs would be raised. This
   is recorded here as an **accepted risk requiring an owner decision**, not as
   a resolved state.
