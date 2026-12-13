# DeFy'27 Audit — 17 Evidence Register

Every load-bearing claim → its evidence. Access date 2026-12-12.

## Repo evidence (lead-verified unless noted "agent")

| Claim | Evidence |
|---|---|
| PR #188 merged `afe5f2a`; #187 closed unmerged | `gh pr view` state/mergeCommit; `git log origin/main` |
| M2 package 00–18 NOT on main | per-file `git cat-file -e origin/main:<path>` → MISSING |
| Canonical F1 arithmetic | recompute TP932/FP74/FN87 → 0.9264/0.9146/0.9205 (lead + A4 + reviewer, three independent computations) |
| Leakage 0.8763/0.9224/0.0 | `eval_leakage_audit.json` (A4 recomputed) |
| Hash-fallback unlabeled ML (F-ML-1) | `code_detector.py:685-686,881-888,909` (lead-read) |
| Declared-size budget gap (T-1) | `scan_core.py:97,141,164` (lead-read) |
| No resolved SHA in scan result (T-2) | `repo-scan.ts` ref handling (A3 + A2 concur; lead grep) |
| No supersedes/engine_version | grep zero hits (lead) |
| EAS script exists with 3 schemas | `contracts/script/RegisterSchemas.s.sol:20-51` (lead-read) |
| 11 contracts (A1 miscount corrected) | `ls contracts/src/*.sol` = 11 (lead) |
| Laptop+tunnel topology | `deploy/STATUS.md:12-14,32,77-82` (lead-read) |
| audit:live 146/146 (2026-10-21) | `deploy/STATUS.md:146-171` (A1) |
| DAO UI absent | frontend grep DAO/grant = 0 substantive (lead + A6) |
| Backend never calls CryptoCodeDetector | grep backend/src = 0 (lead) |
| Space Apache vs card MIT mismatch | `index.html:158` vs `hf-cards/q-trust-codebert.md:2` (lead) |

## External sources (official-first)

| Source | URL | Used for |
|---|---|---|
| Devpost DeFy'27 | https://defy-27.devpost.com/ (HTML saved: evidence/devpost-homepage.html) | dates, team 4–6, criteria, prizes, format |
| DAO Community site | https://defy.daocommunity.in/ (saved) | corroboration (thin) |
| Unstop listing | https://unstop.com/hackathons/defy27-...-1806122 (HTTP 200) | registration channel |
| EAS contracts repo | https://github.com/ethereum-attestation-service/eas | schema/attest/revoke, Base predeploys |
| EAS / attest.org | https://attest.org/ | chains, zero-fee model |
| eas-sdk npm | https://registry.npmjs.org/@ethereum-attestation-service/eas-sdk (2.10.0) | SDK maturity |
| Sign Protocol org | https://github.com/sign-protocol (renamed "Sigil"); docs DNS-fail | rejection rationale |
| Scorecard | https://github.com/ossf/scorecard | competitor baseline |
| BadgeApp | https://www.bestpractices.dev/ | self-attest gap |
| CodeQL / Semgrep / Sonar / Snyk / GH scanning / Trivy | docs.* linked in A5 report (`04_`) | landscape |
| Sourcify / Immunefi Vaults | github.com/ethereum/sourcify; immunefi.com/vaults | binding/demand precedents |

## NOT VERIFIED register (explicit)

Exact Round-1 deadline/timezone; TRK-02 track existence on official
pages; judging weights; /rules full text (403); Sign Protocol current
capabilities; Gitcoin/Allo + audit-registry products (unfetchable);
HF Space live inference; Vercel current state beyond pause evidence;
near-duplicate leakage; CIs; per-file upstream licenses of corpora;
any user demand beyond fetched docs.
