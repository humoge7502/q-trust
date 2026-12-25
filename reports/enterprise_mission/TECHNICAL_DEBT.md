# Technical Debt

- **Branch:** `claude/qtrust-enterprise-operating-system`
- **Date:** 2026-12-24
- **Basis:** every item is either measured in this session or read directly from source.
  Nothing is listed on the strength of a code comment or a roadmap.

## 0. A correction, recorded before the list

Earlier in this session I reported "3 genuine TODO/FIXME markers in `src/`". That was
wrong. A verbatim read of all three hits shows every one is a substring false positive of
my own loose pattern:

| Reported hit | What it actually is |
|---|---|
| `backend/src/services/vc.ts:130` | `\uXXXX` — an escape sequence named in a comment about escaping |
| `inspector/qtrust_inspector/ast_scanner.py:90` | `PYCRYPTODOME_CIPHERS` — `PYCRYP` + `TODO` + `ME` |
| `inspector/qtrust_inspector/ast_scanner.py:297` | the same identifier, referenced |

**Genuine TODO/FIXME/HACK/XXX markers in source: 0.**

A repository with zero debt markers is not a repository with zero debt — it is a
repository whose debt is not annotated. The measured items below are the substance; the
marker count is a curiosity that a careless document would have inflated into a finding.

## 1. Lint debt — 11 `no-explicit-any` warnings (MEASURED)

`npm --prefix backend run lint` → **0 errors, 11 warnings**, exit 0.

| File | Line(s) | Count |
|---|---|---|
| `backend/src/routes/read.ts` | 276 (×2), 338 (×2) | 4 |
| `backend/src/services/verify.ts` | 220, 257, 393, 637 | 4 |
| `backend/src/routes/relay.ts` | 163 | 1 |
| `backend/src/routes/scanner.ts` | 479 | 1 |
| `backend/src/services/indexer.ts` | 222 | 1 |

**Severity:** LOW. `tsc --noEmit` exits 0, so each `any` compiles deliberately; these are
JSON-boundary escape hatches, not runtime defects.

**Why it is still listed.** Four of the eleven sit in `verify.ts`, the file implementing
verification — the component whose whole job is fail-closed judgement. An `any` at a trust
boundary is where a type-level guard quietly stops existing. Each site was **not** audited
this session for that property, so this is follow-up work, not a clean bill.

## 2. Dependency advisories (MEASURED)

`npm audit --omit=dev`:

| Scope | Findings |
|---|---|
| backend (production) | **0** |
| frontend (production) | **2** — 1 low, 1 moderate |

- `hono` (low) — AWS Lambda adapter places the `Host` header into the request URL without
  a check → path confusion behind an ALB. Fix available.
- `semver` (moderate) — ReDoS in range parsing. Fix available.

**Reachability, stated honestly.** Q-Trust's backend is Fastify on Render, not Hono on
Lambda, so the `hono` advisory is not reachable in the shipped topology. Whether any route
parses an attacker-supplied semver range was **not traced**, so the `semver` exposure is
an open question rather than a dismissal. Both have fixes; take them at the next refresh.

## 3. Contract asymmetry — `QTrustGovernance` has no pause guard (MEASURED)

Inheritance scan of `contracts/src`:

| Contract | `is Pausable` | `whenNotPaused` |
|---|---|---|
| AssetRegistry | yes | 4 |
| AuditRegistry | yes | 2 |
| ComplianceAttestation | yes | 5 |
| EvidenceRegistry | yes | 3 |
| MigrationRegistry | yes | 3 |
| PolicyCommitment | yes | 2 |
| RevocationAnchor | yes | 4 |
| SchemaRegistry | yes | 4 |
| TrustAnchorRegistry | yes | 4 |
| VendorRegistry | yes | 5 |
| **QTrustGovernance** | **no** | **0** |

Ten of eleven contracts can be halted. The governance contract — which owns proposal
creation, voting and execution — cannot.

This may be deliberate: a pausable governor can itself be captured by pausing it, and many
designs accept that trade. But the intent is **undocumented**, and an undocumented security
asymmetry is indistinguishable from an oversight.

**Action (owner):** state the intent in `QTrustGovernance.sol` and
`docs/SECURITY_THREAT_MODEL.md`. If intentional, the reasoning belongs in the source; if
not, it is a live gap. Not a deployment blocker — no mainnet deployment exists.

## 4. Process-local JWT revocation without Redis (OBSERVED AT RUNTIME)

The backend suite emits this unprompted:

```
[QTRUST_PROCESS_LOCAL_FALLBACK] Warning: JWT revocation is process-local because
Redis is not configured; configure QTRUST_REDIS_URL for multi-instance deployments
```

Correct engineering — it warns loudly rather than degrading silently. The debt is
operational: a multi-instance deployment **must** set `QTRUST_REDIS_URL`, or a token
revoked on instance A stays valid on instance B until natural expiry.

**Action:** `DEPLOYMENT_GUIDE.md` makes `QTRUST_REDIS_URL` mandatory for any topology with
more than one backend replica.

## 5. Torch coupling at module scope (FIXED THIS SESSION)

Recorded because it regresses silently.

`planner/qtrust_planner/data_generator.py` and `_device.py` imported `torch` at module
scope. Every importer inherited it — including `outcome_sim.py`, whose own graph builder
imports torch lazily and correctly. On a host without the optional ML wheels the configured
pytest estate aborted with **exit 2 and zero tests executed**
(`Interrupted: 4 errors during collection`), because a collection-time `ImportError` kills
the session rather than skipping.

**Fix:** extracted the torch-free taxonomy into `planner/qtrust_planner/algorithm_types.py`
(a leaf module with no third-party imports); moved torch to lazy imports inside the three
functions that need a tensor; moved `pytest.importorskip` guards **ahead of** the imports
they protect.

**Result:** 564 collected / 542 passed / 22 skipped / 0 failed / exit 0 on a torch-absent
host. `ruff check .` exit 0.

**Residual risk:** the guard ordering in `test_train_gpu.py` is load-bearing and
non-obvious. An author who "tidies" the imports back above the guard re-breaks the whole
session. Documented in-file.

## 6. A coverage gap I nearly reported that did not exist (RESOLVED)

Two truncated reads of my own forge log produced "20 suites / 246 tests" against a
documented 249/22. The complete log shows **22 suites / 249 passed / 0 failed**, with
`ManifestBindingInvariantTest` running 1000 runs × 100 calls, 0 reverts.

**Lesson applied:** a log tail is not evidence of a total. Count from the complete artifact
or not at all. This class of error — mine, not the repository's — produced three false
defect reports this session.

## 7. Frontend test invocation fragility (LOW, by design)

`frontend/vitest.config.mts` declares the `@` alias. Running vitest against a frontend test
from the **repo root** fails with `Cannot find package '@/components/...'` because that
config is never loaded.

Not a defect — it is why the documented command is `npm --prefix frontend test`. Recorded
because I mis-diagnosed it as a broken test file before re-running it correctly (1 passed
through the frontend config).

## 7.1 Frontend suite flakes under full parallelism (LOW, open)

With the default worker pool on this machine, one full-parallel `vitest run` terminated a
worker for timeout and failed one animation-dependent test
(`migration-race.test.tsx` → "Unable to find role=button and name 'Replay the race'"), and
a later default-parallel run terminated two more workers (`workflow-story.test.tsx`,
`trust-ledger.test.tsx`) while still reporting every test passed. Both files pass in
isolation, a run at `--maxWorkers=2` is green, and a second default-parallel run was green.

The suite is 48 files / 376 tests at the time of writing. `vitest.config.mts` already
raises `testTimeout` to 15 s to absorb the documented flake pattern; this instance is
worker-termination under load rather than a short test timeout, so it is recorded here
rather than silently absorbed. CI is not affected on the evidence available — this is a
local-machine observation — but a suite that reports green while its pool logs terminations
is a fact worth carrying.

## 8. Structural debt without a marker

| Item | Why it is debt |
|---|---|
| No coverage measurement in CI | The 80% target is unverified; no `--cov` gate exists |
| No Python dependency audit | `pip-audit` absent; Python advisories are unknown, not clean |
| Single-writer evidence ledger | No consensus on leaf ordering across concurrent writers |
| No HSM-backed key store | `secret-box.ts` seals secrets, but no rotation drill has been run |
| No supply-chain verification for `pqcrypto` | PQClean wheels are trusted by provenance assumption |
| Bench directory in repo | `hackathon/demo/out/_bench/` is mine, gitignored, and can be deleted |

## Summary

| # | Item | Severity | Status |
|---|---|---|---|
| 1 | 11 `no-explicit-any` warnings, 4 in `verify.ts` | LOW | Open |
| 2 | 2 frontend production advisories, fixes available | LOW/MOD | Open |
| 3 | `QTrustGovernance` pause asymmetry, undocumented | MEDIUM | Needs owner intent |
| 4 | Process-local JWT revocation without Redis | OPS | Documented |
| 5 | Torch module-scope coupling | **HIGH** | **Fixed this session** |
| 6 | ManifestBinding "gap" | — | Resolved; no defect existed |
| 7 | Frontend test invocation | LOW | Documented |
| 7.1 | Frontend suite flakes under full parallelism (worker timeout) | LOW | Open |
| 8 | Six unmarked structural items | MEDIUM | Open |

**Only item 5 is claimed fixed, because it is the only one whose fix was executed and
re-measured.**
