# Regression Prevention

Checkpoint: 2026-12-29 (final session refresh).

## Mistakes discovered this session

| Area | Defect found by review / verification | Root cause | Why previous checks missed it | Safeguard / test introduced |
|---|---|---|---|---|
| QT-69 budget reservation (#386) | Reservation released when `writeContract` returned a hash; receipt confirmation ran after queue release, so two pending writes could both pass a 0.015 ETH cap | Reservation lifetime coupled to queue lease, not to receipt accounting | Tests covered single writes and receipt spend separately | Reservation transferred to receipt reconciliation; released only after spend recorded or pre-broadcast; tests for concurrent pending writes against both caps |
| QT-69 receipt reconciliation (#386) | Receipt wait timeout/RPC error stopped reconciliation, omitting gas spend from ledgers; non-timeout lookup errors lost the tx hash (route returned 422 instead of 202) | Timeout was treated as terminal; error paths collapsed | Only success/timeout happy paths tested | Reconciliation retries until outcome; spend recorded once incl. reverted txs; any post-broadcast wait failure returns `RelayerReceiptTimeoutError(txHash)` → 202 |
| QT-69 shared spend ledger (#386) | Redis list trimmed to 1,000 entries so hydrated 24 h totals undercounted; omitting scope stored `undefined` but check used `"unscoped"`; EAS spend never hit per-org bucket | Count-bounded list; inconsistent default-scope normalisation | No 24 h/eviction test; EAS path not in budget tests | Timestamp scored sorted set v2, tx-hash identity, `normalizeScope` across record/restore/reserve/check, EAS covered |
| QT-69 lease/renewal (#386) | Delayed renewal reply could make `assertHeld()` succeed after another replica took the lease; post-prep submission had no ownership fence; unbounded Redis command waits; timed-out waiters accumulated on the queue chain | Lease validity measured from reply receipt; only one ownership check before async tx prep; no command deadlines; promise-chain waiters not removable | Tests used immediate replies, synchronous submissions, responsive Redis | Request-start validity deadline; lease-fenced `signTransaction`; `commandTimeoutMs` on acquire/renew/release with late-token cleanup; removable FIFO waiter list + `waitingCount()` |
| QT-69 budget scope (#386) | A credential bound to an org could use an authorized descendant/alias to get fresh per-org allowances | Budget key derived from declared `orgDid` string rather than authenticated binding | Tests used one exact DID per credential | Binding-first scope + canonical Address/DID forms; tests for descendant/alias attempts |
| QT-86 authority outages (#397) | DB lookup failure was converted to `401 membership_revoked`; email-verification gate read a stale replica record | Catch-all mapping; local cache used for authoritative state | No DB-outage test; single-replica tests | 503 `enterprise_authority_unavailable` + logging; authoritative user read for email verification |
| QT-86 lifecycle/flush race (#397) | Ordinary `flush()` could capture pre-reset state behind a lifecycle transaction, then overwrite it with an old password hash / lose a project | Lifecycle commits and ordinary flushes not serialized | Tests ran sequentially without concurrent flush | In-process persistence lock, pre-flush, consistent snapshot/normalized state, local mutation rebase; real-PG `qt86-lifecycle-pg` tests (these then caught a conflict-handling bug in CI — see follow-up) |
| QT-86 invitation seat quota (#397) | Two pending invitations could both be accepted, exceeding the Free 2-seat limit | Seat quota checked at issuance only | Sequential single-invite tests | Locked entitlement/occupied-seat re-check inside acceptance transaction; 402 `quota_exceeded`, invitation remains redeemable |
| QT-86 misc lifecycle (#397) | Recovery response timing leaked account existence; `fullName: " A"` passed route min then failed verification; dashboard discarded 409 org choices and invite delivery result; consumed invitation set could evict a still-valid record | Per-path validation and response construction inconsistencies | Tests asserted status only, not response shape | Uniform whole-second expiry; trimmed name validated before issuance; dashboard selector/retry + delivery warning; expiry-aware consumed-invitation records |
| QT-83 plaintext fallback migration (#393) | ID-bearing plaintext subscription records were skipped by migration once an encryption key was configured | "Has id" used as proxy for "encrypted" | Migration tested only legacy id-less records | Migrate id-bearing plaintext records in place; regression test |
| QT-83 org subscription race (#393) | Stale migration plan could restore an unsubscribed record after unsubscribe succeeded | Read–plan–write not serialized (`MULTI` protected only writes) | Tests were sequential | Per-org serialization (local + Redis lease) around the full operation; deterministic stale-plan race test |
| QT-83 webhook verification/deadline (#393) | `timeout` set a socket inactivity timeout, not an overall deadline (DNS before request); early-return branches `resume()`d instead of destroying the response | Node `http.request` timeout semantics misread | No slow-drip/DNS tests | Deadline starts before DNS, destroys active request on expiry; terminal paths destroy response; tests |
| QT-83 outbox decrypt (#393) | Any non-v3 value reached legacy decrypt; decrypt failure set secret undefined but still delivered unsigned; migration counted plaintext fallback as migrated | Migration helper did not require key; error handling fell through | Identity-swap tests expected undefined-secret delivery | Legacy decrypt gated by env flag; decrypt failure retained/dead-lettered (never unsigned); migration requires configured key and counts only enc.v3 |
| QT-56 outbox shutdown/deadline (#354) | Active outbox cycle could claim up to 10 rows during shutdown; `Promise.race` timeout left `deliverOnce` running (late DNS could send); retryable failure `break` stalled unrelated rows; gauge never refreshed; delivery starting during shutdown restarted worker | Cancellation not threaded through delivery; stop flag absent; metrics only updated on new dead letters | Tests covered single worker happy path and leases, not shutdown/timing | `deliverOnce(..., signal)` + per-attempt controller abort on deadline/shutdown; `outboxStopping` barrier + `wakeOutboxWorker`; remove `break`; COUNT reloaded every cycle/startup; subscriptions require non-empty secret in every env |
| QT-56 deployment + gitleaks (#354) | Migration 015 not mounted in Compose nor documented for existing DBs; gitleaks flagged committed test secret | Fresh-DB path only; fixture literal | Documented steps only listed 001–004; secret scanning only on pushed range | Compose mount + owner-run doc + wiring test; value-scoped allowlist + runtime-composed fixture; CI Secret Scanning green |
| QT-60 evidence store (#389) | Cached verification reported only verified prefix as `chainLength`; global cap checked evictable `chain.length` (file grew unbounded); daily quota counted retained entries only; payload timestamp controlled accounting; `options.orgId` ownership lost on reload | Cap/quota tied to the in-memory window; payload data trusted for accounting | Tests used small chains within window and payloads with timestamps | Retained length reported; cap checks next chain index; separate rolling `dailyAppends` persisted and time-pruned; store-owned `appendedAt`; persisted `meta.orgId` with reload tests |
| QT-61 concurrency (#387) | Seat quota and email uniqueness were checked before an async scrypt hash; two concurrent invites/registrations could exceed seats or create an ownerless org (HTTP 500); PQC benchmark cache key conflated omitted vs empty message | Check-then-await-then-act TOCTOU; cache key `undefined` vs `""` collapsing | Tests were sequential and used omitted message only | Re-check quota/email after hashing with no await before create; 409 for loser; cache key distinguishes omitted (`default`) vs `message:<value>`; race tests |
| QT-61 linked review (#397/#387 overlap) | #397 and #387 both edit `routes/enterprise.ts` and `services/billing.ts` for the same seat/email race family | Independent PR branches with overlapping hunks | Branch-local tests | Both branches have their own race tests; after any merge of one, re-run the other's suites before merging (owner action) |
| Dependabot coverage (#405) | github-actions `/` did not cover nested composite actions; root Compose manifests had no ecosystem entry; parser mis-read trailing comments/flow lists; stagger test passed Monday-only configs | Single-directory assumption; naive YAML subset; weak assertion | Tests hardcoded one action path and compared (day,time) tuples | `directories` for 4 action dirs; `docker-compose` entry; parser handles comments/flow sequences (rejects flow maps); days-set assertion; dynamic discovery test |
| Docs tracker (#333/#394) | `CI_VERIFIED` claimed evidence recorded for 31 rows but evidence log had entries for 9; wrong QT-67 hash; resume checklist referenced `NOT_STARTED`; pepper guidance prescribed an unsupported rotation | Tracker and evidence log curated separately; docs drifted from code | No test checks docs vs tracker | Merged-fix evidence index for all 31 rows; corrected hash; checklist targets `PR_OPEN`; pepper guidance documents only current-pepper lookup and reissue/dual-read migration |
| PG-gated tests skipped locally (#397 CI) | `qt86-lifecycle-pg.test.ts` passed local typecheck and was skipped without `QTRUST_TEST_PG_URL`, then failed in CI with `TenantPersistenceConflictError` on stale-replica flows | New serialization made stale-replica operations conflict; the test expected the old success path | Local runs skipped PG-gated tests and were reported as skipped | Follow-up fix runs the file against a disposable Postgres before pushing; verify PG-gated tests in CI-equivalent DB rather than relying on the skip |

## Tests introduced / strengthened this session

- QT-69: `qt69-relayer-spend-ledger.test.ts`, `qt69-budget-scope.test.ts`,
  `qt69-signed-pending-nonce.test.ts`, `qt69-redis-url-fallback.test.ts` plus updated queue/attestation
  tests (scope normalisation, delayed renewal replies, waiter removal, reservations through receipts).
- QT-86: `qt86-login-race.test.ts`, `qt86-lifecycle-serialization.test.ts`, updated lifecycle/PG tests,
  frontend dashboard test (org selection + invite delivery warning).
- QT-83: updated/new `qt83-*.test.ts` (plaintext fallback migration, stale-plan race, verification
  deadline, early-response destroy, legacy decrypt gate, decrypt-failure dead letter, enc.v3 count).
- QT-56: `qt56-webhook-outbox-review.test.ts`, `qt56-webhook-outbox-worker.test.ts` (shutdown barrier,
  deadline abort, retry continuation, gauge refresh, secret requirement, migration wiring).
- QT-60: `qt60-evidence-review-fixes.test.ts` (7 tests: chain length, next-index cap, rolling quota
  across eviction/reload, store-owned timestamps, persisted orgId).
- QT-61: `qt61-invite-onboard-races.test.ts`, `qt61-pqc-worker-pool.test.ts` (13 targeted tests).
- Dependabot: `ParserSubsetTests` (5 cases) + dynamic manifest discovery + Mon–Thu day-set assertion
  (11 tests total in `tests/test_dependabot_coverage.py`).

## Workflow improvements

1. **Run PostgreSQL-gated suites against a disposable Postgres before pushing** when a PR adds SQL/DDL
   or changes persistence. CI has Postgres; a local "skipped" is not a green signal (q.v. #397).
2. **Re-read live PR state before every push** — multiple workers and the owner were active concurrently
   on the same repository in this session; branches advanced mid-work (non-force merge integrated remote
   commits; no force-push, no branch deletion).
3. **Resolve a thread only after replying** with the fixing commit and the verification actually run.
   Never resolve to make the PR look complete; leave unresolved on a blocker.
4. **Verify CodeQL alerts against the source lines before dismissing**; record the technical
   justification in the dismissal comment and REVIEW_DECISIONS.md.
5. **Keep docs tied to executable checks**: tracker claims (`CI_VERIFIED`) must point at a named
   evidence row with the fixing PR and merge commit; never prescribe unsupported rotation procedures.
6. **Prefer runtime-composed test fixtures** over literal secret-like strings so scanners never need
   allowlists; when unavoidable, use a value-scoped allowlist entry.
7. **Report environment failures honestly**: the shared `C:\var\lib\qtrust\evidence_chain.jsonl`
   artifact failed `hackathon-features.test.ts` across unrelated branches; it passes with an isolated
   `QTRUST_EVIDENCE_DB_PATH`. Not a code regression, and not "fixed" in production code.

## Remaining risks

- All 31 pre-existing open PRs still await **owner re-review and merge**; they are not merged or
  production-deployed by this session. Merge order matters for overlapping files (QT-86/QT-61 on
  enterprise/billing; QT-56/QT-83 on webhook; QT-85/QT-98/QT-100/QT-108 migrations).
- #397's PostgreSQL lifecycle fix must be confirmed green in CI after the follow-up push.
- Several branches were `BEHIND`/`CONFLICTING` at earlier points; re-run focused suites after each
  main merge before merging.
- Production configuration/migration actions remain owner work: migrations 014/015 and restricted-role
  grants, purpose peppers, relayer shared Redis + spend thresholds, webhook encryption key and legacy
  decrypt flag, Dependabot schedule tuning.
- Reviewers may still request changes; a pushed fix with resolved threads is not owner approval.
- No live chain transaction, live RPC, real Stripe/webhook delivery, or production database was
  exercised; PostgreSQL-gated tests were run only where explicitly recorded.
