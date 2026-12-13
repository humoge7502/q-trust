# 05 — Implementation Report (Mission 4.2)

**Date:** 2026-12-13
**Branch:** `release/mission-4-2-final-polish`
**Status key:** Implemented / Locally tested / Mocked / Testnet tested /
Externally verified / Production deployed / Owner action required — used
throughout this package. Nothing below claims a higher status than earned.

## What changed in 4.2 (all locally tested unless noted)

### Contracts — `ComplianceAttestation.sol` (ManifestBinding guards)
1. **Self-supersession blocked.** `bindAssessmentManifest(X, …, supersedes=X)`
   now reverts `SelfSupersession(X)`. Before: it stored, then
   `getAssessmentStatus(X)` reported Superseded forever for the live record.
2. **Revoked targets cannot be bound.** Binding a revoked attestation reverts
   `AttestationRevoked(id)` ("bound" must never coexist with Revoked).
3. **Revoked predecessors cannot be superseded.** Reverts
   `SupersedesRevoked(supersedes)`.
4. **`SupersedesMismatch` args fixed.** Was `(supersedes, <same value>)`
   (both sides equal by loop condition); now `(supersededId, existingSuccessorId)`,
   so the revert actually names the conflicting successor.
5. **Authoritative-view documentation.** `getAssessmentStatus` doc now states
   it is authoritative for bound assessments; `isComplianceValid` /
   `getOrgComplianceStatus` are legacy score views that ignore supersession.
- Verified: unit tests `test_SelfSupersessionReverts`,
  `test_BindRevokedAttestationReverts`, `test_SupersedeRevokedReverts` added;
  double-supersession expectation updated. **236/236 forge tests pass.**

### Invariant harness — was vacuous, now real
Root cause found by the new anti-vacuity check: attestation IDs derive from
`(orgDid, framework, score, totalRules, block.timestamp)`. The handler varied
only `evidenceHash` (not in the preimage) and `score` by `seed % 20`, so at
constant invariant timestamps ~every attest collided (`DuplicateAttestation`)
and **zero binds ever succeeded across four missions of "passing" invariants.**
Fixes:
- `attestAs` now spans the full seed range (score 0–100, totalRules 10–99)
  so IDs are distinct per (org,seed) without relying on timestamps.
- `bind` fuzzes a non-zero `supersedes` 1-in-4 (previously always `bytes32(0)`
  — supersession had zero coverage).
- New invariants: call-count-gated anti-vacuity (`bindSuccesses > 0` after
  50 calls) and superseded-status correctness (named enum values).
- Result: 33k calls/action with genuine binds + supersessions. **PASS.**

### Verifier — future-dating guard made reachable
- `verify-assessment.ts` CLI now parses `attestationTime` from the
  attestation file (it built the chain view without it, so the 4.1
  future-dating check was unreachable on the shipped path).
- `assessment-verifier.ts`: missing/zero `attestationTime` → **INCOMPLETE**
  refusal instead of skipping the freshness check. A real EAS attestation
  always carries a chain time, so this costs nothing legitimate.
- Test added: missing-time → INCOMPLETE. **Backend 471 passed.**

### ML provenance — per-score, not per-checkpoint (P2 from security audit)
`_score_texts` now records `self._last_score_used_fallback` whenever a batch
falls back to hash pseudo-scores (including mid-batch inference failure with
a checkpoint loaded). `_ensemble` gates both the decisive branch and the
`method="ml"` stamp on `ml_is_real = transformer AND NOT used_fallback`.
Before: a CUDA OOM mid-batch stamped hash scores as `method="ml"`.
**Python: 196 tests (qtrust_ai+scanner+sdk) exit 0, 0 failures.**

### Error-leak seal
`run_archive_scan.py` internal branch now returns generic
`"archive scan failed"` to callers; exception detail goes to stderr only.
Temp paths/decoder internals no longer reach `POST /v1/scan/repo` responses.

### SARIF determinism + identity surfacing
- Findings sort switched from `localeCompare` (ICU/locale-dependent) to
  code-unit comparison — identical findings now digest identically
  across environments.
- `EngineRunSummary.identity_mismatch` + top-level `identity_mismatches`
  count added, so `multi_engine: true` with a mismatched engine cannot be
  mistaken for verified identity.

### EAS encoding — question RESOLVED against the live predeploy (no code change)
Bytecode dispatcher analysis of the live Base Sepolia predeploy impl
(`0xc919d2c8…`): selector `0xf17325e7` =
`attest((bytes32,(address,uint64,bool,bytes32,bytes,uint256)))` present;
legacy flat selectors absent (0 occurrences). Our nested encoding is
correct for the deployed contract. Header corrected with the evidence
and re-verification instructions. **Externally verified (read-only RPC).**

### Dependency cleanup (verified-unused only)
- Removed `pino-pretty` (backend): zero imports anywhere; lockfile regenerated (0 mentions).
- Removed direct `@x402/core|evm|svm` (frontend): zero imports; the code
  comment in `wagmi.ts` says they must NOT be pulled in. They remain only
  as `@coinbase/cdp-sdk` transitive optionals (honest remainder, documented
  in §11). Frontend tests 339 pass; production build passes (demo opt-in).
- Deleted `frontend/scripts/tmp-status-check.mjs`: zero references.
- Everything uncertain was preserved (see §10 cleanup register).

### Docs / DX
- README: contract-test count 211 → 233 (then 236 after fixes); zero-config
  demo Docker path added (the documented `.env` path failed on clean
  checkouts — proven); full-stack path labeled production.
- Root `AGENTS.md` (canonical) + `CLAUDE.md`/`GEMINI.md` pointers created.
- `.gitignore`: anchored `/cache/` + `/backend/cache/` (forge CWD-relative
  cache pollution).

## Explicitly NOT changed
- No production contracts, keys, deployments, or hosted services touched.
- No UUPS upgrade executed (owner-gated timelock action — §19).
- No test weakened: every assertion change above makes the tested
  expectation *stricter or more correct* (meaningful error args, real
  timestamps, distinct mutation), never looser.
- Historical evidence packages (M3/M4/4.1/DeFy) untouched.

## Status summary

| Area | Status |
|---|---|
| Contract guards + invariants | Implemented + Locally tested |
| Verifier CLI/time rule | Implemented + Locally tested |
| ML provenance | Implemented + Locally tested (Python suites) |
| Error leak / SARIF | Implemented + Locally tested |
| EAS wire encoding | **Externally verified** (live bytecode, read-only) |
| Live EAS anchoring tx | **Owner action required** (key unset) |
| Docker demo stack | Locally tested (rebuild + cold-up proof, §12) |
| Production deployment | Not deployed (owner-gated) |
