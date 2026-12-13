# Mission 4.1 — Remaining Defects & Owner Actions (draft, finalized at freeze)

## Owner actions (ordered by score impact)

1. **Live EAS registration + first attestation (Sepolia first).**
   Exact commands in `04_EAS_AND_BASE_PROTOCOL_VALIDATION.md`. Unlocks:
   §05 becomes chain-grade evidence; verification/deployment scorecard
   deductions retire; the 90+ label becomes reachable.
2. **UUPS upgrade of ComplianceAttestation** via timelock (storage slot-9
   append verified §07; rehearse on Sepolia fork first).
3. **Container-run screenshots** for §13 (stack is compose-valid; capture
   once backend image lands — or run the §09 commands on any Docker host).
4. **Commit + PR** the M4+M4.1 diff (no authorization given in either
   mission; branch `fix/mission3-scientific-integrity` @ 5ab13ca +
   uncommitted work). Expect minor overlap review vs origin/main ef1c470.
5. **Vercel unpause** decision (hosted demo) vs demo-compose-as-canonical.
6. **HF Space live-inference manual check** (still NOT VERIFIED live).

## Open defects / residuals (none P0/P1)

- Trivy DB freshness is operator-refreshed (`--skip-db-update` after warm-up).
- Predeploy upgradeability (Base governance) — impl pinned, re-verify post-fork.
- `cache/` forge artifact at repo root (untracked, mine, deletable by owner).
- Repo-level AGENTS.md/CLAUDE.md/GEMINI.md still absent (PLI vault is the
  continuity system; creating them is an owner-level preference call).

## Decisions needed

- Mainnet vs testnet for first live attestation (recommendation: Sepolia).
- Whether ComplianceAttestation belongs in the SDK's public ABI surface
  long-term (currently bound in generated files after F1 fix).
