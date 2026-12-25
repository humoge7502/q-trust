# Security Assessment

- **Branch:** `claude/qtrust-enterprise-operating-system`
- **Date:** 2026-12-24
- **Status:** `PARTIALLY COMPLETE` — every check below was executed this session. The
  absence of an independent penetration test and an external audit is a hard gap, not a
  formality.

## Rule applied to this document

A security claim appears here only if a command produced it. Where no command was run,
the row says `NOT PERFORMED`. This is why several rows read that way rather than `PASS`.

## 1. Executed checks

| Check | Command | Result | Exit |
|---|---|---|---|
| Secret scan (full history) | `gitleaks detect` | 387 commits, 254.63 MB — **no leaks found** | 0 |
| Backend production dependency audit | `npm --prefix backend audit --omit=dev` | **0 vulnerabilities** | 0 |
| Frontend production dependency audit | `npm --prefix frontend audit --omit=dev` | **2 advisories** (§2) | 1 |
| Backend typecheck | `npm --prefix backend run typecheck` | clean | 0 |
| Backend lint | `npm --prefix backend run lint` | 0 errors, 11 warnings (§3) | 0 |
| Python lint (verbatim CI contract) | `ruff check .` | **All checks passed!** | 0 |
| Backend tests | `npm --prefix backend test` | 685 passed, 2 skipped | 0 |
| Frontend tests | `npm --prefix frontend test` | 376 passed | 0 |
| Contract tests | `forge test --root contracts` | 249 passed, 0 failed | 0 |
| Python estate | `pytest` | 542 passed, 22 skipped, 0 failed | 0 |

Secret-scan coverage: 387 commits is the full reachable history of this branch, not a
working-tree-only scan. The `.gitleaks.toml` allowlist (68 lines) justifies every entry
inline, and the `dev-key-guard` CI job independently rejects the allowlisted Foundry dev
keys in non-test files — so the allowlist cannot mask a real misuse of them.

## 2. Open dependency advisories

Both sit in **production** dependency trees and both have a fix available, so neither is
a design constraint — they are upgrade work.

| Package | Severity | Advisory | Fix available |
|---|---|---|---|
| `hono` | low | AWS Lambda adapters place the `Host` header into the request URL without validation → path confusion behind an ALB | yes |
| `semver` | moderate | ReDoS in range parsing (`node-semver`) | yes |

**Honest scoping.** Q-Trust does not deploy on AWS Lambda and does not sit behind an ALB,
so the `hono` advisory is not reachable in the documented deployment topology. That is a
reason to schedule the upgrade, not a reason to mark it resolved. The `semver` ReDoS is
reachable anywhere untrusted version ranges are parsed; whether Q-Trust parses
attacker-supplied ranges was **not traced** this session, so it is recorded as an open
question rather than assumed either way.

## 3. The 11 lint warnings

All 11 are `@typescript-eslint/no-explicit-any`, in five files: `backend/src/routes/read.ts`
(4), `backend/src/routes/verify.ts` (4), `backend/src/routes/relay.ts` (1),
`backend/src/routes/scanner.ts` (1), `backend/src/services/indexer.ts` (1).

They are warnings and the lint gate passes on them. They are recorded here because a
security review cares about `any` at a trust boundary: an `any` crossing from parsed
external input into verification logic is where a type-level guard silently stops
existing. Each site was **not** audited for that property this session, so this is
follow-up work, not certified safe.

## 4. What was NOT done

Listed plainly, because omitting it would be the most misleading thing this document
could do.

| Not performed | Consequence |
|---|---|
| Independent penetration test | No adversarial assessment of the running system by a third party |
| External security audit | None exists; `SECURITY.md` states "no external audit yet" |
| SAST beyond lint | No CodeQL/Semgrep-class dataflow analysis |
| Python dependency audit | `pip-audit` not run — Python advisories are **unknown**, not clean |
| Container image scan | No Trivy/Grype scan of built images |
| On-chain contract audit | Contracts are testnet-only and unaudited |
| Load / abuse testing | No rate-limit or DoS testing against a live deployment |
| Live RPC verification | The evidence-anchor path needs a live RPC; not exercised |

"0 vulnerabilities" above is scoped precisely to *npm production dependencies of backend
and frontend*. It is not a statement about Python, containers, or the deployed system.

## 5. Contract-layer posture

`contracts/` holds 11 Solidity contracts (solc 0.8.24, `via_ir = true`). The test estate
is genuinely strong: **22 suites, 249 tests**, fuzz runs at 1000 iterations, and invariant
suites at 1000 runs / 100,000 calls / 0 reverts. One suite
(`ManifestBindingInvariantTest`) explicitly asserts that a run in which every bind failed
must **FAIL** rather than pass vacuously — a guard against the most common way invariant
suites lie.

That is a serious suite. It is also **not** an audit. Invariant testing raises confidence
that stated properties hold across the handler's action space; it cannot establish that
the stated properties are the right ones, and it does not cover economic or governance
attack surfaces. Mainnet deployment still requires explicit approval and independent
review, and nothing here changes that: the contracts remain testnet-only.

## 6. Secrets handling

- No credential, private key, or token was written into any file created this session.
- The one key-bearing artifact from the lifecycle trace (`hackathon/demo/out/passport.key`)
  was produced by the repository's own demo into a **gitignored** directory
  (`hackathon/demo/out/`, `.gitignore:289`), so it cannot be committed by accident.
- `.env` files were neither read nor modified.
- The gitleaks run above is the evidence for tree-wide secret hygiene; it found nothing
  across 254.63 MB.

## 7. Verdict

| Dimension | Status |
|---|---|
| Secret hygiene | `COMPLETE` — full-history scan clean, allowlist justified |
| JS dependency surface | `PARTIALLY COMPLETE` — 2 advisories, fixes available, neither blocking |
| Static analysis | `PARTIALLY COMPLETE` — lint + typecheck only; no SAST |
| Python supply chain | `NOT STARTED` — not audited |
| Adversarial testing | `NOT STARTED` — no pen test, no abuse testing |
| External audit | `REQUIRES EXTERNAL VALIDATION` — does not exist |
| Contract assurance | `PARTIALLY COMPLETE` — strong invariant suite, no audit, testnet only |

**Defensible summary:** the repository's own security invariants are enforced and tested,
and its secret hygiene is verified. Its defence against a determined external attacker is
unproven.
