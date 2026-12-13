# 06 — Security & Verifier (Mission 4.2)

**Date:** 2026-12-13
**Method:** fresh-context read-only security audit (sec-audit) + lead
verification of every finding in source before fixing. Verdicts below are
the lead's, after reproduction/reading.

## Findings and dispositions

### S-1 (P2, CONFIRMED → FIXED) — Hash-fallback scores misstamped as real ML
`qtrust_ai/discovery/code_detector.py`. With a checkpoint loaded, a per-batch
inference exception silently substituted hash pseudo-scores, but
`ml_is_real` only checked checkpoint presence — so findings were stamped
`method="ml"` and the decisive branch could flag on a hash score.
**Fix:** per-call `_last_score_used_fallback` tracking; decisive branch and
stamp now require actual inference success. Regression class covered by the
existing provenance suite (no-checkpoint path) + code-level gate (the
checkpoint-failure path needs a device fault to exercise live; the flag is
set on every fallback path statically — see §05).

### S-2 (P2, CONFIRMED → FIXED) — Future-dating guard unreachable via CLI
`verify-assessment.ts` dropped `attestationTime`; `assessment-verifier.ts`
treated missing as "skip". A future-dated attestation verified VALID through
the shipped CLI.
**Fix:** CLI parses the field; verifier refuses VALID without a chain time
(INCOMPLETE). Test added (`eas-verifier.test.ts`, missing-time case).

### S-3 (P3, CONFIRMED → FIXED) — Internal exception text leaked to callers
`run_archive_scan.py` forwarded `f"scan failed: {exc}"` (temp paths,
internals) through `repo-scan.ts` into 503 responses.
**Fix:** generic caller message; detail to stderr only.

### S-4 (P3, CONFIRMED → FIXED) — Locale-dependent SARIF sort
`localeCompare` ordering can differ across ICU environments → different
`findings_digest` for identical findings.
**Fix:** code-unit comparison. Related: identity-mismatch engines now
surface `identity_mismatch` per-run + `identity_mismatches` total.

### S-5 (P3, design caveat → DOCUMENTED, no change)
Anonymous `/v1/certify/verify` accepts unpinned self-consistent bundles.
This is documented did:key semantics (pinning is consumer-enforced);
`valid: true` means "self-consistent", not "trusted issuer". No code
change — the semantics are stated in `certification.ts` and the runbook.
Recorded here so judges/consumers do not over-read the endpoint.

## Areas audited with NO findings (fail-closed confirmed)

- **Verifier trust policy:** empty issuer list → INCOMPLETE; hex
  normalization symmetric; schema/chain/issuer compared post-lowercase;
  missing chain view → UNVERIFIABLE; decode failure → INCOMPLETE;
  revocation/expiration/supersession all fail closed. Headline: **no
  fail-open path** in the verifier besides the (now closed) S-2 gap.
- **Manifest forgery:** `assessment_id` recomputed from identity fields;
  digest over full canonical JSON.
- **repo-scan fetch:** codeload host pinned, redirects re-checked
  (host+protocol, ≤3 hops), resolve-first fail-closed with SHA-40
  self-match, 3 MB streaming cap, API-key + rate-limit on the route.
- **Extraction budget:** actual written bytes charged per chunk (per-file +
  total), partials unlinked, traversal/`..`/absolute/NUL refused,
  links/FIFOs/devices skipped; zip symlink mask precedence verified.
- **ML mislabel leftovers:** repo-wide grep — single stamp site
  (`code_detector.py:938`), now correctly gated (S-1).
- **did:web (vc.ts):** host grammar, private/reserved-IP DNS rejection,
  pinned-address connect, no redirect following — SSRF guards intact.
- **Error leakage elsewhere:** certification verify generic reasons;
  hosted scanner generic 500; 422 details caller-input-derived only.

## Threat-model deltas (vs T-1…T-9)

| ID | Change in 4.2 |
|---|---|
| T-1 declared-size budget | Unchanged (written-bytes, verified again) |
| T-2 commit pinning | Unchanged (resolve-by-SHA, verified again) |
| T-3 scanner compromise | Unchanged; verifier S-2 closure strengthens the independent-check story |
| T-4 issuer key bundles | Unchanged (90 d + revocation root) |
| New | **Self-supersession/cycle griefing** closed in contract (§07) |
| New | **Vacuous invariant suite** closed — binds now genuinely fuzzed |

## Verification

Backend 471 passed (incl. new missing-time test) · forge 236/236 ·
Python 196/0-fail (qtrust_ai+scanner+sdk) · inspector torch tests pass ·
frontend 339 + production build. Docker stack rebuilt + healthy (§12).
