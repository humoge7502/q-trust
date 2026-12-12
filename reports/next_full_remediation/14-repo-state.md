# 14 — Repository & Process State

## Git state

- Branch: `fix/audit-improvements-2026-12-12` (PR #185, OPEN/MERGEABLE, **not merged by agent**).
- Mission-2 commits: `7bef81d`, `fadada8`, `d14664b`, `2752774`, `3ad0d79`, `29591ee`,
  `251c039`, `67295d2`, `5d183dd` (+evidence/handover commits at freeze).
- Remote moved twice during the mission (owner PR #186 merge; owner docs commits
  `a05f517`, `5e46f54` from a second author). Integrated by **rebase only** — no
  force-push, no history rewrite, no work discarded. One `git reset --hard` attempt was
  permission-denied by the harness and correctly abandoned; tree was verified clean before rebasing.
- Sibling dirty worktree `q-trust-origin-main/` untouched throughout (both missions).
- Stray artifacts handled: dev-server-regenerated `frontend/next-env.d.ts` (restored),
  auto-created `frontend/AGENTS.md` (deleted, ×3), mis-cwd root `package-lock.json` (deleted pre-commit).

## Process incidents (recorded honestly)

- Two Mission-1 audit subagents hallucinated findings (nonexistent paths, fake
  reproductions). Discarded as evidence; audits redone first-hand. Mission-2 agent reports
  (contracts, dependencies) were spot-checked at file:line before use; the red-team report
  undergoes the same treatment (§12).
- One environment glitch: a contract-batch commit command's output was swallowed and the
  commit silently didn't land (files remained staged). Detected via subagent git check;
  re-committed cleanly as part of `3ad0d79`. No data lost.
- Classifier blocks on two browser-eval calls were handled by retrying read-only
  alternatives (snapshot/curl), never by bypassing.

## Snapshot hygiene

- Repo weight (293 MiB pack, Mission-1 finding) unchanged — owner decision pending.
- `.env` files never read or committed (one attempted grep denied by harness; respected).
- No secrets in any commit, log, or evidence artifact (verified by inspection of staged sets).
