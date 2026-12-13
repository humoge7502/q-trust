# Q-Trust — Blockers & Owner Actions (Mission 4)

Everything below needs the owner (keys, money, merge authority, or a
human decision). Nothing here was executed or faked in this mission.
Ordered by score impact.

## P0 — unlocks the 90+ claim

1. **Live EAS schema registration + first attestation** (testnet first).
   ```bash
   export QTRUST_DEPLOYER_PRIVATE_KEY=…   # via env only, never chat
   forge script contracts/script/RegisterSchemas.s.sol \
     --rpc-url https://sepolia.base.org --broadcast \
     --private-key "$QTRUST_DEPLOYER_PRIVATE_KEY"
   # set QTRUST_EAS_SCHEMA_UID from the BOUND_ASSESSMENT_SCHEMA_UID log line,
   # then anchor one real manifest via backend eas-anchor.anchorAssessmentToEas
   ```
   Outcome: §05 becomes "live", §06 gets a chain-resolved VALID, scorecard
   gains the docked verification/deployment points.

2. **UUPS upgrade deploy of extended `ComplianceAttestation`**
   (bindAssessmentManifest). Existing timelock path (7-day
   TimelockController): schedule → wait → execute. Needs the deployer key;
   schedule blocklists already guard upgrade selectors (M2 G-2).

3. **Commit + PR the Mission 4 diff.** This mission explicitly forbade
   committing without authorization, so the entire change set is
   uncommitted on `fix/mission3-scientific-integrity` @ 5ab13ca.
   Suggested: one PR, `feat(mission4): commit-bound assessments, EAS
   mirror, fail-closed lifecycle` — expect minor conflicts with
   `origin/main` ef1c470 (#189 salvage, #190 dep overrides touched
   backend package files, not Mission 4 files; verify at PR time).

## P1 — demo credibility

4. **Container-run the demo profile once** (any machine with Docker):
   `docker compose -f docker-compose.yml -f docker-compose.demo.yml up -d --build`
   then the 6-minute script in §12. Closes the "reviewed, not run" gap.
5. **Unpause Vercel** (`q-trust` + `qtrust-backend`) or accept the demo
   profile as the canonical judge path. Paused state was observed in
   earlier missions; verify current status before announcing URLs.
6. **HF Space manual check:** open the Space, run one live inference,
   confirm the browser ONNX path still loads models v4 (last verified
   statically in Mission 3; live inference remains NOT VERIFIED).

## P2 — hygiene (safe to batch)

7. Delete the untracked forge `cache/` at repo root (my build artifact;
   removal was denied by the permission prompt this session — owner's
   call at commit time; also add `cache/` to .gitignore if desired).
8. Create repo-level `AGENTS.md` / `CLAUDE.md` / `GEMINI.md` pointing at
   the PLI vault + this package (absent since Mission 3 noted it).
9. Trivy DB: pre-bake into CI/deploy images so §10's two-engine path is
   routine, not network-dependent.

## Decisions needed (no code can answer these)

- Mainnet vs testnet for the first live EAS attestation (recommendation:
  Sepolia first, mainnet after the demo).
- Whether `ComplianceAttestation`'s generated ABI should be added to
  `scripts/generate_abis.py`'s contract set (currently 10 contracts; the
  contract is only exercised via forge/deploy scripts today).
- DeFy'27 logistics carried over from the audit: team of 4–6 REQUIRED
  (official), Unstop registration, exact Round-1 deadline/track still
  NOT VERIFIED on official pages fetched 2026-12-12 — confirm before
  relying on the brief's 15 Dec date.
