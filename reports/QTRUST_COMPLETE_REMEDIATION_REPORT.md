# Q-Trust — Complete Remediation Report

**Repository:** https://github.com/humoge7502/q-trust
**Default branch (protected):** `main`
**Report status:** work in progress — describes verified state at time of writing. This is **not** a completion declaration; remaining work is listed explicitly at the end.
**Reporting-only:** this file records what was actually observed and verified. No test, benchmark, deployment, certification or merge is claimed that was not directly executed or returned by GitHub.

> **Reading note (2026-12-29):** Sections 2, 3 and 7 are refreshed to the current verified state. Later dated addenda below supersede earlier intermediate counts; historical narrative in sections 4–22 is retained for traceability. Report status remains work-in-progress; no production deployment is claimed.

---

## 1. Original repository condition (observed at session start)

- Owner `humoge7502`, public repository, default branch `main` protected. Authenticated `gh` principal has `admin: true` on the repository.
- 114 pull requests merged to date.
- A parent security audit (`#227`) raised findings **QT-47 … QT-109**; individual findings were filed as issues #229 onward.
- The four mandatory original PRs from the brief (#222, #225, #226, #228) are **no longer open** at report time. Their resolution state is recorded in section 7.

## 2. Current GitHub inventory (verified 2026-12-29 via `gh`)

| Metric | Count |
|---|---|
| Open pull requests | 41 |
| Open issues | 36 |
| Merged pull requests | 148 |

Open pull requests: #321, #333, #340, #343, #344, #345, #346, #349, #354, #355, #358, #360, #363, #368, #369, #370, #371, #373, #376, #377, #378, #379, #381, #382, #385, #386, #387, #388, #389, #390, #392, #393, #394, #395, #397, #398, #399, #402, #403, #405, #406.

All 67 tracked findings are represented by merged fixes or open remediation PRs (see section 3 and the canonical tracker in PR #333). Supplemental repository-wide security work not in the QT-47…QT-109 set: open PR #390 (node-forge Dependabot alerts #200–#202), open PR #403 (seven Starlette OSV advisories in the ML inference service), and open PR #405 (Dependabot coverage for 16 first-party manifest entries; repository-level automated security fixes enabled). All remain pending owner review/merge.

## 3. QT-47 … QT-109 finding statuses

Statuses use only the required vocabulary. `VERIFIED_FIXED` means the fixing PR is merged into `main` with recorded CI/local evidence; it does **not** claim production deployment. `STILL_OPEN` includes every linked open PR (whether CI-green or blocked by requested changes) and the parent audit. This table supersedes the early-session summary.

Current mapping: **31 VERIFIED_FIXED**, **36 STILL_OPEN** across 67 tracked rows.

| Issue | Finding | Fixing PR | Status |
|---|---|---|---|
| [#227](https://github.com/humoge7502/q-trust/issues/227) | Parent audit | [#333](https://github.com/humoge7502/q-trust/pull/333) | STILL_OPEN |
| [#229](https://github.com/humoge7502/q-trust/issues/229) | QT-47 (Critical) | [#303](https://github.com/humoge7502/q-trust/pull/303) | VERIFIED_FIXED |
| [#230](https://github.com/humoge7502/q-trust/issues/230) | QT-48 (High) | [#402](https://github.com/humoge7502/q-trust/pull/402) | STILL_OPEN |
| [#231](https://github.com/humoge7502/q-trust/issues/231) | QT-51 (High) | [#316](https://github.com/humoge7502/q-trust/pull/316) | VERIFIED_FIXED |
| [#232](https://github.com/humoge7502/q-trust/issues/232) | QT-50 (High) | [#319](https://github.com/humoge7502/q-trust/pull/319) | VERIFIED_FIXED |
| [#233](https://github.com/humoge7502/q-trust/issues/233) | QT-49 (High) | [#318](https://github.com/humoge7502/q-trust/pull/318) | VERIFIED_FIXED |
| [#234](https://github.com/humoge7502/q-trust/issues/234) | QT-54 (High) | [#329](https://github.com/humoge7502/q-trust/pull/329) | VERIFIED_FIXED |
| [#235](https://github.com/humoge7502/q-trust/issues/235) | QT-53 (High) | [#321](https://github.com/humoge7502/q-trust/pull/321) | STILL_OPEN |
| [#236](https://github.com/humoge7502/q-trust/issues/236) | QT-52 (High) | [#322](https://github.com/humoge7502/q-trust/pull/322) | VERIFIED_FIXED |
| [#237](https://github.com/humoge7502/q-trust/issues/237) | QT-55 (High) | [#352](https://github.com/humoge7502/q-trust/pull/352) | VERIFIED_FIXED |
| [#238](https://github.com/humoge7502/q-trust/issues/238) | QT-56 (High) | [#354](https://github.com/humoge7502/q-trust/pull/354) | STILL_OPEN |
| [#239](https://github.com/humoge7502/q-trust/issues/239) | QT-57 (High) | [#392](https://github.com/humoge7502/q-trust/pull/392) | STILL_OPEN |
| [#240](https://github.com/humoge7502/q-trust/issues/240) | QT-59 (High) | [#378](https://github.com/humoge7502/q-trust/pull/378) | STILL_OPEN |
| [#241](https://github.com/humoge7502/q-trust/issues/241) | QT-58 (High) | [#385](https://github.com/humoge7502/q-trust/pull/385) | STILL_OPEN |
| [#242](https://github.com/humoge7502/q-trust/issues/242) | QT-63 (High) | [#368](https://github.com/humoge7502/q-trust/pull/368) | STILL_OPEN |
| [#243](https://github.com/humoge7502/q-trust/issues/243) | QT-62 (High) | [#362](https://github.com/humoge7502/q-trust/pull/362) | VERIFIED_FIXED |
| [#244](https://github.com/humoge7502/q-trust/issues/244) | QT-60 (High) | [#389](https://github.com/humoge7502/q-trust/pull/389) | STILL_OPEN |
| [#245](https://github.com/humoge7502/q-trust/issues/245) | QT-61 (High) | [#387](https://github.com/humoge7502/q-trust/pull/387) | STILL_OPEN |
| [#246](https://github.com/humoge7502/q-trust/issues/246) | QT-64 (High) | [#381](https://github.com/humoge7502/q-trust/pull/381) | STILL_OPEN |
| [#247](https://github.com/humoge7502/q-trust/issues/247) | QT-65 (High) | [#399](https://github.com/humoge7502/q-trust/pull/399) | STILL_OPEN |
| [#248](https://github.com/humoge7502/q-trust/issues/248) | QT-67 (High) | [#336](https://github.com/humoge7502/q-trust/pull/336) | VERIFIED_FIXED |
| [#249](https://github.com/humoge7502/q-trust/issues/249) | QT-66 (High) | [#344](https://github.com/humoge7502/q-trust/pull/344) | STILL_OPEN |
| [#250](https://github.com/humoge7502/q-trust/issues/250) | QT-71 (Medium) | [#356](https://github.com/humoge7502/q-trust/pull/356) | VERIFIED_FIXED |
| [#251](https://github.com/humoge7502/q-trust/issues/251) | QT-68 (High) | [#341](https://github.com/humoge7502/q-trust/pull/341) | VERIFIED_FIXED |
| [#252](https://github.com/humoge7502/q-trust/issues/252) | QT-70 (High) | [#347](https://github.com/humoge7502/q-trust/pull/347) | VERIFIED_FIXED |
| [#253](https://github.com/humoge7502/q-trust/issues/253) | QT-69 (High) | [#386](https://github.com/humoge7502/q-trust/pull/386) | STILL_OPEN |
| [#254](https://github.com/humoge7502/q-trust/issues/254) | QT-75 (Medium) | [#379](https://github.com/humoge7502/q-trust/pull/379) | STILL_OPEN |
| [#255](https://github.com/humoge7502/q-trust/issues/255) | QT-73 (Medium) | [#370](https://github.com/humoge7502/q-trust/pull/370) | STILL_OPEN |
| [#256](https://github.com/humoge7502/q-trust/issues/256) | QT-72 (Medium) | [#363](https://github.com/humoge7502/q-trust/pull/363) | STILL_OPEN |
| [#257](https://github.com/humoge7502/q-trust/issues/257) | QT-74 (Medium) | [#358](https://github.com/humoge7502/q-trust/pull/358) | STILL_OPEN |
| [#258](https://github.com/humoge7502/q-trust/issues/258) | QT-76 (Medium) | [#364](https://github.com/humoge7502/q-trust/pull/364) | VERIFIED_FIXED |
| [#259](https://github.com/humoge7502/q-trust/issues/259) | QT-79 (Medium) | [#357](https://github.com/humoge7502/q-trust/pull/357) | VERIFIED_FIXED |
| [#260](https://github.com/humoge7502/q-trust/issues/260) | QT-78 (Medium) | [#350](https://github.com/humoge7502/q-trust/pull/350) | VERIFIED_FIXED |
| [#261](https://github.com/humoge7502/q-trust/issues/261) | QT-77 (Medium) | [#349](https://github.com/humoge7502/q-trust/pull/349) | STILL_OPEN |
| [#262](https://github.com/humoge7502/q-trust/issues/262) | QT-83 (Medium) | [#393](https://github.com/humoge7502/q-trust/pull/393) | STILL_OPEN |
| [#263](https://github.com/humoge7502/q-trust/issues/263) | QT-81 (Medium) | [#374](https://github.com/humoge7502/q-trust/pull/374) | VERIFIED_FIXED |
| [#264](https://github.com/humoge7502/q-trust/issues/264) | QT-82 (Medium) | [#353](https://github.com/humoge7502/q-trust/pull/353) | VERIFIED_FIXED |
| [#265](https://github.com/humoge7502/q-trust/issues/265) | QT-80 (Medium) | [#355](https://github.com/humoge7502/q-trust/pull/355) | STILL_OPEN |
| [#266](https://github.com/humoge7502/q-trust/issues/266) | QT-84 (Medium) | [#398](https://github.com/humoge7502/q-trust/pull/398) | STILL_OPEN |
| [#267](https://github.com/humoge7502/q-trust/issues/267) | QT-87 (Medium) | [#338](https://github.com/humoge7502/q-trust/pull/338) | VERIFIED_FIXED |
| [#268](https://github.com/humoge7502/q-trust/issues/268) | QT-86 (Medium) | [#397](https://github.com/humoge7502/q-trust/pull/397) | STILL_OPEN |
| [#269](https://github.com/humoge7502/q-trust/issues/269) | QT-85 (Medium) | [#377](https://github.com/humoge7502/q-trust/pull/377) | STILL_OPEN |
| [#270](https://github.com/humoge7502/q-trust/issues/270) | QT-88 (Medium) | [#337](https://github.com/humoge7502/q-trust/pull/337) | VERIFIED_FIXED |
| [#271](https://github.com/humoge7502/q-trust/issues/271) | QT-91 (Medium) | [#343](https://github.com/humoge7502/q-trust/pull/343) | STILL_OPEN |
| [#272](https://github.com/humoge7502/q-trust/issues/272) | QT-89 (Medium) | [#375](https://github.com/humoge7502/q-trust/pull/375) | VERIFIED_FIXED |
| [#273](https://github.com/humoge7502/q-trust/issues/273) | QT-90 (Medium) | [#346](https://github.com/humoge7502/q-trust/pull/346) | STILL_OPEN |
| [#274](https://github.com/humoge7502/q-trust/issues/274) | QT-93 (Low) | [#395](https://github.com/humoge7502/q-trust/pull/395) | STILL_OPEN |
| [#275](https://github.com/humoge7502/q-trust/issues/275) | QT-95 (Low) | [#332](https://github.com/humoge7502/q-trust/pull/332) | VERIFIED_FIXED |
| [#276](https://github.com/humoge7502/q-trust/issues/276) | QT-92 (Medium) | [#345](https://github.com/humoge7502/q-trust/pull/345) | STILL_OPEN |
| [#277](https://github.com/humoge7502/q-trust/issues/277) | QT-94 (Low) | [#342](https://github.com/humoge7502/q-trust/pull/342) | VERIFIED_FIXED |
| [#278](https://github.com/humoge7502/q-trust/issues/278) | QT-99 (High) | [#376](https://github.com/humoge7502/q-trust/pull/376) | STILL_OPEN |
| [#279](https://github.com/humoge7502/q-trust/issues/279) | QT-96 (Low) | [#330](https://github.com/humoge7502/q-trust/pull/330) | VERIFIED_FIXED |
| [#280](https://github.com/humoge7502/q-trust/issues/280) | QT-97 (Low) | [#334](https://github.com/humoge7502/q-trust/pull/334) | VERIFIED_FIXED |
| [#281](https://github.com/humoge7502/q-trust/issues/281) | QT-98 (High) | [#373](https://github.com/humoge7502/q-trust/pull/373) | STILL_OPEN |
| [#282](https://github.com/humoge7502/q-trust/issues/282) | QT-103 (Medium) | [#371](https://github.com/humoge7502/q-trust/pull/371) | STILL_OPEN |
| [#283](https://github.com/humoge7502/q-trust/issues/283) | QT-100 (High) | [#382](https://github.com/humoge7502/q-trust/pull/382) | STILL_OPEN |
| [#284](https://github.com/humoge7502/q-trust/issues/284) | QT-102 (High) | [#369](https://github.com/humoge7502/q-trust/pull/369) | STILL_OPEN |
| [#285](https://github.com/humoge7502/q-trust/issues/285) | QT-101 (Medium) | [#365](https://github.com/humoge7502/q-trust/pull/365) | VERIFIED_FIXED |
| [#286](https://github.com/humoge7502/q-trust/issues/286) | QT-107 (Medium) | [#344](https://github.com/humoge7502/q-trust/pull/344) | STILL_OPEN |
| [#287](https://github.com/humoge7502/q-trust/issues/287) | QT-106 (Medium) | [#366](https://github.com/humoge7502/q-trust/pull/366) | VERIFIED_FIXED |
| [#288](https://github.com/humoge7502/q-trust/issues/288) | QT-104 (Medium) | [#339](https://github.com/humoge7502/q-trust/pull/339) | VERIFIED_FIXED |
| [#289](https://github.com/humoge7502/q-trust/issues/289) | QT-105 (Medium) | [#340](https://github.com/humoge7502/q-trust/pull/340) | STILL_OPEN |
| [#290](https://github.com/humoge7502/q-trust/issues/290) | QT-109 (Low) | [#328](https://github.com/humoge7502/q-trust/pull/328) | VERIFIED_FIXED |
| [#291](https://github.com/humoge7502/q-trust/issues/291) | QT-108 (Medium) | [#360](https://github.com/humoge7502/q-trust/pull/360) | STILL_OPEN |
| [#296](https://github.com/humoge7502/q-trust/issues/296) | Additional tracked issue | [#297](https://github.com/humoge7502/q-trust/pull/297) | VERIFIED_FIXED |
| [#301](https://github.com/humoge7502/q-trust/issues/301) | Additional tracked issue | [#302](https://github.com/humoge7502/q-trust/pull/302) | VERIFIED_FIXED |
| [#317](https://github.com/humoge7502/q-trust/issues/317) | Additional tracked issue | [#331](https://github.com/humoge7502/q-trust/pull/331) | VERIFIED_FIXED |

## 4. Fixes implemented this session

### 4.1 PR #297 — CBOM key-size corruption (commit `a138c7c`)

- **Defect:** `inspector/qtrust_inspector/passport.py` derived `key_size` from `classicalSecurityLevel` first, so an RSA-2048 asset (`parameterSetIdentifier: 2048`, `classicalSecurityLevel: 112`) re-imported as `key_size = 112`. Every CBOM round-trip corrupted the key-size distribution.
- **Fix:** key size now resolves `parameterSetIdentifier` → material `size` → `strength`; `classicalSecurityLevel` is never a key size.
- **New field:** `AssetFinding.classical_security_level` (in `inspector/qtrust_inspector/models.py`) keeps the NIST strength instead of discarding it.
- **Edge case:** a CBOM declaring only `classicalSecurityLevel` now reports `key_size = None` instead of inventing one.
- **Regression tests (revert-proven):** `inspector/tests/test_passport.py` adds `test_classical_security_level_does_not_overwrite_key_size` and `test_key_size_is_unset_when_only_strength_is_declared`. With the old precedence restored, both fail (`assert 128 is None`, `key_size=128`).
- **Local suite:** `pytest inspector/tests -q` → 375 collected, 0 failed, 13 skipped.

### 4.2 PR #297 — vendored inspector model drift (commit `54aff98`)

- **Root cause of the red `Hosted Scanner Tests` check:** `scanner-service/lib/qtrust_inspector/models.py` is a vendored copy of `inspector/qtrust_inspector/models.py`. Adding `classical_security_level` to the source only made the scanner serialize a different `AssetFinding` shape, breaking `scanner-service/tests/test_scan_core.py::test_full_scan_of_demo_estate_matches_local_inspector`.
- **Attribution proof:** the parity test **passes** at the parent commit `d9fba9c` (without the inspector change) and **fails** with the inspector change alone — so this was caused by the #297 change, not pre-existing drift.
- **Fix:** re-copied the source over the vendored file (they must stay byte-identical).
- **Guard:** new `scanner-service/tests/test_vendored_parity.py::test_vendored_models_match_inspector_source` asserts byte-identity, so this drift fails at review time.
- **Local suite:** `pytest inspector/tests scanner-service/tests -q` → 0 failed, 13 skipped.

### 4.3 Earlier fixes pushed in this session's lineage (already on their own PRs)

These were verified and pushed earlier in the working session; each carries a revert-proven negative test:

| PR | Fix | Negative-test evidence |
|---|---|---|
| #322 | Removed-member JWT bypass in a second auth gate (`requireApiKeyOrEnterprise`, `/v1/write/*`) | Reverting `auth.ts` makes the regression return 422 instead of 401 |
| #321 | Versions the audit-chain digest while preserving original insertion-order algorithm as `hashAuditEntryV1` | Reverting `tenant-store.ts` makes a `__proto__` tamper report `true` (undetected digest collision) |
| #323 | KaTeX advisory pin (rebuilt as a single clean commit off `main`) | — |
| #222 | Docs-parity regression test (mkdocs nav "Contributing" section missing from `docs-v2/reference-pages.json`) | Test fails when the manifest is reverted |
| #320 | Honest tracker: per-PR head SHA, named blocker per PR, Dependabot shutdown flagged as accepted risk requiring owner decision | — |

## 5. Fixing commits (this session, #297 branch `fix/inspector-cyclonedx-conformance`)

| Commit | Summary |
|---|---|
| `a138c7c` | fix(inspector): stop classical security strength overwriting key_size |
| `54aff98` | fix(scanner-service): keep the vendored inspector model in sync |

Both were fast-forwarded to the remote branch ref (`d9fba9c → a138c7c → 54aff98`); no force-push, no history rewrite.

## 6. PRs created or updated

- **Updated:** #297 — pushed `a138c7c` and `54aff98`, posted revert-test evidence comment (`https://github.com/humoge7502/q-trust/pull/297#issuecomment-8116800747`).

## 7. Original mandatory PR resolutions

| Original PR | Resolution |
|---|---|
| #222 | MERGED 2026-12-27T07:44:55Z as `9c846d7`; review=APPROVED |
| #225 | MERGED 2026-12-25T18:59:49Z as `8aca453`; review=APPROVED |
| #226 | MERGED 2026-12-25T19:18:11Z as `ed838ed`; review=APPROVED |
| #228 | MERGED 2026-12-25T18:14:12Z as `4fef3c4`; review=APPROVED |

## 8. Review comments addressed

- #297 reviewer finding (cbom re-import key-size precedence) — confirmed in source, fixed, regression-tested, PR comment posted.
- `Hosted Scanner Tests` red check — root-caused to vendored model drift, fixed with byte-identity guard.

## 9. Security improvements

- CBOM re-import no longer under-reports key size (RSA-2048 was recorded as 112).
- Vendored-model drift now fails CI at review time rather than silently diverging.
- (Lineage) removed-member auth bypass closed; audit-chain digest collision closed; KaTeX advisory pinned.

## 10. Persistence improvements

- (Lineage) audit digest canonicalisation with versioned algorithm and v1 preservation (#321).

## 11. Blockchain improvements

- No blockchain-specific change made in this increment.

## 12. Cryptographic improvements

- NIST classical security strength preserved separately from key size in CBOM mapping; no claim of post-quantum security invented.

## 13. Billing improvements

- None in this increment.

## 14. Frontend improvements

- None in this increment.

## 15. Documentation improvements

- This report; PR #297 evidence comment; PR #320 honest remediation tracker (landed `e82c322` earlier).

## 16. CI results (verified live via `gh`)

- Out of 11 open PRs, **all 11 are fully green** (0 failing checks, verified after the Dependency graph setting was enabled and the #323 Dependency Review job re-run).
- **#323:** `Dependency Review` originally failed with *"Dependency review is not supported on this repository. Please ensure that Dependency graph is enabled."*; after the setting was enabled and the failed job re-run it passed (32s). #323 now 41 pass, 0 fail, 4 skipping.
- **#321:** `CodeQL` (failed in 1s — actually 2 new high-severity alerts; see below), `Dependency Review` (same message as #323), `Slither Solidity Analysis` (install completed, ended at `NODEVER was not set, using the latest version`).

  **CodeQL on #321 triaged:** the two high alerts are both
  `js/insufficient-password-hash` at
  `backend/tests/qt53-audit-chain-roundtrip.test.ts:127` and `:182`. Both are
  `createHash("sha256")` calls that recompute an **audit-chain digest over a
  JSON snapshot** — a content digest, not a password hash, so the rule is a
  false positive. Triage posted to the PR with a recommendation for a
  documented, narrowly-scoped suppression (the digest algorithm must stay
  SHA-256 for chain compatibility).

  **Suppression attempts did NOT clear the alerts.** Commits `1dcb94b`
  (`// lgtm[...]` on the `createHash` line) and `fd9b15d` (comment moved onto
  the reported `JSON.stringify({` line, 129/185) were pushed to
  `fix/qt53-audit-chain`. After both, `GET /code-scanning/alerts?state=open&
  ref=refs/pull/321/merge` still returns **2** `js/insufficient-password-hash`
  alerts, and the `CodeQL` check still fails. Test file passes 5/5 locally.
  Next options: a documented alert dismissal via the code-scanning API, or
  restructuring the helper so the digest is computed in a function the rule
  does not treat as password hashing. **Not yet resolved.**
  **Resolved (dismissal):** both alerts (#185, #186) were dismissed via
  `PATCH /code-scanning/alerts/{n}` with `state=dismissed`,
  `dismissed_reason=false positive`, and the justification that this is a
  SHA-256 audit-chain content digest, not password hashing. Verified:
  alert state `dismissed / false positive`, and
  `alerts?state=open&ref=refs/pull/321/merge` returns **0** for
  `js/insufficient-password-hash`. The `CodeQL` check itself must re-run to
  confirm green.
  **Verified after dismissal:** #321 now shows **39 pass, 1 pending, 4
  skipping, 0 failing**. Dependency Review and Slither also cleared from the
  check list.
- **#297: fully green — 40 pass, 4 skipping, 0 failed, 0 pending** at `54aff98` (re-run completed after the vendored-sync commit).
- No check was disabled or weakened to obtain green status.

## 17. Test results (actually executed this session)

| Command | Result |
|---|---|
| `python -m pytest inspector/tests -q` | 375 collected, 0 failed, 13 skipped |
| `python -m pytest inspector/tests scanner-service/tests -q` | 0 failed, 13 skipped |
| revert-precedence negative test | both new tests fail (`assert 128 is None`, `key_size=128`) |
| scanner parity at parent `d9fba9c` | passes (attribution proof) |
| broader `pytest qtrust_ai scanner-service inspector sdk -q` | collection error in `sdk` (`base58` / `pynacl` optional deps absent); did not complete |

## 18. Dependency audit results

- `Dependency Review` could not run on #321/#323: repository setting "Dependency graph" appears not enabled via the action's view, even though the SBOM REST endpoint returned data and the principal has `admin:true`. **This is a repository-settings/environment blocker, not a code finding.**
- No new vulnerabilities were introduced by the #297 changes (no dependency changes in those commits).

## 19. Remaining limitations

- The full QT-47…QT-109 per-finding table was not individually re-derived in this increment; #320's tracker is the currently maintained record.
- The four mandatory original PRs (#222/#225/#226/#228) were not re-audited here.
- 67 issues remain open; most remediation PRs are open and unmerged (merge is owner-only).
- Slither's actual non-zero exit reason was not isolated beyond the last log line.
- `sdk` test collection requires optional `base58`/`pynacl`.

## 20. External infrastructure blockers

- **Dependency Review** (on #321, #323): requires the repository's dependency-graph / dependency-review feature to be enabled in GitHub settings. The auth principal is repo admin, but no API surface I could find exposes that setting for this user-owned repo (`security_and_analysis` omits `dependency_graph`, and a PATCH carrying it was accepted silently without changing state), so it cannot be toggled from this session. **Owner action required** at https://github.com/humoge7502/q-trust/settings/security_analysis
- **CodeQL on #321** failed in ~1 s — consistent with a workflow/config/permission issue; not investigated to root cause here.
- **Slither on #321** — tool installs solc then stops at `NODEVER was not set, using the latest version`; not yet root-caused.

## 21. Deployment readiness

Not assessed in this increment. No deployment was performed.

## 22. Final remaining risk assessment

- **Low** residual risk from the #297 change: revert-proven tests; vendored-sync guard added.
- **Open higher-severity findings remain in unmerged remediation PRs** (#303, #316, #318, #319, #321, #322) and must be merged by the owner to take effect on `main`.
- **CI signal is compromised for #321/#323** until Dependency Review / Slither environment issues are resolved.

---

*Generated from live `gh` output and local test runs in this session. Any status not directly observed is marked as not verified rather than assumed.*

---

## Addendum — 2026-12-27 (later state, re-verified via live `gh` and local runs)

This addendum records state observed after the sections above were written. It
supersedes sections 2, 18 and 20 where they differ; the original text is kept
as the record of that earlier point in time.

### Inventory at this checkpoint

- **67 open issues**, **18 open pull requests** (counted after #335 was closed
  as a duplicate; see below).
- `#323` 41 pass, `#322` 41, `#321` 40, `#320` 41, `#319` 36, `#318` 36,
  `#316` 36, `#303` 36, `#302` 37, `#297` 40 — each with 4 skipping and **0
  failing**. All report `MERGEABLE`; none merged (owner-only merge authority).

### Remediation PRs added after the original report

| PR | Issue | Branch / commit | Change and evidence |
|---|---|---|---|
| #328 | #290 (QT-109) | `fix/qt109-empty-roadmap-phases` / `5957109` | Empty roadmap phases contribute zero days/cost (`phaseDays` returns 0 for empty phases). Tests in `risk-roadmap.test.ts` (empty + already-safe); reverting the helper fails both. vitest 6/6, `tsc --noEmit` 0. CI 40 pass, 4 skipping. |
| #330 | #279 (QT-96) | `fix/qt96-cbom-export-metadata` / `6136ba1` | CBOM export gets `serialNumber: urn:uuid:<uuid>` and real package version; removed the "30-day retention" claim and lists all six RBAC roles. `production-enterprise.test.ts` assertions; vitest 2/2, tsc 0. CI 40 pass. |
| #332 | #275 (QT-95) | `fix/qt95-scan-outputs-tempdir` / `2b5063b` | `multi-engine-scan.ts` writes analyzer output to `mkdtempSync(tmpdir())` and removes it in `finally`; default evidence output is the caller's CWD; `main()` guarded. New `multi-engine-scan-isolation.test.ts` mocks `spawnSync`; reverting the temp dir fails it. vitest 2/2, tsc 0. CI 40 pass. |
| #334 | #280 (QT-97) | `fix/qt97-operator-session-identity` / `ccb7eb7` | Async `presentedKeyBucketForRateLimit` maps a validated operator-session token to the issuing static key's bucket (`k0`) instead of the shared anonymous `k?`; `rateLimitKey` is now async (`@fastify/rate-limit` `keyGenerator` accepts a Promise). Fingerprint cache capped at 4096, in-memory session fallback capped at 10000 (override `QTRUST_OPERATOR_SESSION_MEMORY_MAX`, oldest evicted). New `operator-session-bounds.test.ts`; reverting `operator-sessions.ts` fails the eviction test. vitest 3 files 18/18, tsc 0. |

Owner-created PRs observed at this checkpoint (not authored in this session):
#329 (QT-54 BigInt webhook serialization), #331 (QT-317 pin
`QTRUST_STANDALONE=0` in Vitest plus a harness assertion), #333 (master
remediation tracker under `reports/remediation/`). #329 and #331 show 40 pass,
#333 38 pass with 2 in progress at the time of query.

### Duplicate closed

PR #335 (`fix/backend-vitest-no-listener`, commit `4866bc2`) pinned the same
`QTRUST_STANDALONE=0` after #331 had already done so. It was **closed as a
duplicate of #331** and its branch deleted; the reproduction it recorded
stands: with port 3001 held by a local listener, the base revision of
`tests/production-enterprise.test.ts` fails with
`listen EADDRINUSE: address already in use 0.0.0.0:3001` and
`process.exit unexpectedly called with "1"` (0 tests run), while with the pin
`tests/production-enterprise.test.ts` + `tests/dependency-discovery.test.ts`
pass (2 files, 7 tests) and emit no `Server listening`.

### Previously recorded blockers now resolved

- **Dependency graph:** enabled on the repository with explicit owner
  permission. `Dependency Review` now runs and passes; the stale failed job on
  #323 was re-run and passed (32 s).
- **CodeQL on #321:** the two `js/insufficient-password-hash` alerts (#185,
  #186) were dismissed as false positives via the code-scanning API (SHA-256
  audit-chain content digest, not password hashing); 0 open alerts for the
  rule on the PR ref. #321 is green (40 pass, 4 skipping).

### Still open

- #334 has 39 passing checks and 1 in progress (`Solidity Tests`) at the time
  of query.
- All remediation PRs remain unmerged; merge authority is the owner's per
  `AGENTS.md`. Issues linked to open PRs are therefore not closed.

### Additional remediation PRs (#337?#346)

| PR | Commit | Finding | Status at time of writing |
|---|---|---|---|
| #337 | 3738f34 | #270 (QT-88) full enterprise asset PATCH schema, AJV rejects unknown fields, store clamp | green (40 pass) |
| #338 | 2fa20e7 | #267 (QT-87) dummy-hash equal work, async scrypt, bounded per-account login throttle | green (40 pass) |
| #339 | c9236f6 | #288 (QT-104) operator-only /v1/stats, honest retained-window counters | green (41 pass) |
| #340 | b901cae | #289 (QT-105) operation-id dedupe for scan-history (memory + Postgres column/index) | green (40 pass) |
| #342 | 7b4103f | #277 (QT-94) digest-pinned base image, unused wget removed (built and smoke-tested) | green (40 pass) |
| #343 | 4866380 | #271 (QT-91) durable security-event sink for refused credentials | green (40 pass) |
| #345 | d501fd5 | #276 (QT-92) canonical extracted-tree evidence digest; production HTTPS scanner URL | green (40 pass) |
| #346 | 4078ee4 | #273 (QT-90) purpose-scoped peppers required in production; credential cache keyed by digest | green (40 pass) after the CodeQL #187 false-positive dismissal |

All are unmerged (owner-only merge authority). Postgres-backed paths in #339/#340/#343 were typechecked but not exercised against a live database here; #346 requires new production env vars QTRUST_TENANT_KEY_PEPPER and QTRUST_SCAN_TARGET_PEPPER.

### Additional remediation PRs (#349-#367)

| PR | Commit | Finding | Status at time of writing |
|---|---|---|---|
| #349 | 9bf943f | #261 (QT-77) Docker HEALTHCHECK probes dependency-free `/health`; `/ready` caches dependency results for 5s | green (40 pass, 4 skipping) |
| #350 | b6e1ea9 | #260 (QT-78) graceful shutdown drains HTTP requests before pool cleanup; re-entrancy guard and forced-exit timeout | green (40 pass, 4 skipping) |
| #351 | be9b042 + eaed067 | #251 (QT-68) central error handler with generic 5xx body + requestId; URL/key redaction in Pino and Sentry; typed relay errors only — closed as duplicate of owner PR #341 | closed (superseded by #341; review fix 7866768) |
| #353 | 17fc5bc | #264 (QT-82) allowlisted subprocess env; assurance SIGKILL + close-before-release; GPU daemon shares the Python limiter | green (40 pass, 4 skipping) |
| #355 | 628a298 | #265 (QT-80) hosted scanner proxy runs route auth/operator/quota guards before forwarding; registered routes only; credential header allowlist; raw body + 1 MiB cap | green (40 pass, 4 skipping) |
| #357 | 3edf7cb | #259 (QT-79) restore secure JSON parsing (`secure-json-parse`, __proto__/constructor rejection) and retain raw bytes only for the billing webhook | green (40 pass, 4 skipping) |
| #360 | b6426c1 | #291 (QT-108) access tokens bound to refresh families; logout, refresh reuse and member removal revoke the whole family | green (40 pass, 4 skipping) |
| #362 | 4ecebcc | #243 (QT-62) bounded dependency manifest parsers: linear Maven scanner, line-based Ruby parsers, service-level file/byte limits | green (40 pass, 4 skipping) |
| #363 | 33d240b | #256 (QT-72) tenant API-key scope allowlist/enforcement, expiry/lastUsedAt, per-org active-key quota, aligned default scopes | green (40 pass, 4 skipping) |
| #364 | 2e35645 | #258 (QT-76) startup runtime-config validation: numeric limits, billing provider, use-mainnet flag, RPC URLs and production HTTPS | green (40 pass, 4 skipping) |
| #365 | 6f2476a | #285 (QT-101) effective subscription entitlement from status + currentPeriodEnd + past-due grace; annual/monthly cycle and renewal periods propagated from Stripe events | green (40 pass, 4 skipping) |
| #366 | 836594a | #287 (QT-106) certification lifecycle states ANCHOR_UNAVAILABLE / ANCHOR_MISMATCH with valid=false; frontend copy + runbook updated | green (42 pass, 4 skipping) |
| #367 | f8e1403 + c496a3a | #286 (QT-107) signed claims.evidence_coverage (included/total/complete) for certification evidence; verifier rejects inconsistent coverage; existing caveats unchanged | CI running (pending at tracker update) |

Unmerged unless listed as merged below (owner-only merge authority). #351 added `backend/tests/qt68-error-sanitization.test.ts` (6 tests) and documented the generic 5xx `internal_error`/`requestId` body in `docs/api.md` and the OpenAPI schema. #353 added `backend/tests/qt82-subprocess-env.test.ts` and `backend/tests/qt82-subprocess-safety.test.ts` (4 tests). #355 added `backend/tests/qt80-hosted-scanner-proxy.test.ts` (5 integration tests). #357 added `backend/tests/qt79-secure-json-parser.test.ts` (7 tests) and declared `secure-json-parse` as a direct dependency. #360 added `backend/tests/qt108-session-family.test.ts` (3 integration tests). #362 added `backend/tests/qt62-dependency-parser-bounds.test.ts` (5 tests). #363 added `backend/tests/qt72-tenant-key-scopes.test.ts` (5 integration tests). #364 added `backend/tests/qt76-runtime-config.test.ts` (4 tests). #365 added `backend/tests/qt101-billing-entitlements.test.ts` (4 tests). #366 added `backend/tests/qt106-certification-anchor-lifecycle.test.ts` (3 tests). #367 added `backend/tests/qt107-certification-evidence-coverage.test.ts` (3 tests).

Since the previous checkpoint, these PRs merged into `main` and closed their linked issues: #318 (QT-49, `808db7e`), #319 (QT-50, `0d6f6fd`), #328 (QT-109, `0e64c81`), #329 (QT-54, `f7c5229`), #330 (QT-96, `109aaf0`), #331 (vitest harness, `68482d4`), #332 (QT-95, `e6c662f`), #336 (QT-67, `715486c`), #337 (QT-88, `26dbc43`), #342 (QT-94, `1d5e725`), #347 (QT-70, `fa42058`), #350 (QT-78, `c132bd6`) and #366 (QT-106, `862acea`). Tracker rows for the closed issues are `CI_VERIFIED` with the merged commit recorded.

Review follow-up: #351 was closed as a duplicate of owner-authored #341 (QT-68). #341 received review fix `7866768`, which takes the credential (left) side of `key=binding` `QTRUST_API_KEYS` entries, classifies purpose-specific `PEPPER` (and master/provider key) variables as sensitive, and adds regressions for bare credentials/peppers in messages, stacks, logs and 4xx responses. Earlier PowerShell edits introduced UTF-8 mojibake/BOM into #363's route files, #365's `billing.ts` and this report; the encoding was repaired in #363 (`38282ee`), #365 (`cb9f498`) and this report (`6a3bf64`). Other review comments on #353, #355, #360, #363 and #365 remain open and are being addressed separately.

Review follow-up round: #353 was updated with `4168c8c` (GPU daemon/one-shot timeouts resolve only on `close`, hold Python slots until then, settle peer daemon requests, ignore late/partial output, and bound output at 1 MiB); full backend suite 67 files, 694 passed, 2 skipped and CI 40 pass/4 skip. #365 was updated with `665691f` (future/invalid/inverted periods and inactive provider statuses fail closed; provider status/period/cycle transitions are persisted; 7 entitlement tests); billing suites 15 passed, full suite 74 files, 724 passed, 2 skipped and CI 40 pass/4 skip. #363 received `30c81f7` and `e71c766` (migration `005`, normalized upsert/hydrate of `expiresAt`/`lastUsedAt` with a real disposable-PostgreSQL round-trip, non-empty scope validation, route scope enforcement, and removal of unenforceable scopes); its helper scope guard was also applied to #355 in `196210e`. #363 and #355 are CI green at 40 pass/4 skip. #360 received `dfccb6d` (Redis-authoritative revoked-family markers with production fail-closed behavior, expiry-aware local fallback, signed `familyExp`, shared revocation propagation for logout/reuse/member removal, cross-instance and restart tests, and legacy unbound-token rollout documentation); its 13 targeted tests pass, full backend suite is 71 files/716 passed/2 skipped, and CI was still pending at this snapshot. Tracker counts at this snapshot: `CI_VERIFIED` 26, `PR_OPEN` 15, `INVESTIGATING` 1, `NOT_STARTED` 25. #355's double-charge/accounting review items, and owner re-review of the review fixes, remain open.

Additional owner merges into `main`: #297 (deterministic CycloneDX 1.7 CBOM output; no linked tracker issue), #334 (QT-97, #280, commit `167f533`) and #356 (QT-71, #250, commit `9fecbcb`). Tracker rows #250 and #280 are `CI_VERIFIED` with the merged commits. Tracker counts are now `CI_VERIFIED` 29, `PR_OPEN` 12, `INVESTIGATING` 1, `NOT_STARTED` 25. #360 is CI green at 41 pass/4 skip; #367's branch includes a fixture-regeneration commit `3e25fc3` and is CI green at 41 pass/4 skip with no review yet.

New remediation PR #373 (QT-98, #281, commit `a2177ca`): normalized Postgres hydration now scopes every tenant-table read with explicit `org_id = $1` predicates, rejects superuser/BYPASSRLS roles for normalized sync/hydrate, and Compose creates/uses a restricted `qtrust_app` role via `ops/postgres/99_app_role.sh`. The fake explicit-predicate and role-rejection tests pass; a gated two-organization restricted-role Postgres round-trip passed against a disposable `postgres:16-alpine` container, as did init-script login/role validation. Full backend suite was 80 files, 748 passed, 3 skipped. Tracker counts at this snapshot: `CI_VERIFIED` 29, `PR_OPEN` 13, `INVESTIGATING` 1, `NOT_STARTED` 24. PR #373 CI was still running at snapshot.

Subsequent merges into `main`: #357 (QT-79, #259, commit `69309d5`), #362 (QT-62, #243, commit `b0a08ea`) and #364 (QT-76, #258, commit `2d348ca`); their tracker rows are `CI_VERIFIED` with merge commits. PR #373 (QT-98) is CI green at 41 pass/4 skip. New remediation PR #375 (QT-89, #272, commit `e2856a5`): credentials now use the VC v1.1 context and honest `QTrustEd25519Signature` canonical-JSON proof, legacy `Ed25519Signature2020` is verified only with the v2 context, proof type/purpose/context are checked, claims cannot overwrite `credentialSubject.id`, and input depth/node limits bound verification; the SDK issuer was aligned and docs/OpenAPI updated. Backend VC tests are 20/20 and the full backend suite 81 files, 762 passed, 2 skipped; SDK pytest collection was blocked on this host by missing optional `web3`, while `py_compile` and an isolated SDK issuance check passed. Tracker counts now `CI_VERIFIED` 30, `PR_OPEN` 13, `INVESTIGATING` 1, `NOT_STARTED` 23; #375 CI was queued/running at snapshot.

Follow-up `dc7c7c7` replaced the legacy-context membership check with strict array element equality after CodeQL flagged `js/incomplete-url-substring-sanitization`. CodeQL passes and #375 is CI green at 41 pass/4 skip.

New remediation PR #377 (QT-85, #269, commit `c865d60`): a versioned `schema_migrations` migration runner with advisory lock, SHA-256 checksums, per-migration transactions and fresh/pre-existing Postgres support now runs at standalone boot (owner/admin `QTRUST_MIGRATION_DB_URL` or shared `pgPool` fallback), with `migrate`/`migrate:prod` scripts and SQL copied into `dist/db` by the build. Unit tests pass, gated real-Postgres fresh/pre-existing schema tests pass (3/3 against disposable postgres:16-alpine), the built CLI applied then skipped all 5 migrations, and the full backend suite was 83 files, 764 passed, 3 skipped. Tracker counts now `CI_VERIFIED` 31, `PR_OPEN` 13, `INVESTIGATING` 1, `NOT_STARTED` 22; #377 CI had 34 success, 7 in progress and 4 skipped at snapshot.

PR #375 (QT-89) merged into main as `c3a63db`; tracker #272 is `CI_VERIFIED` with no blockers. #373 (QT-98) received review fix `843baa4`: existing-volume idempotent role/grant upgrade script validated twice, runtime schema CREATE removed/revoked, snapshot table provisioned by admin migration 005 + script, hydrate DDL probes skip existing objects, and role checks now require non-owned tables with RLS+FORCE RLS; real two-tenant test 4/4 and direct RLS assertions passed, full suite 80 files 749 passed 3 skipped. #377 (QT-85) received review rework `b00883e`: immutable `000_baseline.sql`, legacy 000-004 database adoption without DDL replay, explicit refusal of partially initialized legacy schemas, concurrent-runner and legacy-data Postgres tests (5/5), and Compose one-shot migrate service with owner credentials no longer present in the API runtime; full suite 83 files 764 passed 5 skipped and CI was 36 success/5 in progress/4 skipped at snapshot. Tracker counts: `CI_VERIFIED` 30, `PR_OPEN` 14, `INVESTIGATING` 1, `NOT_STARTED` 22.

New remediation PR #380 (QT-59, #240, commit `8d40af8`): `verifyAnchorAgainstChain` validates anchors at retained historical indexes instead of requiring exact local-head equality, and an opt-in scheduled anchor job (`QTRUST_EVIDENCE_ANCHOR_INTERVAL_MS`, default off, non-overlapping, shutdown-safe) starts only when EvidenceRegistry is configured. Anchor service/route/job tests 13 passed; full backend suite 83 files, 772 passed, 2 skipped; tsc 0; on-chain writes remain mocked and no live anchor transaction was broadcast. PR #373 (QT-98) and PR #377 (QT-85) review fixes are now CI green at 41 pass/4 skip each; tracker counts are `CI_VERIFIED` 32, `PR_OPEN` 13, `INVESTIGATING` 1, `NOT_STARTED` 21 (PR #380 CI had 37 success/3 in progress/4 skipped at snapshot).

Owner merges observed: PR #353 (QT-82, #264) merged into main as `954a671` and PR #365 (QT-101, #285) merged as `3317864`; tracker rows #264/#285 are `CI_VERIFIED` with merged commits and no blockers. PR #373 (QT-98) and #377 (QT-85) have green CI at 41 pass/4 skip each after review fixes and await owner re-review; PR #380 (QT-59) is CI green at 40 pass/4 skip with review required. #355/#360/#363 remain open with previous change requests and re-review pending. Current tracker counts: `CI_VERIFIED` 33, `PR_OPEN` 12, `INVESTIGATING` 1, `NOT_STARTED` 21. #244 (QT-60) was inspected: the route already has rate limiting, payload caps/per-org quota and batched/checkpointed verification remain unopened follow-up work.

PR #374 (QT-81, #263) merged into main as `17e8e77`; tracker row #263 is `CI_VERIFIED` with no blockers. Current tracker counts: `CI_VERIFIED` 34, `PR_OPEN` 12, `INVESTIGATING` 1, `NOT_STARTED` 20. Open remediation PRs awaiting owner re-review/review: #355, #360, #363, #373, #377 and #380; #373/#377 have green CI after review rework and #380 is CI green with review required. Remaining unclaimed NOT_STARTED issues were surveyed; #244 (QT-60) requires a broader evidence-storage redesign (field/per-org quotas and batched/checkpointed verification) and was not opened as a partial PR.

Tracker reconciled with open remediation PRs #368 (#242), #344 (#249), #379 (#254), #370 (#255), #376 (#278), #371 (#282) and #369 (#284): those rows are now `PR_OPEN` instead of `NOT_STARTED`. Current counts: `CI_VERIFIED` 34, `PR_OPEN` 19, `INVESTIGATING` 1, `NOT_STARTED` 13. #274 (QT-93) was measured for a bounded implementation: enabling `recommendedTypeChecked` plus a tests-inclusive tsconfig yields 1,050 ESLint errors (281 in src, 769 in tests) and 58 test typecheck errors, so no partial weakened PR was opened.

New remediation PR #382 (QT-100, #283, head `7d858fc`): durable `billing_webhook_events` inbox (migration `006_billing_webhook_inbox.sql`) inserted in the same PostgreSQL transaction as the tenant snapshot and normalized RLS subscription state. Webhook routes serialize same-process duplicate deliveries, flush before returning `2xx`, return retryable `503 billing_webhook_retry` on persistence/lookup failure, and acknowledge committed duplicates with `200 {received:true,duplicate:true}`. Pending transitions retry once instead of re-running, duplicate event-key inserts roll back the new transition, and snapshot-version conflicts rehydrate then re-check the inbox. The migration was renumbered from an earlier `005` draft to avoid collision with open billing checkout-intent work; Compose and the deployment guide were updated. Targeted tests: 20 passed with a disposable `postgres:16-alpine` (`QTRUST_TEST_PG_URL`), with the atomicity file applying migrations 001-006 and passing 4/4 (pre-commit rollback, retry, normalized subscription consistency, duplicate rollback). Full backend suite at `7d858fc`: 88 files, 809 passed, 3 skipped. Typecheck and focused ESLint passed; CI is green at 41 successful, 4 skipped, 0 failed. Tracker row #283 is `PR_OPEN` with PR #382, and counts are now `CI_VERIFIED` 34, `PR_OPEN` 20, `INVESTIGATING` 1, `NOT_STARTED` 12. PR #367 (QT-107, #286) received review fix `3af6837`, requiring nonnegative safe-integer coverage counts, `total >= included`, and `complete === (included === total)` at issuance and verification, with invalid/fractional/underreported tests across every evidence stream; its CI is green at 41 successful, 4 skipped, and a review-fix response was posted. Owner re-review and canonical-PR selection against duplicate #361 remain; no merge was performed and main remains `17e8e77`.

Owner merges into main: PR #338 (QT-87, #267) at `2cd74c7` and PR #303 (QT-47, #229) at `cebef4e`; tracker rows #267/#229 are now `CI_VERIFIED` with no blocker. PR #367 (QT-107, #286) merged into the branch of still-open PR #344 (`fix/qt66-issuer-trust`, commit `26c9105`) rather than main; #344 currently closes only #249, so #286 remains `PR_OPEN` pending owner merge and issue linkage; duplicate PR #361 is closed. PR #380 was closed as a duplicate; PR #378 is canonical for #240 and remains open with `CHANGES_REQUESTED`, so tracker row #240 was corrected from `CI_VERIFIED` back to `PR_OPEN`. PR #383 is closed, making #382 the canonical QT-100 PR. New remediation PR #386 (QT-69, #253, head `6a99e1b`): bounded local + Redis-leased relayer EOA queue; preflight+broadcast serialized without holding the queue through receipt polling; typed busy/timeout handling returns 503 with Retry-After or 202 with the broadcast txHash and background reconciliation; all `/v1/write/*`, signed relay and guarded contract-write/evidence-anchor paths reconcile receipt spend into global + new per-org 24 h budgets; production requires the four relayer guard thresholds plus shared Redis and fails closed without the nonce lease. Focused coverage: 45 passed before the final production-Redis follow-up and the 30-test affected subset rerun passed afterward; full backend suite at `e879338` was 89 files, 818 passed, 2 skipped; typecheck passed at `6a99e1b`; CI at `e879338` was 41 successful / 4 skipped and the follow-up CI was queued/running at this snapshot. PR #382 (QT-100, #283) received review feedback for bounded pending inbox, merge-based conflict recovery preserving unrelated local writes, production fail-closed durability, and real PostgreSQL multi-event/multi-replica tests; review fix `091c8b0` plus main merge `52198ce` was pushed, the review response was posted (with #382 designated canonical), and CI was running at this snapshot. Tracker commit `9c839ff` records counts: `CI_VERIFIED` 36, `PR_OPEN` 19, `INVESTIGATING` 1, `NOT_STARTED` 11. No merges were performed by this round.

Additional owner merge observed: PR #316 (QT-51, #231) merged into main at `0289829`; tracker row #231 is `CI_VERIFIED` and current tracker counts are `CI_VERIFIED` 37, `PR_OPEN` 18, `INVESTIGATING` 1, `NOT_STARTED` 11. PR #382 head is now `52198ce` (review fix `091c8b0` plus main merge), with the review response and canonical designation posted; PR #386 head is `6a99e1b` after the production-Redis fail-closed follow-up. CI runs for both PRs were still in progress at this snapshot. PR #341 is approved and open; PR #344 is open with review required and carries merged #367 changes for #286.

CI update for this round: PR #386 (QT-69) at final head `6a99e1b` is green with 42 successful, 4 skipped, 0 failed checks. PR #382 (QT-100) had its CodeQL check fail at `52198ce` on a false-positive password-hash dataflow through the new snapshot merge path; follow-up `d82a7df` replaced the snapshot change-detection hash with exact serialized-JSON comparison (no suppression), with backend typecheck, ESLint, 33 targeted tests (2 skipped without external Postgres) and real PostgreSQL atomicity/multi-replica tests 6/6 passing. CI was queued/running at `d82a7df` at this snapshot. Tracker head/evidence notes were refreshed; counts remain `CI_VERIFIED` 37, `PR_OPEN` 18, `INVESTIGATING` 1, `NOT_STARTED` 11.

Round 189: owner merges #339 (QT-104, #288) at `b4e2c51`, #341 (QT-68, #251) at `13cdae8`, and #352 (QT-55, #237) at `f24be68`; tracker rows #288/#251/#237 are `CI_VERIFIED` with no blockers. PR #382 (QT-100, #283) is CI-green at final reviewed head `d82a7df` (41 successful, 4 skipped, 0 failed): the review-fix recovery work and CodeQL false-positive fix are validated, #383 is closed, #382 is canonical, and owner re-review/merge plus merge-order reconciliation with #376/#377 remain. PR #386 (QT-69, #253) is CI-green at `6a99e1b` (41 successful, 4 skipped); the earlier 42-success count in the description was corrected. Existing PR #387 (QT-61, #245, head `aedc89b`) from the parallel factory run is CI-green (40 successful, 4 skipped); it adds the bounded PQC worker pool, PQC auth/quota, async scrypt/fingerprints, proxy-policy updates and event-loop-lag gauge. A separate QT-61 implementation was prepared locally during this round but was not opened as a duplicate PR; tracker row #245 now points at canonical #387. Tracker commit `bcf08a9` records counts `CI_VERIFIED` 39, `PR_OPEN` 17, `INVESTIGATING` 1, `NOT_STARTED` 10. Main is at `f24be68`; no merges were performed by this round.

New remediation PR #395 (QT-93, #274, head `f828179`): backend ESLint now enables `recommendedTypeChecked` for `src` (async-safety rules errors, 288 legacy findings exposed as warnings); `tsconfig.test.json` brings all tests into `npm run typecheck` and 62 strict test-typing errors were fixed without deleted assertions or suppression comments; OpenAPI paths are generated from the live Fastify route table while preserving 63 component schemas, bringing `backend/openapi.yaml` to 114 paths / 121 operations / 121 unique operationIds, with `openapi:generate`/`openapi:check` commands and a whole-app drift test. Verification: lint error gate exit 0, both TypeScript configs pass, `openapi:check` passes, focused OpenAPI/docs tests 10 passed, and the full backend suite with isolated data/evidence paths passed 94 files / 847 tests / 2 skipped. CI was queued/in progress at snapshot. Tracker row #274 is `PR_OPEN`; counts are `CI_VERIFIED` 39, `PR_OPEN` 21, `INVESTIGATING` 1, `NOT_STARTED` 6. No merges were performed by this round.

Round 191: PR #395 (QT-93, #274) is now CI-green at head `f828179` with 42 successful and 4 skipped checks. PR #392 (QT-57, #239, head `370e6d1`) and PR #393 (QT-83, #262, head `ef8f526`) are CI-green at 41 successful / 4 skipped each and remain `REVIEW_REQUIRED`. A parallel factory run opened PR #397 (QT-86, #268, branch `fix/qt86-enterprise-lifecycle`, head `26d8293`) with frontend/backend changes for invitation issuance/acceptance, password recovery, multi-organization login selection, verified-email gates and versioned `scrypt2` hashing. An independent local QT-86 implementation was also developed and passed backend typecheck, lint, 41 targeted lifecycle/persistence tests and the full backend suite at 94 files / 852 passed / 2 skipped, but it was not pushed or opened as a duplicate because #397 is canonical; review comments were posted on #397 for two concrete gaps: password reset does not bind access tokens to `credentialVersion` (pre-reset access tokens remain valid for up to 8 hours), and concurrent invitation acceptance can hit a createUser race returning 500. #397 CI was 39 successful, 4 skipped, 2 in progress at snapshot; review=REVIEW_REQUIRED. Tracker row #268 is now `PR_OPEN` pointing at #397; tracker commit `9a6375e` records counts `CI_VERIFIED` 39, `PR_OPEN` 24, `INVESTIGATING` 1, `NOT_STARTED` 3. Main remains at `f24be68`; no merges were performed by this round.

Round 192 (2026-12-29, verified via live `gh` and local runs): main remains `f24be68`; snapshot shows 36 open issues and 38 open PRs. Every open remediation issue in the QT-47..QT-109 family has an open remediation PR (#227 is the parent audit), including newly opened PRs #398 (QT-84), #399 (QT-65), #401 (QT-48) and the reviewed update on canonical #382 (QT-100).

New remediation evidence:
- PR #393 (QT-83, head `5baade9`) combines AES-GCM AAD envelopes, mandatory webhook secrets, DNS-pinned destination challenge verification, per-org subscription index and atomic Redis/memory rewrites. It has 79 focused tests across 8 files, typecheck/lint clean, and 47/47 CI checks pass. Its clean squashed history avoids transient test-secret literals that failed gitleaks on the superseded #391.
- PR #398 (QT-84, head `a26929e`) adds indexer confirmation depth, historical fan-out cutoff, durable `indexer_events` claims, `indexer_dead_letters` with structured alerts and `indexer_dead_letters_total`, statement timeout, and O(n log n) ordering. It has 16 indexer tests, 37 targeted tests, full backend 93 files / 850 passed / 2 skipped, and 45/45 CI checks pass.
- PR #399 (QT-65, head `7294fed`) adds explicit Stripe status mapping, paid-only checkout activation, `lastProviderEventAt` ordering, timestamp-bound internal HMAC with separate Stripe secret, provider period updates and provider cancellation on free downgrade. It has 7 new lifecycle tests, full backend 94 files / 852 passed / 2 skipped, and 45/45 CI checks pass.
- PR #344 (QT-66 + stacked QT-107) now references Fixes #286 in its title/body; PR #382 (QT-100) is canonical at head `39eb8c5` with review-reconciliation evidence posted; PR #401 is the canonical QT-48 implementation opened by the parallel worker and was still running its checks at this snapshot.
- Reran cancelled infrastructure jobs for #369, #376, #394 and #360; their remaining check failures cleared. PR #388 report received this addendum to replace its stale 10-PR/67-issue snapshot and retrigger the current title check.
- Remaining failed security checks at snapshot: #401 gitleaks/CodeQL, #368 CodeQL, #355 Semgrep plus architectural exactly-once charging review, and #346 CodeQL. They belong to active parallel workers or require architectural/review decisions. No merges were performed by this session; owner review/merge remains required for all green PRs.

Round 193 (2026-12-29): PR #401 (QT-48) was closed by the owner as superseded by clean replacement PR #402 (head `1877e6f`), preserving the bounded-persistence implementation as one commit; #402 had 16 passing checks and 27 pending with zero failures at snapshot. Earlier failures on #368, #346 and #360 cleared through reruns/updates, and at this snapshot no open PR reported a failed check. PR #355 (QT-80) remains pending on latest head `dbd5c97`. Main remains `f24be68`; owner review/merge authority still applies.

Round 192: QA introduced QT-48 (#230) as new PR #402 (branch `fix/qt48-bounded-persistence-clean`, head `1877e6f`). It adds dirty-tracking flush fast paths, O(1) tenant API-key digest lookup, coalesced usage counters with bounded retention, refresh-token indexes/pruning and incremental audit-chain verification, while documenting residual gaps (mutating snapshot writes remain whole-state; audit storage remains unbounded; no live Postgres wall-clock benchmark). The original PR #401 was closed as superseded after a synthetic test fixture triggered gitleaks and test dataflow triggered CodeQL; #402 uses clean single-commit history without force-pushing or suppressing scanners. Final verification on the clean branch: backend typecheck and ESLint error gate pass, focused qt48 + normalized-store tests 19 passed, and full backend suite 94 files / 860 passed / 2 skipped with isolated data/evidence paths. Tracker #230 is `PR_OPEN` at #402. QT-84 (#266) is represented by PR #398 head `a26929e` (CI 41 successful, 4 skipped). QT-65 (#247) is now represented by PR #399 head `7294fed` (CI 41 successful, 4 skipped) covering paid-only activation, explicit provider statuses, event ordering, separate timestamp-bound internal webhook secrets, provider period persistence and downgrade cancellation. All 67 tracked findings are now represented by either `CI_VERIFIED` merged fixes or open PRs: tracker commit `64deef5` records counts `CI_VERIFIED` 39, `PR_OPEN` 27, `INVESTIGATING` 1, `NOT_STARTED` 0. PR #402 CI was still running at snapshot (22 successful, 5 in progress, 12 queued, 4 skipped, 1 neutral; CodeQL analysis passed and alert check neutral, gitleaks queued). Main remains `f24be68`; no merges were performed by this round.

Round 192 CI update: PR #402 (QT-48, #230, head `1877e6f`) is CI-green with 40 successful, 4 skipped checks; CodeQL analysis and alert checks, gitleaks, backend build/tests and all remaining required checks pass. Its clean single-commit branch superseded closed PR #401. PR #397 (QT-86, #268, head `21bcdf8`) is CI-green with 42 successful, 4 skipped checks; the author fixed and tested both reviewer findings (access tokens now carry and revalidate `credentialVersion`; invitation acceptance consumes a persisted `jti`, rechecks after the async KDF, and rejects replay). An acknowledgment comment was posted on #397. Tracker commit `3f8e03e` records the green CI evidence and review fixes; counts remain `CI_VERIFIED` 39, `PR_OPEN` 27, `INVESTIGATING` 1, `NOT_STARTED` 0. Every one of the 67 tracked findings is now represented by a merged/CI-verified fix or an open remediation PR, while owner review/merge remains the pending authority boundary. Main remains `f24be68`; no merges were performed by this round.

Round 193: Addressed the outstanding review feedback on the canonical master tracker PR #333 at commit `656db68` (docs-only). All 67 per-issue rows were reconciled against live GitHub PR state: `CI_VERIFIED` now means the fixing PR is merged into main with recorded evidence (production deployment explicitly not claimed), while every open PR is `PR_OPEN` with live CI and review decision, and `CHANGES_REQUESTED` rows explicitly state outstanding review blockers. Refreshed the snapshot to 36 open GitHub issues / 38 open pull requests, rebuilt the open-PR inventory table, linked previously omitted merged PRs #374/#377/#375/#373, corrected stale 'Not started' narratives for PR-backed rows, and marked #320/#327 superseded with PR #333 as the sole canonical tracker. Reconciled counts are `CI_VERIFIED` 31, `PR_OPEN` 35, `INVESTIGATING` 1, `NOT_STARTED` 0. A reviewer response was posted; CI at snapshot was 39 successful, 4 skipped, 1 in progress, no failures. Main remains `f24be68`; no merges were performed by this round.

Round 194 (supplemental repo-wide security audit): The mandatory original PRs #222, #225, #226 and #228 are all merged and approved. The reported high Dependabot alert #202 plus low alerts #200/#201 (node-forge in `deploy/demo-estate`) are represented by open PR #390 head `de6ef84` (CI 40 successful, 4 skipped); no duplicate was opened. Code-scanning/OSV alert #69 reported seven Starlette advisories in `services/ml-inference`; new PR #403 head `55ad723` upgrades FastAPI to 0.168.5, adds an explicit Starlette 1.11.2 security-floor pin, updates Pydantic to 2.14.4 and uvicorn to 0.58.0, aligns the CI ML test install, and adds dependency/CI consistency tests. Local verification: 11 ML tests passed, pip resolver dry-run exited 0, CI is green (40 successful, 4 skipped). New PR #405 head `3e14d9c` adds `.github/dependabot.yml` covering all 16 first-party manifest entries (GitHub Actions, 4 npm directories, 7 pip directories, 4 Docker directories), with grouped minor/patch updates, a 3-PR limit per entry, and the required 7-day cooldown on every entry after Semgrep feedback; it also adds a stdlib-only coverage regression test wired into the Repository Layout workflow and updates `docs/GITHUB_GOVERNANCE.md`. The repository-level Dependabot automated security fixes setting was enabled and verified (`enabled=true`, `paused=false`). PR #405 verification: official SchemaStore Dependabot schema validation passed, coverage tests 3 passed, and Semgrep SAST, CodeQL, gitleaks, Dependabot config validation and Repository Layout are green; CI at snapshot was 41 successful, 2 in progress, 4 skipped with no failures. Remaining high Scorecard alerts are 25 vendored benchmark JARs (Binary-Artifacts, under `benchmarks/external/`) and one Branch-Protection score-5 warning; main branch protection already enforces 33 required checks, one code-owner approval, stale-review dismissal, and admins, and is not weakened. Main remains `f24be68`; no merges were performed by this round.

Round 195: Refreshed the top-level remediation report to the current verified state. Section 2 now records 40 open PRs, 36 open issues and 148 merged PRs (2026-12-29 snapshot). Section 3 now contains a complete 67-row per-issue table generated from the canonical tracker using only the permitted statuses: 31 `VERIFIED_FIXED` (merged with recorded evidence; production deployment not claimed) and 36 `STILL_OPEN` (35 QT findings with open PRs plus parent audit #227). Section 7 now records all four mandatory original PRs #222/#225/#226/#228 as MERGED and APPROVED with dates and merge SHAs, replacing the earlier 'not re-verified' placeholder. A reading note clarifies that later dated addenda supersede historical intermediate sections. Supplemental supply-chain PR #403 (Starlette OSV remediation) is CI-green at 40/4; PR #405 (Dependabot coverage) is now fully CI-green at head `3e14d9c` with 43 successful and 4 skipped checks, and automated security fixes remain enabled; PR #390 (node-forge alerts) is CI-green at 40/4. Main remains `f24be68`; no merges were performed by this round.

Round 197 (live governance verification): With main unchanged at `f24be68`, the protected-branch parity automation was exercised directly: `scripts/check_protection_parity.py --selftest` reported PASS, and a live comparison using the authenticated admin token (passed only through the process environment) returned `parity: agree on every compared field` with classic protection and ruleset `30411220` (`main-protection`) both carrying 33 required contexts. The comparator and its selftest cover actor identity (`actor_type`/`actor_id`), bypass mode, admin-enforcement equivalence, required checks, strictness and review settings. Repository governance files present on main include a single CODEOWNERS file (`* @humoge7502` plus path rules), SECURITY.md, issue/PR templates and Release Drafter configuration. Live repository settings show secret scanning enabled, secret scanning push protection enabled, Dependabot security updates enabled, `sha_pinning_required=true`, default workflow token permissions read-only, and `can_approve_pull_request_reviews=false`. PR states at snapshot: report PR #388 is CI-green at 40 successful / 4 skipped (HEAD `3b78e49`, REVIEW_REQUIRED); tracker PR #333 at `c912176` has 39 successful / 4 skipped / 1 in progress (Solidity Tests) with no failures and remains CHANGES_REQUESTED; supplemental PRs #403, #405, #397 and #390 are CI-green at 40/4, 43/4, 42/4 and 40/4 respectively. No merges were performed by this round.

Main integration verification (2026-12-29): A clean detached worktree at `origin/main` `f24be68` was validated independently of the open PR branches. Backend: `npx vitest run --testTimeout=120000 --hookTimeout=180000` with isolated `QTRUST_DATA_DIR`/`QTRUST_EVIDENCE_DB_PATH` passed **93 files, 845 passed, 2 skipped** (exit 0). Frontend: `npm test` passed **48 files, 380 tests** (exit 0) and `npx tsc --noEmit` passed (exit 0). No files in the worktree were modified. No merges were performed; these results confirm the current merged baseline before the pending PR queue is integrated.

Extended clean-main verification (2026-12-29, clean detached worktree at `f24be68`): Solidity `forge test --root contracts` passed **22 suites / 249 tests** with invariant runs (0 failed, 0 skipped); Python `pytest qtrust_ai scanner-service inspector -q` exited 0 with no failures; ML inference `pytest services/ml-inference/tests -q` passed; `ruff check .` passed; `npm audit --omit=dev --audit-level=high` reported **0 vulnerabilities** in backend, frontend and docs-v2; `docker compose -f docker-compose.demo.yml config --quiet` passed; `docker compose --env-file .env.example -f docker-compose.yml config --quiet` passed only after supplying synthetic required secrets in the process environment (without them it fails closed for `QTRUST_JWT_SECRET`, `QTRUST_KMS_MASTER_KEY`, `QTRUST_BILLING_WEBHOOK_SECRET`, `QTRUST_ML_API_KEY`). Root `python -m unittest discover -s tests` ran 40 tests with two Windows-only errors: `tests/test_automation_catalog.py` resolves `bash` to WSL `C:\Windows\System32\bash.exe`, passes Windows script paths, and then hits WinError 32 during temp-directory cleanup for the two backup scripts; the other 38 tests passed. Re-running both backup `--help` comparisons with Git Bash directly returned exit 0 on both sides and byte-identical 8-line output. No files in the clean worktree were modified. Backend and frontend full-suite results were recorded in the preceding note.

Windows test-portability follow-up (2026-12-29): PR #406 at head `d52ac97` fixes the Windows root-test harness: on Windows `shutil.which("bash")` resolved to WSL's `C:\Windows\System32\bash.exe`, which cannot consume Windows script paths; the new `_posix_bash()` helper prefers Git Bash and passes `Path.as_posix()` arguments. `python -m unittest discover -s tests -v` now passes **40 tests** on Windows (previously 40 ran with 2 cleanup errors). CI is green at **42 successful / 3 skipped**. No application code, dependencies, workflows or security gates changed.
