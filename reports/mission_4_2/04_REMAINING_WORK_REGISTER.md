# Mission 4.2 — Remaining Work Register (from 4.1 close-out)

Classification: **NOW** = safe to implement this mission · **OWNER** =
needs key/authority · **BLOCKED** = external service · **DONE** = verified.

| # | Item (source: 4.1 §17) | Class | 4.2 action |
| --- | --- | --- | --- |
| 1 | Live EAS registration + attestation | OWNER | Prep complete (§04 runbook); stop at key boundary; exact owner steps documented |
| 2 | UUPS upgrade of ComplianceAttestation | OWNER | Fork-rehearsal script review only; no tx |
| 3 | Container screenshots for judge UX | **NOW** | Start demo stack, capture real screenshots via browser tooling (§08 evidence) |
| 4 | Commit + push | **NOW (authorized by 4.2 brief)** | New branch `release/mission-4-2-final-polish`; commit reviewed diff; push; verify remote |
| 5 | Vercel unpause decision | OWNER | Document; do not activate billing |
| 6 | HF Space live-inference check | BLOCKED (needs browser/account session) | Attempt read-only fetch; else document NOT VERIFIED |
| 7 | Trivy DB freshness | **NOW** | Runner already warms DB; document operator refresh duty |
| 8 | Forge `cache/` artifacts | **NOW (done)** | Gitignored (`.gitignore` +3); dirs left ignored |
| 9 | AGENTS.md/CLAUDE.md/GEMINI.md absent | **NOW** | Create canonical AGENTS.md + short CLAUDE/GEMINI pointers (§Phase 5) |
| 10 | Mainnet vs testnet decision | OWNER | Recommendation recorded (Sepolia first) |
| 11 | ComplianceAttestation in SDK ABI surface | DONE (F1, 4.1) | Keep; note in docs |
| 12 | Frontend polish (hero done M4) | **NOW** | Full-route audit with running containers; fix dead ends, loading/empty/error states found |
| 13 | Deep cleanup (duplicates/dead code/deps) | **NOW** | Inventory-first register (§10); delete only proven waste with reference checks |
| 14 | Performance claims | **NOW** | Fresh measurements incl. frontend build size, image sizes; optimize only measured hotspots |
| 15 | README/agent docs truth | **NOW** | Rewrite setup sections to match standalone demo compose reality |
