# 19 — Owner Actions & Blockers (Mission 4.2)

**Date:** 2026-12-13
**Rule:** everything here is owner-gated. None of it was executed, faked,
or worked around in this mission. No secrets were requested in chat.

## Required before "production-complete" claims (in order)

1. **Provide a funded Base Sepolia deployer key** via environment only
   (`QTRUST_DEPLOYER_PRIVATE_KEY`, never paste into chat/code), then:
   a. Register the bound-assessment EAS schema (script:
      `contracts/script/RegisterSchemas.s.sol`; encoding verified live
      in §07, selector `0xf17325e7`).
   b. Set `QTRUST_EAS_SCHEMA_UID` + `QTRUST_EAS_SIGNER_KEY` (operator env)
      and submit the first real anchoring for a bound assessment.
   c. Verify with the standalone CLI (`verify-assessment.ts`) end-to-end
      against the real attestation — the full lifecycle demo.
2. **Timelock UUPS upgrade** of `ComplianceAttestation` to deploy the 4.2
   guards (self-supersession / revoked-bind / revoked-predecessor /
   meaningful revert args) on-chain, via the 7-day timelock + G-2
   allowlist flow. Until then, those guards exist in code + tests only —
   the deployed contract still has the old behavior. **Say so to judges.**
3. **Merge the release branch** (`release/mission-4-2-final-polish`) into
   `main` via PR (owner merge authority; 4.2 pushed the branch only,
   per authorization — no PR was opened automatically).
4. **Confirm DeFy'27 official details** on Unstop/Devpost: exact Round-1
   deadline, track list, team-registration mechanics (4–6 required).
   The working brief's dates/track are NOT VERIFIED officially.
5. **Rehearse the live demo** from `docs/DEMO_RUNBOOK.md` on the actual
   judge machine/network; optionally record the 6-minute walkthrough
   (no recording was fabricated in 4.2 — `recordings/` is empty by design).

## Optional / next-tier

6. **Unpause Vercel** (hosted frontend) and set a real
   `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID` (the production build guard
   correctly refuses `demo` without the explicit opt-in).
7. **HF Space manual check:** open
   `huggingface.co/spaces/KRISHNAPURI/q-trust-scanner`, run one live
   in-browser inference, confirm the detector loads (sandbox cannot
   certify browser inference — carried from Mission 3).
8. **Trivy DB freshness:** the two-engine path works (GHCR, 20 m); schedule
   periodic DB refresh on any always-on deployment.
9. **Committed Python dev venv** (host currently lacks one; 4.2 used an
   isolated `uv` env). Also decide the dated top-level analysis docs in
   §10 (stale-flagged, preserved).
10. **Mainnet decision** (chain, budget, external audit) — explicitly
    out of scope until 1–3 above are done.
11. **Contract storage-map redesign** for O(n) supersession scans
    (future hardening; current risk is self-griefing gas only).

## Blockers that stop a "90+ / COMPLETE" claim today

- No live EAS attestation exists (owner key) → Public anchor step is
  *ready + verified encoding*, not *proven end-to-end*.
- 4.2 contract guards are not on-chain (timelock upgrade pending).
- No production deployment (Vercel paused) → hosted-judge path is the
  laptop demo compose (proven) or HF Space (manual check pending).

These three are why the verdict (§20) is **MAJOR PROGRESS — OWNER
ACTIONS REMAIN**, not a 90+ claim. They are owner actions, not code gaps.
