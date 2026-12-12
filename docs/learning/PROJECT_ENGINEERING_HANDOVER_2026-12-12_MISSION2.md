# Q-Trust — Project Engineering & Learning Handover (Mission 2, 2026-12-12)

Supersedes `PROJECT_ENGINEERING_HANDOVER.md` (Mission 1). Evidence package:
`reports/next_full_remediation/` (00–18 + `evidence/`).

## A. Executive Summary

PR #185 (`fix/audit-improvements-2026-12-12`) carried Mission-2 remediation to a fully
green CI (34 pass / 3 env-gated skipping / 0 fail). Verdict: **ACCEPTED WITH DOCUMENTED
LIMITATIONS**. Owner merge pending.

## B. Complete Project Understanding

Unchanged from Mission 1: PQC migration + attestation protocol (`discover → score → plan →
attest`) — Python inspector CLI/CBOM, Fastify backend, Next.js frontend behind a
default-deny same-origin proxy, 10 UUPS registries + governance + 7-day timelock on Base
Sepolia, planner (FastAPI + PyG GNN/RL) with embedded ONNX twin, serverless scanner/planner
twins with vendored inspector modules. Mission 2 hardened the surfaces around that core;
no architecture was replaced.

## C. Technology Stack — Complete Inventory (changes only; rest as Mission-1 §C)

| Technology | Version | Purpose | Where Used | Why Selected |
|---|---|---|---|---|
| Next.js | **16.5.1** (was 16.4.3) | Frontend framework | `frontend/` | 0 npm advisories; gate-cleared |
| React | 19.3.1 | UI runtime | frontend | unchanged; peer-satisfies Next 16.5 |
| NodeNext proxy CSP | `frontend/src/proxy.ts` | Nonce CSP tier | dynamic routes | TD-18 narrowed (§02) |
| Foundry/forge | local toolchain | Solidity tests | `contracts/` | 225/225 |
| OpenZeppelin | vendored v5.7.0 | UUPS/timelock/access | contracts | SHA-pinned submodules |

## D. Implementation Report (Mission-2 deltas)

| ID | What | Severity | Status |
|---|---|---|---|
| ABI | Regenerated bindings (CI gate was red) | CI-blocking | ✅ `7bef81d` |
| Next 16.5.1 | 7 Nov-2026 advisories resolved | Moderate ×7 | ✅ `fadada8` |
| Deps | cross-spawn critical eliminated | Critical | ✅ `d14664b` |
| TD-18 | Nonce CSP dynamic tier; proxy owns CSP | Hardening | ✅ `2752774` (static residual documented) |
| G-2 | scheduleUpgrade allowlist + UUPS probe | High (precondition: proposer) | ✅ `3ad0d79` |
| G-4 | RevocationAnchor one-shot registration | High (precondition: timelocked admin) | ✅ `3ad0d79` |
| G-3 | DEV_GRANTEE chainid guard in code | Medium | ✅ `3ad0d79` |
| G-5 | IPv6 canonical checks + port 443 pin, both twins | High (SSRF) | ✅ `3ad0d79` |
| G-6 | Passport key file 0600 | Medium | ✅ `29591ee` |
| G-7 | did:web percent-decode + traversal reject | Medium | ✅ `29591ee` |
| G-8 | Per-route limits on public-compute | Low-Med | ✅ `251c039` |
| G-9/G-10 | Honest 503 + frontend state for unconfigured registries | Medium (info leak + UX lie) | ✅ `5d183dd` |

## E. Development History

Mission-1 commits `4c420e8`/`6b78c04`, then PR #186 merge (owner), Mission-2 commits
`7bef81d…5d183dd`, interleaved owner docs commits (`a05f517`, `5e46f54`) integrated by
rebase. Full real history: `git log --oneline fix/audit-improvements-2026-12-12`.

## F. Issues, Bugs and Debugging Report

| Issue | Root Cause | Fix | Verification | Status |
|---|---|---|---|---|
| ABI drift red CI | bindings not regenerated after governance change | regen (idempotent) | CI gate green | FIXED |
| Next build gate 16.4.3 | 7 advisories ≤16.4.4 | 16.5.1 | bulk API 0; build rc=0 | FIXED |
| cross-spawn critical | eslint chain 7.1.0 | audit fix → 7.1.2 | audit 0 crit/high | FIXED |
| `unsafe-inline` everywhere | headers() CSP can't nonce | proxy two-tier nonce | headers + browser hydration | NARROWED (static residual) |
| scheduleUpgrade any-proxy/impl | no allowlist/probe | G-2 | forge +4 tests | FIXED |
| Revocation rollback | registerIssuer overwrite | G-4 | forge +2 tests | FIXED |
| IPv6 prefix evasion | string matching | expand+numeric (G-5) | +13 tests, edge battery | FIXED |
| Port-scan oracle | honored URL ports | pin 443 (G-5) | tests both twins | FIXED |
| Key file world-readable | default umask | os.open 0600 (G-6) | code + parse | FIXED |
| DID traversal | no decode/validate | G-7 | pytest +5 | FIXED |
| 500 + viem dump on /v | 0x0 sentinel unguarded | 503 (G-9) + UI state (G-10) | curl + browser + test | FIXED |
| Docker builds unverified | daemon down; no PR job | documented | static audit | BLOCKED (owner) |
| On-chain state unknown | no artifacts | documented | — | BLOCKED (owner manifest) |
| Deployer PROPOSER retention | ctor grant never renounced | prepared design | — | OWNER ACTION |

## G. Testing and Quality Assurance

Local (post-final-change): backend 423p/2s + tsc; frontend 339p + tsc/lint; forge 225/225;
sdk 102p/1s; inspector 327p/13s; prod build rc=0 ×3; browser runtime checks (CSP tiers,
anon-403, G-9/G-10). CI PR #185: 34 pass / 3 skipping (env-gated) / 0 fail. Docker: not run
(daemon down). On-chain: not queried (no RPC). Details: package §08.

## H. Tools and Engineering Knowledge

npm advisory bulk API (per-version gate semantics); Next 16 `proxy.ts` + nonce mechanics;
Foundry stack-limit workarounds (struct constructors, helper extraction); IPv6 canonical
expansion; Fastify encapsulated contexts (`register()` scoping); uv delta-locks; Playwright/
preview-pane production verification. See package §15 for the learning record.

## I. My Learning Progress

Per PLI rules, understanding is recorded **only** from demonstrated evidence. Mission 2 was
agent-executed (QUICK mode); no user exercises were demonstrated this mission, so no new
"demonstrated" entries are claimed. Suggested next exercises: package §15.

## J. Remaining Work — Complete Checklist

§17 of the evidence package is the authoritative list. Headlines: owner merge #185;
`VERCEL_TOKEN` creation; PROPOSER→multisig rotation; deployment manifest publication;
Dependabot majors triage (crypto majors need sign-off); PR #128 rebase; #170 debug;
Docker build path (local or PR job); `__gap` before next live upgrade; guardian-pause
decision; `QTRUST_ENFORCE_MODEL_MANIFEST=1` decision.

## K. Next Development Roadmap

1. Owner merges #185 → release hygiene (tag triggers Docker publish for backend/planner).
2. Add PR-time build-only Docker job incl. frontend; pin base-image digests.
3. Deployment manifest + multisig rotation (H-1) before any further governance ops.
4. `__gap` + guardian role in the next contract revision cycle.
5. Dependabot majors as coordinated streams (wagmi/RainbowKit; noble/scure with PQC tests).
6. Static-tier CSP revisit if/when static pages server-render user data.

## L. Engineering Decisions and Alternatives

- Next 16.5.1 over 16.4.5: latest stable, zero advisories, no React change (§02).
- Two-tier CSP over all-dynamic: dynamic-forcing costs static optimization for pages with
  no user-controlled server HTML (§02).
- Port pin 443 over port allowlist: metadata/webhook receivers are HTTPS-standard;
  allowlists invite oracle creep (§05).
- One-shot issuer registration over "reactivate" API: smallest change closing the rollback;
  reactivation can be a future timelocked feature if ever needed (§07).
- Registries struct constructor over 11 positional args: stack-depth + readability (§07).

## M. Final Architecture and Data Flow

Unchanged system architecture (Mission-1 §M). Mission-2 deltas to the request path:
browser → `proxy.ts` (nonce on dynamic tier) → page/proxy-route → backend (503-typed
config errors preserved end-to-end) → pinned-IP HTTPS fetches (443 only) → chain reads.

## N. Next-Agent Handover

1. **Identity**: humoge7502/q-trust @ `/Users/abhijeetmiskin/AppData/Q trust/q-trust`, origin github.com/humoge7502/q-trust.
2. **Branch/commit**: `fix/audit-improvements-2026-12-12`; verify with `git log --oneline -12` (HEAD at freeze ≈ `5d183dd` + package commits).
3. **State**: PR #185 OPEN, CI 34/0/3skip; owner merge pending (do NOT merge as agent).
4. **Key decisions**: proxy auth invariant (Mission 1) still governs; two-tier CSP; G-2 allowlist; normalized SSRF; G-9 503 shape.
5. **Completed milestones**: Mission 1 (F1–F7 etc.) + Mission 2 (ABI, Next, deps, CSP, G-2…G-10).
6. **Incomplete**: §J list above.
7. **Known issues/blockers**: Docker daemon down locally; `VERCEL_TOKEN` absent; no deployment manifest; H-1 proposer retention.
8. **Inspect first**: `reports/next_full_remediation/00-executive-summary.md`, `17-limitations.md`; `frontend/src/proxy.ts`; `contracts/src/QTrustGovernance.sol` scheduleUpgrade.
9. **Agent instructions**: user-global CLAUDE.md (PRIME DIRECTIVE) + PLI vault `~/.local/share/pli/projects/q-trust/`.
10. **Learning docs**: this file + package §15 + vault CONCEPTS/DECISIONS.
11. **Build/test**: backend `npm test`+`tsc`; frontend `npm test`, `npm run build` (needs `NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID=demo NEXT_PUBLIC_QTRUST_ALLOW_DEMO_WALLETCONNECT=1` locally); `forge test --root contracts`; `python3 scripts/generate_abis.py` (idempotent — commit any diff).
12. **Verification results**: package §08.
13. **Do not repeat**: don't trust subagent reports without reproduction; don't force-push (owner pushes land mid-flight — rebase); don't set CSP in both proxy and headers().
14. **Safety constraints**: never read/commit `.env`; never request secrets in chat; `QTRUST_DEV_GRANTEE` local-chains only (code-enforced); don't touch the dirty sibling worktree `q-trust-origin-main/`.
15. **Exact next steps**: (a) wait for owner merge of #185 or rebase on new owner commits; (b) if asked, do Docker PR-job or Vercel pinning work; (c) H-1 multisig design review.

## O. Final Verdict

**ACCEPTED WITH DOCUMENTED LIMITATIONS** — evidence: package §18 checklist; CI 34/0;
local suites green; blocked items (Docker, on-chain, Vercel) explicitly owner-gated with
prepared unblocking steps. Not a production-readiness claim.
