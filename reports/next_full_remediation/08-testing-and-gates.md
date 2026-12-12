# 08 — Testing & Quality Gates (Phase summary; §20 gate map)

## Local gates run (Mission 2, after final changes unless noted)

| Gate | Result |
|---|---|
| Backend unit (vitest) | **423 passed / 2 skipped** (32 files) |
| Backend typecheck (`tsc --noEmit`) | clean |
| Frontend unit (vitest) | **339 passed** (46 files) |
| Frontend lint (eslint) | clean |
| Frontend typecheck | clean |
| Frontend production build | **rc=0** (×3 rebuilds; 21 static pages) |
| Forge (solidity) | **225 passed / 0 failed** (20 suites) |
| SDK pytest | **102 passed / 1 skipped** |
| Inspector | **327 passed / 13 skipped** (local venv; the earlier py3.15 torch_geometric env failure did not block this suite) |
| ABI regen idempotence | second run: identical diff stat (no-op) |

## Runtime / browser gates (production servers, this machine)

- CSP tiers: headers captured; hydration verified on `/certify` (27 nonced scripts),
  `/v` (24), `/scanner` (static tier) — `evidence/csp-verification.txt` + screenshots.
- Anon operator routes: HTTP 403 `operator_key_required` via prod proxy; public health 200.
- G-9/G-10: curl 503 shape on two routes; browser snapshot + screenshot of the
  not-configured state — `evidence/verify-not-configured.jpg`.
- Route sweep: 12 routes HTTP 200, 1.5–11.6 ms local (baseline only; no optimization claimed).

## CI gate (PR #185)

35 checks: build/test/lint/typecheck/e2e (Playwright), Solidity Tests, Slither, halmos,
CodeQL (js-ts + python), Semgrep SAST, gitleaks, Python dependency audits (inspector/sdk),
checkpoint-manifest verification, metric-consistency gate, ABI-bindings gate.
Final tally on latest HEAD: **34 pass / 3 skipping / 0 fail** — nothing is reported green
that was not run.

Env-gated skips (expected, not failures): Basescan verification, Go-live preflight,
TLS/SSH endpoint scan. These require owner-held credentials/endpoints.

## Honesty notes

- Tests that were not executed are never reported as passed (inspector suite was in fact run locally: 327p/13s).
- The two Mission-1 subagent hallucinations are recorded in §01; every Mission-2 agent
  claim used for a fix was reproduced first-hand before landing.
