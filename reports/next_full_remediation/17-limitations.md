# 17 — Limitations & Owner Actions (consolidated, nothing hidden)

## Owner actions (prepared, require owner authority/credentials)

1. **Merge PR #185** once CI is fully green (env-gated skips acceptable). Agent never merges.
2. **Create `VERCEL_TOKEN`** secret (repo Settings → Secrets → Actions; Vercel token scoped
   to this project only). Name exact; never via chat. Consider pinning `vercel` CLI version
   in the workflow at the same time (§10).
3. **Rotate governance PROPOSER to a multisig (H-1)**. Design: grant wrapper `PROPOSER_ROLE`
   to the multisig *before* renouncing deployer (today `scheduleGrantRole*` only allows
   `account == timelock`, so the grant must ride a timelocked op or a deploy-time change).
   Until then the deployer EOA can queue upgrades/cancels behind the 7-day public delay.
4. **Publish a signed deployment manifest** for the Base Sepolia registries (proxy
   addresses, role matrix incl. multisig/timelock holders, deployment block) — makes
   deployed state reconstructable without RPC credentials (§07).
5. **Dependabot triage**: merge green minors as desired; **do not blindly merge** crypto
   majors (#62 noble/curves, #64 scure) or wagmi 3 (#17) — needs coordinated testing.
   Debug #170 (dompurify high) and #172 before merging. Rebase #128 (conflicting).
6. **Docker**: start the daemon and build all three images, or approve a PR-time
   build-only Docker job (frontend currently has no CI build) (§09).
7. **`__gap` reserves (M-1)** before the next live upgrade of any registry; **guardian
   pause role (M-4)** is a product decision (7-day emergency latency today).
8. Set `QTRUST_ENFORCE_MODEL_MANIFEST=1` in compose if strict checkpoint manifest
   enforcement is desired (currently opt-in, off).

## Documented residuals (accepted risk, with reasons)

- **Static-tier CSP `'unsafe-inline'`** — nonces impossible on prerendered HTML without
  all-dynamic rendering; static pages render no server-side user-controlled HTML (§02).
- **Session sliding expiry has no absolute cap** — known TD carried from Mission 1.
- **400-before-401 on schema'd keyed routes** — framework ordering; no data oracle (§04).
- **`GET /v1/webhooks/subscribers` unreachable via proxy** — safe-direction; no UI caller (§04).
- **Semgrep `--config auto` ruleset is mutable** (image pinned, rules not); repo-wide
  `pickles-in-pytorch` exclusion is a standing trap mitigated by CodeQL overlap (§01).
- **Unpinned tool installs** in CI (`pip install build/twine/pip-audit/ruff`, `vercel@latest`,
  Foundry `stable`) — pin when touching those workflows.
- **Version skew**: Node 20/22 (25 proposed), Python 3.11/3.12/3.14 (3.15 proposed),
  viem FE/BE minor mismatch, 5 nested @noble/curves versions (§03).
- **SDK canonicalization is bespoke** (sort-keys JSON), not JCS/RDFC — interop caveat (§06).
- **DID rebinding detection contacts rebound host once** — pattern-inherent (§06).
- **CIDv1 regex looseness** — accepted; fixed gateway + pinned DNS bound the risk (§05).
- **Planner verify-at-boot only** + silent heuristic fallbacks in serverless twins (§06).
- **Repo weight (293 MiB pack)** — surgery is an owner decision (Mission 1).

## Explicit non-claims

- Q-Trust is **not** claimed production-ready merely because tests pass (§23 discipline).
- No on-chain deployed-state claim is made anywhere in this package (§07).
- No Docker image correctness claim beyond static inspection (§09).
- No performance improvement is claimed; baselines only (§13).
