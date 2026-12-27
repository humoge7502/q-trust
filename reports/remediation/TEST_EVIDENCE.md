# Remediation Test Evidence

**Recorded:** 2026-12-27 12:50 UTC
**Scope:** local and GitHub CI evidence for the round-1 fixes, the round-2 QT-67 fix and the
documentation sync. No production deployment or testnet transaction is claimed.

## Environment

- Host: Windows, PowerShell 7, Node `v26.15.1`, npm `11.21.3`.
- Backend worktrees installed dependencies with `npm ci` (495 packages, 0 vulnerabilities).
- Local `NODE_ENV` is test/development; no live payment, webhook network, RPC, PostgreSQL or Redis
  integration is claimed for these three backend changes.

## Local commands and results

### QT-54 backend worktree (`C:/Users/shubh/Qtrust-qt54/backend`)

| Command | Result |
|---|---|
| `npm test -- tests/webhook-delivery.test.ts tests/webhook-serialization.test.ts tests/indexer.test.ts tests/webhook.test.ts` | **PASS** - 4 files, 27 tests passed |
| `npm test` | **PASS** - 67 files, 691 passed, 2 skipped |
| `npm run typecheck` | **PASS** |
| `npm run build` | **PASS** |
| `npm run lint` | **PASS with 11 pre-existing warnings**; 0 errors |
| `gitleaks protect --staged --redact --config .gitleaks.toml` | **PASS** - no leaks, ~10.8 KB scanned |

### QT-317 backend worktree (`C:/Users/shubh/Qtrust-qt317/backend`)

| Command | Result |
|---|---|
| `npx vitest run tests/production-enterprise.test.ts tests/dependency-discovery.test.ts tests/cto-auth.test.ts tests/test-harness.test.ts --reporter=dot` | **PASS** - 4 files, 11 tests; `Server listening` count = 0 |
| `npm test` run 1 | **PASS** - 66 files, 686 passed, 2 skipped |
| `npm test` run 2 | **PASS** - 66 files, 686 passed, 2 skipped |
| `npm run typecheck` | **PASS** |
| `npm run lint` | **PASS with 11 pre-existing warnings**; 0 errors |
| `gitleaks protect --staged --redact --config .gitleaks.toml` | **PASS** - no leaks, ~452 bytes scanned |

### Reproduction evidence for QT-317

Before the config change, the listener-suites run emitted
`Server listening at http://127.0.0.1:3001` for `production-enterprise.test.ts`. After
`QTRUST_STANDALONE=0` was pinned in Vitest, the same three listener suites plus the
test-harness regression emitted zero `Server listening` lines.

### QT-67 backend worktree (`C:/Users/shubh/Qtrust-qt67/backend`)

| Command | Result |
|---|---|
| `npm test -- tests/qt67-chain-read-failures.test.ts` | **PASS** - 12 tests passed |
| `npm test` | **PASS** - 66 files, 697 passed, 2 skipped |
| `npm run typecheck` | **PASS** |
| `npm run build` | **PASS** |
| `npm run lint` | **PASS with 11 pre-existing warnings**; 0 errors |
| `gitleaks protect --staged --redact --config .gitleaks.toml` | **PASS** - no leaks, ~13.9 KB scanned |

## GitHub Actions evidence

| PR | Head SHA | Workflow / run | Final check state |
|---|---|---|---|
| #329 | `bbc3de6588cfa611b717c527f1683bb13b4f64a8` | https://github.com/humoge7502/q-trust/actions/runs/52102558145 | **40 passed, 4 skipped, 0 failed, 0 pending** |
| #331 | `e3cfd4a78693c65cb8d0e6f672759754f0f534c6` | https://github.com/humoge7502/q-trust/actions/runs/52103813527 | **40 passed, 4 skipped, 0 failed, 0 pending** |
| #336 | `e4179f4554dba7b15ab34e2f8474db4b6316b300` | https://github.com/humoge7502/q-trust/actions/runs/52108676890 | **40 passed, 4 skipped, 0 failed, 0 pending** |

### Cancelled-check note

PR #329's first ABI job (job `161106664832`) had `conclusion=cancelled`; the ABI generation step
was skipped after checkout took about 13 minutes. It was not an ABI drift failure. The failed
job was rerun (`gh run rerun 52102558145 --failed`) and the rerun passed in 3m44s. Final PR #329
checks were all green.

## Limitations and non-claims

- QT-54 delivery-path tests mock DNS/HTTPS transport; no real external webhook receiver was
  contacted. The real `fanOut`/HMAC/body construction code is exercised.
- QT-67 tests mock the viem client and use Fastify injection; no live RPC endpoint was contacted.
- No production database integration, testnet transaction, contract deployment or deployment
  verification was performed in these changes.
- CI `CodeQL`, `Semgrep`, `gitleaks`, `Dependency Review`, `Slither`, `Solidity Tests`, and
  `ABI Bindings Match Forge Artifacts` ran on all three code PRs (#329, #331, #336), with the
  per-PR state shown in the table above.
- Tracker generation itself does not execute application tests; it records the live GitHub
  issue/PR state and the recorded round-1/QT-67 results above.
