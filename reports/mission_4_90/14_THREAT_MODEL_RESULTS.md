# Q-Trust — Threat Model Results (Mission 4, Phase 11)

Register T-1…T-9 originates in the DeFy'27 audit (A3) and Mission 3;
this file records the Mission 4 recheck (code-verified this session).

| ID | Threat | Mitigation now | Evidence | Residual |
| --- | --- | --- | --- | --- |
| T-1 | Archive extraction via lying header sizes (declared-size budget) | Written-bytes charging during copy; partial-file cleanup; traversal + symlink refusal | `scan_core.py` `_Budget.add_declared/charge_written`; 8 tests incl. over-delivery unit proof | Archive **parse** bugs in stdlib tarfile/zipfile remain library risk; budget bounds impact |
| T-2 | Assessment bound to mutable ref | Fail-closed SHA resolution; fetch-by-SHA; manifest stores resolved SHA only | `repo-scan.ts resolveGithubCommit`; repo-scan tests (12/12) | GitHub API availability dependency (deliberate fail-closed) |
| T-3 | Scanner/backend compromise rewrites truth | Commit-bound manifest + independent verifier recompute all digests; chain anchoring when live | §04/§06; verifier tests | Until live anchoring (§18), trust rests on manifest integrity + offline recompute |
| T-4 | Issuer-key compromise; long-lived bundles | Default max validity 365d→**90d**; revocation root required at issuance; unchecked read refuses | `certification.ts` POLICIES + issuance guards; policy tests | Compromised key can still issue ≤90d bundles until revocation root rotates — now *provable* and revocable |
| T-5 | Dev-open auth if deployed keyless | Fail-closed in production; dev-open only with zero keys **and** non-production | `middleware/auth.ts:91-96,144-150` (mission-recheck) | Operator must set keys + NODE_ENV=production; documented in runbook |
| T-6 | Proxy lends admin key anonymously | Default-deny policy; public-* only where backend is open; operator class for requireApiKey routes | `api-route-policy.ts` (M1–M3, unchanged); route tests | New routes must be classified correctly — test-pinned invariant |
| T-7 | Pickle RCE via `.pt` checkpoints | `weights_only=True` everywhere + SHA-256 manifest enforcement | grep-verified: planner benchmark/eval_harness/server/train_gpu/export; `QTRUST_ENFORCE_MODEL_MANIFEST=1` | `weights_only` allowlist extensions must stay minimal |
| T-8 | Error-channel information leakage | Generic client errors; verifier reason strings are non-sensitive | M1/M2 fixes; CLI reasons enumerated in §06 | Resolver internals still logged server-side (operator-visible only) |
| T-9 | CPU/resource exhaustion (public compute) | Rate limits + planner bounds (M1/M2); extraction now disk-bounded (T-1 fix); engine runs timeout-bounded | `multi-engine-scan.ts` timeouts; scan_core caps | Semgrep/trivy subprocesses on huge repos need target-size discipline |

## New attack surface introduced by Mission 4 (and its controls)

1. **GitHub commits API resolution** — new egress. Controls: pinned host
   (`api.github.com`), encoded path segments, 15s timeout, SHA-40 shape
   validation, full-SHA-ref self-resolution check, 404→404 / other→502
   fail-closed mapping, archive fetched by resolved SHA only.
2. **EAS anchoring service** — new write path. Controls: throws without
   schema UID or signer key; never fabricates UID/tx hash; chain selected
   by explicit chainId (84532 default = Sepolia testnet).
3. **Contract binding** — new storage. Controls: owner-only, bind-once,
   zero-value reverts, supersession lineage checks; append-only (no
   existing function semantics changed; ABI additive).
4. **Demo compose profile** — new deployment surface. Controls: no
   secrets required or accepted; operator key explicitly empty; in-memory
   stores only. Production path untouched.
5. **SARIF merger** — parses untrusted tool output. Controls: defensive
   record checks at every hop; invalid documents become explicit
   unavailable entries; no execution of document contents.

## Red-team verdict for this mission

No new fail-open path was found: every new "cannot check / cannot
resolve / not configured" branch returns a refusal, an explicit verdict
(UNVERIFIABLE/INCOMPLETE), or an unavailable listing. The two deliberate
availability trades (GitHub resolution dependency; trivy DB download)
degrade to stated unavailable states, never to silent success.
