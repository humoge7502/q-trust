# 16 — Continuation (Anti-Stop) Audit (§21)

Rule: never stop after a list; every item gets fixed, tested, or explicitly dispositioned
as an owner action / documented limitation with evidence. Audit of this mission's own queue:

| Item | Disposition |
|---|---|
| ABI-bindings CI failure | FIXED `7bef81d`, gate green at capture |
| Next.js advisories | FIXED `fadada8` (16.5.1, 0 advisories) |
| cross-spawn critical | FIXED `d14664b` (audit fix) |
| CSP `unsafe-inline` (TD-18) | NARROWED `2752774` — nonce on dynamic tier; static residual documented with exact reason (§02) |
| scheduleUpgrade any-proxy | FIXED `3ad0d79` (G-2) |
| Revocation re-register rollback | FIXED `3ad0d79` (G-4) |
| DEV_GRANTEE chainid | FIXED `3ad0d79` (G-3) |
| IPv6 SSRF spellings + port oracle | FIXED `3ad0d79` (G-5, both twins) |
| Passport key perms | FIXED `29591ee` (G-6) |
| did:web decoding/traversal | FIXED `29591ee` (G-7) |
| Public-compute rate limits | FIXED `251c039` (G-8) |
| Unconfigured-registry 500 leak | FIXED `5d183dd` (G-9/G-10) |
| GPU hook encapsulation question | RESOLVED — encapsulated via `register()` (§04) |
| Webhooks-subscribers proxy parity | DOCUMENTED as-is (safe-direction; no caller) (§04) |
| 400-before-401 ordering | DOCUMENTED (low risk; framework behavior) (§04) |
| Docker builds | BLOCKED — daemon down; CI gap + recommendation (§09) |
| Vercel deploy | BLOCKED — owner `VERCEL_TOKEN` (prepared §10) |
| On-chain state verification | BLOCKED — no artifacts/RPC; no claim made (§07) |
| Deployer PROPOSER rotation (H-1) | OWNER ACTION prepared (§07, §17) |
| __gap reserves (M-1) | OWNER/DEPLOY-TIME (pre-upgrade) (§17) |
| Emergency-pause guardian (M-4) | PRODUCT DECISION (§17) |
| Dependabot majors/crypto | OWNER TRIAGE list (§03) |
| PR #128 rebase, #170 debug | OWNER (§10) |
| Red-team findings | §12 (verdicts + first-hand re-verification) |

No item was silently dropped. Anything not FIXED above appears verbatim in §17.
