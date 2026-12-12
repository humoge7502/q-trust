# 01 — Rebaseline & PR #185 Acceptance (Phase A)

## Baseline (verified 2026-12-12)

- Branch `fix/audit-improvements-2026-12-12`, PR #185 OPEN / MERGEABLE.
- Mission-1 commits `4c420e8` + `6b78c04` present; local `main` = `83f27bd`.
- Sibling worktree `q-trust-origin-main/` (dirty WIP) deliberately untouched in both missions.

## Acceptance checks

- PR #185 CI at baseline: 34 pass, 1 fail, 3 skipping (env-gated).
- **Sole failure: "ABI Bindings Match Forge Artifacts"** — `4c420e8` added governance
  `cancel`/`scheduleUpgrade` without regenerating bindings. Fixed by
  `python3 scripts/generate_abis.py` (+192 lines, idempotent), committed `7bef81d`, pushed.
- Semgrep SAST: **pass** — confirms Mission-1 fixture annotations resolved the blocker without
  suppressing findings (see §03).

## Independent diff review (Mission-1 fix-set)

Re-read first-hand: proxy authorization invariant (route classes vs backend `requireApiKey`
placement), traversal guard, planner caps/deadline, generic-error collapse, dev-issuer gate,
IPFS pinned fetch, semgrep exclusions. Two subagent reports hallucinated (nonexistent paths,
claimed reproductions with zero tool use) and were **discarded**; the backend and SDK audits
were redone first-hand (results in §04/§05/§06).

## Semgrep integrity

- Image pinned `semgrep/semgrep:1.187.0`; `--config auto` (ruleset mutable — residual, §17).
- 75 raw findings decompose as: 49 benchmarks/external + 5 inspector/benchmarks (fixtures,
  directory-excluded, verified), 21 pickles-in-pytorch (rule-excluded; all 29 `torch.load`
  sites grep-verified `weights_only=True`), 0 in CI config.
- 47 `nossemgrep` annotations spot-verified: intentional scanner probes/benchmarks only;
  no production finding currently hidden. Standing trap documented in §17.
