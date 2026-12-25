# Testing and Benchmark Report

- **Branch:** `claude/qtrust-enterprise-operating-system`
- **Date:** 2026-12-24
- **Status:** `PARTIALLY COMPLETE` — every gate listed as run is green and was observed
  this session. Coverage percentage and on-chain execution were **not** measured and are
  labelled accordingly.

Every count below came from a command executed in this session. Exit codes were captured
to a file, never through a pipeline — `cmd | tail` returns `tail`'s status and silently
reports success on failure, which cost me one false "exit 0" earlier in this work.

## 1. Suite results

| Suite | Command | Observed | Documented | Match |
|---|---|---|---|---|
| Backend | `npm --prefix backend test` | **685 passed, 2 skipped** (687) · 65 files · 539 s · exit 0 | 685/2 | ✅ |
| Frontend | `npm --prefix frontend test` | **376 passed** · 48 files · exit 0 | 376 | ✅ |
| Contracts | `forge test --root contracts` | **249 passed, 0 failed, 0 skipped** · 22 suites · exit 0 | 249/249 | ✅ |
| Python (configured estate) | `python -m pytest` | **542 passed, 22 skipped** (564) · exit 0 | — | ✅ |
| Python (4-package subset) | `pytest qtrust_ai scanner-service inspector sdk` | **509 passed, 18 skipped** (527) | 509/18 | ✅ |

```
Backend   Test Files  65 passed (65)   Tests  685 passed | 2 skipped (687)
Frontend  Test Files  48 passed (48)   Tests  376 passed (376)
Contracts suites=22  passed=249  failed=0  skipped=0
```

The 2 backend skips are pre-existing and documented in `AGENTS.md`; neither is a
consequence of any change in this mission.

**Frontend file count is complete, not merely self-consistent.** An independent disk
census (`find frontend/src -name '*.test.ts*'`) reports **48** files, equal to the 48 the
runner reports. A runner that silently dropped a file would show a lower number here.

The frontend figure was **re-measured after this mission added the licence-gate tests**:
one new file, `frontend/src/__tests__/licence-gate.test.ts`, 28 tests. The earlier
recording was 47 files / 348 tests, and 47 + 1 = 48 files and 348 + 28 = 376 tests
reconcile exactly. A full-parallel run on this machine once flaked — one worker was
terminated for timeout and one animation-dependent test failed — while both files pass in
isolation and a re-run at `--maxWorkers=2` and a second default-parallel re-run were both
green (48 files, 376 tests). The number recorded here is the green measurement.

**Contract invariants ran at real depth.** `ManifestBindingInvariantTest` executed at
**1000 runs / 100,000 calls / 0 reverts**, exercising `attestAs`, `bind` and `revoke`.
`RegistryInvariantTest` ran at the same depth. `foundry.toml` sets
`[invariant] fail_on_revert = true`, so a reverting handler fails the campaign rather than
being skipped.

## 2. Static gates

| Gate | Command | Result |
|---|---|---|
| Backend typecheck | `npm --prefix backend run typecheck` | **exit 0**, clean |
| Backend lint | `npm --prefix backend run lint` | **exit 0** — 0 errors, 11 pre-existing `no-explicit-any` warnings |
| Python lint | `ruff check .` (verbatim CI command) | **exit 0** — "All checks passed!" |
| Secret scan | `gitleaks detect` | **exit 0** — no leaks, 387 commits / 254.63 MB |

The 11 eslint warnings sit in `read.ts`, `relay.ts`, `scanner.ts`, `indexer.ts` and
`verify.ts` — files this mission did not touch. They are carried into `TECHNICAL_DEBT.md`
rather than ignored.

The Python lint result is load-bearing. Baseline was confirmed with
`git show HEAD:<file> | ruff check --stdin-filename <file> -` → "All checks passed!" on all
seven touched files **before** any edit. Every finding that appeared mid-session was
therefore provably mine, and all ten were fixed.

## 3. The collection-abort defect — found and fixed

The substantive engineering finding of this session.

**Symptom.** The configured pytest estate aborted with **exit 2 and zero tests executed**:

```
ERROR planner/tests/test_benchmark_protocol.py
ERROR planner/tests/test_outcome_sim.py
ERROR planner/tests/test_real_cbom_builder.py
ERROR planner/tests/test_train_gpu.py
Interrupted: 4 errors during collection
```

**Root cause — three compounding defects.**

1. `planner/qtrust_planner/data_generator.py` imported `torch` at module scope, so every
   importer inherited a hard torch requirement.
2. `planner/qtrust_planner/_device.py` did the same.
3. `planner/tests/test_train_gpu.py` placed its `pytest.importorskip` guard **after** the
   unguarded `from torch_geometric.data import Data`, so the guard could never fire.

A collection-time `ImportError` aborts the entire session — materially different from a
skip. That is why the failure produced zero executed tests rather than four failures.

**Fix.** Extracted the torch-free taxonomy into a new leaf module
`planner/qtrust_planner/algorithm_types.py` (single definition; `model.py` and
`model_v3.py` previously held verbatim duplicates and now re-export it); made torch lazy
in `data_generator.py`, `_device.py` and `scripts/eval_real_cbom_loo.py` with
`TYPE_CHECKING` blocks preserving static analysis; moved the guard ahead of the import it
protects and added equivalent guards to the other two modules.

**Result:** `0 executed / exit 2` → **564 collected / 542 passed / 0 failed / exit 0**.

**A second defect, of my own making, caught by arithmetic.** I first placed
`pytestmark = pytest.importorskip("torch")` in the `TestOutcomeGraph` **class body**. That
raises `Skipped` at collection time and discards the entire module — silently deleting 26
pure-Python tests. It was caught because collected fell 564 → 537 while skips rose only 1:
`+1` cannot explain `−27`. Guards were moved inside the two test functions that actually
need tensors.

This defect class — a guard placed where it *suppresses* coverage rather than scoping it —
is why the pass/skip arithmetic is recorded above and not just the totals.

**Skip movement, explained.** Skips went 28 → 22 and passed 536 → 542 between two runs.
The delta is exactly **+6 / −6**: installing `pqcrypto` (the package's own declared `pqc`
extra) un-skipped six PQC tests. No test vanished.

## 4. Lifecycle trace — executed, not inferred

Run through the repository's own harness in `hackathon/demo/`. All three stages exit 0.

| Stage | Observed |
|---|---|
| ① DISCOVER | 20 cryptographic assets — `tls_certificate` (8), `private_key` (8), `source_crypto_usage` (4) |
| ② SCORE | all 20 asymmetric assets `broken`; priority 100 → 84; named replacements |
| ③ COMPLY | NIST SP 800-131A **61.5%** (16/26); CNSA 2.0 **0.0%** (0/60) |
| ④ PLAN | 5 phases; 28.0 engineer-days; $33,600 at $1,200/day |
| ⑤ ATTEST | 21 evidence leaves; Merkle root `0x9fe479da43cee5d43bd8f62b7fd2bd81…`; DID issuer |
| ⑥ VERIFY | structure · digest · Merkle · Ed25519 · validity window — all PASS |
| ⑦ TAMPER | one field changed → `bundle valid = False` |

**CBOM artifact.** `out/cbom.json`: `bomFormat: CycloneDX`, `specVersion: 1.7`,
20 components, all typed `cryptographic-asset`, all 20 carrying
`cryptoProperties.algorithmProperties`.

Note the version split: the **demo harness emits 1.7**, the **enterprise route emits 1.6**
(`backend/src/routes/enterprise.ts:908`). Both are valid CycloneDX; they are different
producers, and the distinction is recorded rather than blurred.

### PQC layer with a real backend

The stage first exited **2** with the exact remediation text, because no PQC backend was
installed. That is correct fail-closed behaviour — it refuses rather than emitting an
unmeasured "transition". Installing the declared extra (`pqc = ["pqcrypto>=1.0.0"]`) let
it run:

| Algorithm | Standard | Artifact | Sign/encaps | Verify |
|---|---|---|---|---|
| RSA-2048 | PKCS#1 v1.5 / FIPS 186-5 | 256 B | 0.60 ms | 0.02 ms |
| ECDSA-P256 | FIPS 186-5 | 71 B | 0.03 ms | 0.07 ms |
| ML-KEM-768 | FIPS 203 | 1,088 B | 0.19 ms | 0.24 ms |
| ML-DSA-65 | FIPS 204 | 3,309 B | 8.84 ms | 0.19 ms |
| SLH-DSA-SHA2 | FIPS 205 | 7,856 B | 309.17 ms | 0.31 ms |

Every row passed roundtrip, tamper-rejection and wrong-key-rejection; RSA-2048, ML-KEM,
ML-DSA and SLH-DSA also matched FIPS artifact sizes. Signature cost 256 B → 3,309 B =
**12.93×**. Passport scored **25.0/100 (Critical)**, and editing the score by one tenth
broke the seal.

### What the trace does not prove

- Tamper detection validates the **digest binding**, not the on-chain anchor. Anchoring
  needs a funded RPC and was **not** exercised.
- The estate is **synthetic**, generated by `build_estate.py`. It exercises the pipeline
  faithfully; it is evidence about no real organisation.
- No customer, certification, audit or deployment is implied.

## 5. The measurement error I made, and how it was caught

Two forge runs reported **246 / 20 suites** against a documented **249 / 22**, while a
static census counted **247** `function test*` across 26 files — three mutually
inconsistent numbers.

Neither was published. `forge test --list` established what Foundry actually discovers,
and a complete untruncated run was captured.

**Resolved:** the 246/20 figures came from **truncated reads of a log I had already
written**. The complete run reports **22 suites / 249 passed / 0 failed / 0 skipped**, and
`ManifestBindingInvariantTest` — the suite I had provisionally suspected was not
executing — appears in it at full invariant depth. The static count of 247 is lower
because a regex over `function test*` does not match `invariant_*` functions, which
Foundry counts as tests: the static count was the wrong instrument, not evidence of a
missing suite.

The lesson: a number I computed must be re-derived from a complete artifact before it
enters a report. The documentation was right; my intermediate reading was wrong.

## 6. A test that "failed" because I invoked it wrong

`frontend/src/components/__tests__/enterprise-dashboard.test.tsx` failed in isolation
with `Cannot find package '@/components/enterprise-dashboard.client'` and reported
`no tests`.

Investigated rather than dismissed: the `@` alias is declared **only** in
`frontend/vitest.config.mts`. Running vitest from the repository root never loads that
config, so the alias does not exist. Re-run through the frontend's own config:
**1 file passed, 1 test passed, exit 0**.

The test was never broken; my invocation was. Recorded because "test failed" and "I ran
the test wrong" are indistinguishable in a summary line.

## 7. Benchmark results

Full detail, environment and methodology are in `PERFORMANCE_REPORT.md`. Headline values
measured this session:

| Measurement | Value | Control |
|---|---|---|
| Scan throughput (detection-positive input) | 1,039 KiB/s · 28,536 lines/s | positive control found 2 findings; empty control found 0 |
| ML-DSA-65 signature vs RSA-2048 | 12.93× | FIPS size conformance verified |
| Backend suite wall clock | 539.12 s | — |
| Python suite wall clock | 32.8 s | — |

A faster 3,157 KiB/s figure measured on inert text was **withdrawn**: with zero findings on
the benchmark and zero on an empty control, it timed file I/O, not the product.

## 8. Coverage — not measured

`pytest --cov` was **not** run to a percentage, and no coverage figure appears anywhere in
this mission's documents. The project's 80% target is therefore **unverified** and is
carried in `TECHNICAL_DEBT.md` and `REMAINING_HUMAN_ACTIONS.md` rather than asserted.

## 9. Summary

| Claim | Status |
|---|---|
| All four suites pass | `COMPLETE` — observed, exit 0 |
| Counts match documentation | `COMPLETE` — all four |
| Python collection abort fixed | `COMPLETE` — 0 executed → 564 collected |
| Lifecycle runs end to end | `COMPLETE` — 7 stages, all exit 0 |
| PQC measured against real primitives | `COMPLETE` — FIPS 203/204/205 sizes verified |
| On-chain anchoring exercised | `NOT STARTED` — needs funded RPC |
| Coverage ≥ 80% | `REQUIRES EXTERNAL VALIDATION` — not measured |
| Real-world estate validated | `REQUIRES EXTERNAL VALIDATION` — synthetic only |
