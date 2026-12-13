# 15 — Adversarial Testing (Mission 4.2)

**Date:** 2026-12-13
**Method:** fresh-context security audit (read-only, traced code paths)
+ lead reproduction/verification + the expanded test suites. Scenarios
below are the ones actually exercised or traced this mission; inherited
4.1 scenarios are marked as such and were not re-claimed.

## Scenarios exercised in 4.2

| # | Attack / failure | Expected | Actual | Evidence |
|---|---|---|---|---|
| A1 | Verifier given **no attestationTime** (4.1 guard unreachable via CLI) | Refuse VALID | **INCOMPLETE** | New test `eas-verifier.test.ts` (missing + zero time) |
| A2 | Verifier given future-dated attestation (+3600s) | INVALID | **INVALID** (pre-existing test, still passing) | `eas-verifier.test.ts:195` |
| A3 | Contract: bind with `supersedes == attestationId` | Revert | **SelfSupersession** | `test_SelfSupersessionReverts` |
| A4 | Contract: bind a **revoked** attestation | Revert | **AttestationRevoked** | `test_BindRevokedAttestationReverts` |
| A5 | Contract: supersede a **revoked** predecessor | Revert | **SupersedesRevoked** | `test_SupersedeRevokedReverts` |
| A6 | Contract: double-supersession (branching chain) | Revert naming successor | **SupersedesMismatch(superseded, successor)** | updated unit test |
| A7 | Invariant fuzz: 100k calls incl. 1-in-4 supersession binds, revokes, stranger binds | Ghost == chain; revoked never Active; superseded reports Superseded | **PASS (6 properties, genuine binds)** | forge invariant run §07 |
| A8 | ML: checkpoint present but batch inference fails → fallback scores | Never stamped `method="ml"`; never decisive-flags | **Gated per-score** (`_last_score_used_fallback`) | code fix §06 S-1 (static; live device-fault injection not performed — stated honestly) |
| A9 | Scanner internal exception (temp-path text) reaching API caller | Generic message only | **`"archive scan failed"`**; detail stderr-only | `run_archive_scan.py` fix |
| A10 | SARIF digest across locales (ICU sort variance) | Identical digest | **Code-unit sort** | `sarif-multi-engine.ts` fix |
| A11 | EAS flat-selector encoding sent to live predeploy | Would revert (not corrupt) | **Nested selector confirmed in bytecode**; flat absent | live RPC §07 |
| A12 | Clean checkout, no `.env`, demo compose | Boots with zero secrets | **CONFIG_OK; healthy ≤8s** | §12 |

## Traced-only (audited, no live attack run in 4.2)

- Verifier empty-trust → INCOMPLETE; untrusted issuer → INVALID;
  wrong chain/schema → INVALID; missing chain → UNVERIFIABLE;
  decode failure → INCOMPLETE; revoked/expired/superseded precedence.
- repo-scan: host-pinned codeload, redirect re-checks, 3 MB cap,
  resolve-by-SHA self-match.
- Extraction: written-bytes budgets, traversal/link/FIFO/device refusal,
  zip-symlink mask (precedence verified by audit).
- did:web SSRF guards (DNS pinning, no redirects).
- Proxy invariant classes (public-read/public-compute/operator).

## Inherited from 4.1 (not re-run, not re-claimed)

15/15 verifier probes, extraction attack battery (16 checks), red-team
suite — recorded in `reports/mission_4_1/`. Suites that encode them
still pass inside the 4.2 backend/Python runs above where applicable.

## Known residual surfaces (documented, accepted)

- O(n) supersession scans in-contract (operator-bounded orgs) — gas
  griefing only by the org itself; future map-based redesign.
- Anonymous `/v1/certify/verify` trusts consumer-side pinning (did:key
  semantics) — §06 S-5.
- Static CSP tier keeps `'unsafe-inline'` on non-dynamic routes (TD-18,
  carried from Mission 2; dynamic routes use nonce + strict-dynamic).
- Session tokens: sliding expiry without absolute cap (carried known
  residual).
