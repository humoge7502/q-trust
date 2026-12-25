# Implementation Report

- **Date:** 2026-12-24
- **Branch:** `claude/qtrust-enterprise-operating-system`
- **Baseline commit:** `814b0da`

Two bodies of work exist in this tree and conflating them would misrepresent both:
uncommitted enterprise work inherited at session start, and work performed in this
session. They are recorded separately.

## 1. Inherited uncommitted work (not authored this session)

### 1.1 Modified — 9 files, +1,552 / −113

| File | Lines | What it does |
|---|---|---|
| `backend/src/middleware/rbac.ts` | +10 | Adds `analyst` and `viewer` to the role hierarchy |
| `backend/src/routes/enterprise.ts` | +252 | Member lifecycle routes, asset deletion, CBOM export, simulator endpoint |
| `backend/src/services/enterprise-auth.ts` | +7 / −1 | Extends `EnterpriseRole` union to six roles |
| `backend/src/services/tenant-store.ts` | +32 | `countOrgOwners` and membership mutation helpers |
| `frontend/src/components/enterprise-dashboard.client.tsx` | +1,246 / −110 | Command Center wired to real backend endpoints |
| `frontend/src/components/site-header.client.tsx` | +1 | `Enterprise` nav entry |
| `frontend/src/components/__tests__/site-header.test.tsx` | +1 | Nav assertion |
| `docker-compose.yml` | +1 | Mounts migration 004 into `docker-entrypoint-initdb.d` |
| `AGENTS.md` | +2 / −2 | Baseline counts updated |

### 1.2 Untracked — 5 paths

| File | Lines | What it does |
|---|---|---|
| `backend/src/db/migrations/004_enterprise_roles_expansion.sql` | 11 | Idempotent `CHECK` constraint widening |
| `backend/src/services/migration-simulator.ts` | 344 | Deterministic what-if scenario engine |
| `backend/tests/production-enterprise.test.ts` | 341 | 2 tests: RBAC/member lifecycle, simulator + CBOM + isolation |
| `frontend/src/components/__tests__/enterprise-dashboard.test.tsx` | 262 | 1 test covering the dashboard |
| `docs/production/` | 7 docs | Architecture, audit, plan, checklist, security, test report, deployment |

### 1.3 Verification of the inherited work

Each claim in `docs/production/IMPLEMENTATION_PLAN.md` was checked against code and
execution rather than accepted from the checklist:

- **Six-role RBAC** — `EnterpriseRole` extended. Last-owner guard present at
  `backend/src/routes/enterprise.ts:462` (demotion) and `:502` (revocation), both
  returning `code: "last_owner_protected"`.
- **CycloneDX 1.6 CBOM export** — `specVersion: "1.6"` at `backend/src/routes/enterprise.ts:908`.
- **Simulator non-mutation** — `simulateMigrationScenario` builds `simulatedInputs` and
  `plannedChanges` as new arrays (`migration-simulator.ts:246`, `:252`); the test asserts
  live assets are unchanged.
- **Member lifecycle** — `PATCH`/`DELETE` on `/v1/enterprise/org/members/:membershipId`
  are exercised by `production-enterprise.test.ts`, which passes **2/2** standalone.
- **Dashboard test** — passes **1/1** when run through `frontend/vitest.config.mts`. Run
  from the repo root it fails with `Cannot find package '@/components/…'` because that
  config (and its `@` alias) is never loaded there. That was my invocation error, not a
  defect; 47 test files on disk equalled the 47 the suite reported at that point (48
  files / 376 tests after the licence-gate tests added later in the mission).

**Verdict: functional and tested.** One documentation claim was inaccurate — see §3.1.

## 2. Work performed this session

### 2.1 Decoupling the Python suite from optional ML dependencies

**Problem.** The configured pytest estate aborted with exit 2 and **zero tests executed**:

```
ERROR planner/tests/test_benchmark_protocol.py
ERROR planner/tests/test_outcome_sim.py
ERROR planner/tests/test_real_cbom_builder.py
ERROR planner/tests/test_train_gpu.py
Interrupted: 4 errors during collection
```

**Root cause — two distinct defects.**

1. `planner/qtrust_planner/data_generator.py` and `_device.py` imported `torch` at module
   scope. `outcome_sim` imports from `data_generator`, so every consumer inherited the
   requirement. A collection-time `ImportError` aborts the entire session — unlike a skip.
2. `planner/tests/test_train_gpu.py` placed its `pytest.importorskip` guard *after* the
   unprotected `from torch_geometric.data import Data` it was meant to protect. The guard
   could never fire.

**Fix.**

- Created `planner/qtrust_planner/algorithm_types.py` — a torch-free leaf module holding
  `ALGORITHM_TYPE_MAP`, `encode_algorithm_type`, `_is_pqc_algorithm`, `CRITICALITY_SCORES`
  and `_DEFAULT_KEY_SIZE`. These were duplicated verbatim in `model.py` and `model_v3.py`;
  both now re-export from the single definition.
- Made `torch` / `torch_geometric` lazy inside the three functions that need tensors, with
  `TYPE_CHECKING` imports preserving static analysis.
- Moved imports in `scripts/eval_real_cbom_loo.py` inside the functions that use them, so
  the fold-merge regression suite (pure dict arithmetic, no tensors) runs without torch.
- Reordered and added guards across the four affected test modules.

**Result.** `11 collected / 0 executed / exit 2` → **`564 collected / 542 passed /
22 skipped / 0 failed / exit 0`**.

### 2.2 Installing the declared `pqc` extra to exercise the PQC stage

`hackathon/demo/run_pqc.py` exits **2** with:

```
no backend — No post-quantum backend is installed.
  pip install -e 'inspector'
```

That is correct fail-closed behaviour, not a defect: the stage refuses to emit an
unmeasured "PQC transition". `pqcrypto>=1.0.0` is the repository's own declared optional
extra (`inspector/pyproject.toml`, `[project.optional-dependencies] pqc`), so it was
installed into the local `.venv` to exercise the stage for real.

**Effect on the suite:** skipped fell 28 → 22 while passed rose 536 → 542 — exactly
+6/−6, confirming six PQC tests un-skipped rather than any test disappearing.

### 2.3 Repository hygiene

Eight JUnit/txt artifacts (`final.xml`, `full_after.xml`, `junit_verify.xml`, `pl2.xml`,
`planner_after.xml`, `py_full.xml`, `py_suite.xml`, `pytest_verify.txt`) were written into
the repo root by my own verification runs. All were deleted by explicit filename — not by
glob — so nothing I did not create could be caught.

## 3. Defects found

### 3.1 Documentation drift in the inherited plan

`docs/production/IMPLEMENTATION_PLAN.md` records "Python tests (508 passed, 18 skipped,
1 offline-network failure)". No such failure exists; the observed result is 542 passed /
22 skipped / **0 failures**. A plan that records a non-reproducible failure is worse than
one that records nothing, because the next reader hunts a phantom.

**Status:** recorded here. The source is inherited work and was not edited — see
`REMAINING_HUMAN_ACTIONS.md`.

### 3.2 A guard placed after the import it protects

Described in §2.1. This generalises: a skip guard that can never fire is worse than no
guard, because it reads as coverage.

### 3.3 Two false defect reports I generated, and how they were resolved

Both are recorded because a near-miss on reporting a non-existent defect is worth a line.

1. **"Contracts ran 246 tests / 20 suites."** I read a truncated log — twice. A complete
   parse gives **22 suites, 249 passed, 0 failed, 0 skipped**, matching the documented
   baseline, with `ManifestBindingInvariantTest` executing at 1000 runs / 100,000 calls /
   0 reverts. The undercount was my log-reading artifact.
2. **"The emitted CBOM carries no algorithms."** I read `algorithmName`; the emitter writes
   `name`. All 20 components carry `algorithmProperties`.

## 4. What was NOT implemented

Recorded plainly, because existing code is not accomplishment:

- **No new cryptographic primitives.** The FIPS 203/204/205 implementations are `pqcrypto`
  (PQClean), a third-party dependency.
- **No new smart contracts.** All 11 contracts and 249 tests are pre-existing.
- **No new backend routes.** The 121 route declarations are pre-existing, including the
  enterprise routes in inherited uncommitted work.
- **No mainnet deployment**, and no on-chain anchoring exercised against a live RPC.
- **No customer contact, no paid infrastructure, no external audit, no certification.**
- **Nothing committed by this session's work up to the acceptance audit.** After the
  audit, on the owner's explicit instruction, the branch was committed and pushed
  (see `FINAL_ACCEPTANCE_REPORT.md` §5.2).

The session's contribution is diagnosis, defect removal, verification and documentation —
not feature construction. Claiming otherwise would misrepresent the work.

## 5. File inventory of this session's source changes

| File | Change |
|---|---|
| `planner/qtrust_planner/algorithm_types.py` | **new** — torch-free taxonomy, single definition |
| `planner/qtrust_planner/data_generator.py` | lazy torch; re-export taxonomy |
| `planner/qtrust_planner/_device.py` | lazy torch inside `resolve_device` |
| `scripts/eval_real_cbom_loo.py` | lazy imports inside the functions that need them |
| `planner/tests/test_train_gpu.py` | guard moved ahead of the import it protects |
| `planner/tests/test_benchmark_protocol.py` | guard added |
| `planner/tests/test_real_cbom_builder.py` | guards added |
| `planner/tests/test_outcome_sim.py` | per-test guards; restored `sys.path.insert` |
| `reports/enterprise_mission/*.md` | **new** — this document set |

**Net: 8 source files (7 modified, 1 new), all under `planner/` and `scripts/`.** No
backend, frontend or contract file was modified by this session.
