# Gap verification — what is actually left

An external assessment listed five technical gaps and a Round 1 checklist.
I checked every claim against the running code, the upstream GitHub API and
Base Sepolia rather than trusting either document. Result: **some are true,
some are outdated, and two are simply wrong.** This file is the evidence.

Date of verification: 2026-12-10.

---

## Claim-by-claim

| # | Claim | Verdict | Evidence |
|---|---|---|---|
| 1 | "Base Sepolia deployment + public verification page is pending a funded key" | **Wrong — outdated** | 8 registries have live code on Base Sepolia (84532); each `eth_getCode` returns 163 bytes (uniform UUPS proxies). `AssetRegistry.assetCount()` called via `eth_call` returns **4**. Public verification routes exist at `frontend/src/app/v/page.tsx` and `frontend/src/app/v/[id]/page.tsx`. Reproduce: `python demo/prove_composability.py`. |
| 2 | "Failing CI & bugs: issue #154, Docker and PyPI badges failing" | **True — current** | `ci.yml` run `48424305189` (2026-12-09) is red: **Frontend Build** fails at `npm audit --omit=dev --audit-level=high`, **Backend Build & Test** fails at `npm audit --audit-level=high`. `publish-docker.yml` and `publish-pypi.yml` last failed 2026-09-20. Issue #154 is open, but the most recent `invariant-fuzz.yml` run (2026-12-09) **succeeded** — the fuzz failure is intermittent, not a permanent break. |
| 3 | "Auth & relayer: `feat/operator-session-auth` not merged; backend-held relayer key" | **Half outdated, half real** | `backend/src/services/operator-sessions.ts` **is on main** and wired into `backend/src/routes/auth.ts` (`POST /v1/auth/session`, hash-only storage, sliding TTL, per-key revocation). The assessment is out of date. PR #128 is a *different* change — EIP-712 vendor attestation relay without an operator key — and is still open. A backend relayer key does exist to pay gas, but `relay.ts` requires the caller's own EIP-712 signature, checks the on-chain nonce and the caller's on-chain role, so the key **cannot mint arbitrary attestations**. `relayer-guard.ts` adds a balance circuit breaker, daily gas cap and EIP-1559 fee ceiling. Real residual: EIP-712 paths depend on the relay being available. |
| 4 | CSP uses `'unsafe-inline'`; 81 MB of video in `public/media/` | **True** | `frontend/next.config.mjs` keeps `'unsafe-inline'` in production `script-src` (a documented Next bootstrap limitation, F-09/TD-18). Media is **84.8 MB across 16 files** via the GitHub contents API — worse than stated. Largest: `qtrust-explainer.mp4` 28.8 MB, `joined.mp4` 21.6 MB, `qtrust-demo.mp4` 5.9 MB. |
| 5 | "34 open Dependabot PRs; storage-layout baseline not seeded; no mutation testing" | **Two true, one wrong** | 34 Dependabot PRs out of 35 open PRs — **true**. `contracts/scripts/check-storage-layout.sh` exists but needs a Foundry host to seed the baseline — **true**. "No mutation testing" is **wrong**: `mutation.yml` exists and backend has `@stryker-mutator/core` + `@stryker-mutator/vitest-runner` in devDependencies. |

## Deadline correction — the one that matters today

The assessment flags a discrepancy between platforms:

- **Unstop:** 24 Dec 2026, 23:59 IST — re-fetched 2026-12-14: "Deadline extended: registrations and Round 1 submissions are now open until 24 December 2026, 11:59 PM IST."
- **DeFy'27 site:** 24 Dec 2026, 11:59 PM IST — the same extension notice.

Both platforms agree on the extended date (verified 2026-12-14). The safe choice is still to **submit by 22 Dec
23:59 IST** — two days of margin costs nothing; being a day late voids
the entry.

---

## Why CI is red, and why I did not "fix" it

`npm audit fix --package-lock-only --omit=dev --dry-run` leaves all 24
vulnerabilities (19 high) in place. Every high advisory traces to one chain:

```
wagmi 2.19.5 → WalletConnect / Reown AppKit / MetaMask SDK → engine.io-client
```

npm's only offered fix is **wagmi 3.7.12, a semver-major upgrade**, which also
means a RainbowKit major upgrade. Four days before a written Round 1 screen,
that is a high-risk change to the wallet layer with no benefit to any of the
five judging criteria. Doing it in the 24-hour Round 2 window, where it can be
tested against a live demo, is the right time.

I deliberately did **not** lower the audit threshold to `--audit-level=critical`
to make the badge green. That would hide 19 high advisories to win a badge —
the exact behaviour this project exists to argue against.

The Docker and PyPI badge failures are different: those packages are genuinely
not published (README already says so and links source installation), so the
workflow badges are accurately red. They should be labelled *"publication
pending"*, not presented as a broken build.

---

## Verified inventory — what is already true in a pitch

Say these only with the evidence attached:

- **8 registries live** on Base Sepolia, 10 registries + a governance contract in code (not "11 deployed").
- **4 real assets** anchored on-chain, readable by any contract via `eth_call`.
- **13 compliance frameworks / 59 rules**, all evaluating (not 7).
- **15 source languages** (not 12+).
- **The planner ties the hand-written heuristic** on real estates — a negative result the project publishes itself. Say it before a judge finds it.
- **227 inspector tests pass**, 7 skip, 0 fail.
- Live demo: `https://q-trust-nu.vercel.app` and the HF Space both return 200.

## What is genuinely still open

1. **CI green** — the audit gates that were red (ws via viem 2.57, frontend `ws` override below 8.23.1) are fixed without the wagmi 3 migration; the wagmi 3 / RainbowKit 4 upgrade is still Round 2 work, not a blocker.
2. **CSP `'unsafe-inline'`** — requires a Next upgrade with nonce/`strict-dynamic`; documented as TD-18, 2 days of work.
3. **84.8 MB of demo video served from the app** — move to a CDN or convert to posters; 2–4 h plus a hosting decision.
4. **PR #128** — gasless vendor attestation relay; review and merge, then re-run contract tests.
5. **Issue #154** — nightly invariant fuzz is intermittent; needs a deterministic reproducer before it can be closed.
6. **Storage-layout baseline** — one Foundry host, one command.
7. **Pushed and merged** — `hackathon/` and the feature work (ledger, passport, PQC lab, OSCAL, Pareto planner, advisor) are on GitHub `main` as merge commit `74a4459` (PR #175), and `hackathon/01-ROUND1-SUBMISSION.md` returns 200 on raw.githubusercontent.com for `main`. The deployed Vercel site has not been rebuilt since, so `/passport`, `/pqc-lab` and `/ledger` are still 404 live; that is a redeploy, not a code gap.
8. **Track decision** — TRK-02 Public Goods, frozen. Round 2 must build what Round 1 proposes, so the Open Innovation and DeFi sections in `01-ROUND1-SUBMISSION.md` are archive only.

---

## Changed after this audit (2026-12-12)

- **Track frozen to TRK-02** in `01-ROUND1-SUBMISSION.md` and `hackathon/README.md`; the
two alternative framings are labelled archive and must not be pasted into Unstop.
- **Root `DEFY27_SUBMISSION.md` retired** to a stub that points at the canonical pack
and lists its stale claims (CycloneDX 1.6, unrebuilt routes, open track). It is no
longer a second, contradicting submission.
- **Showcase roadmap corrected** — `showcase/index.html` listed the Base Sepolia
deployment as in flight while the README and the chain said it was live. It now
reads 8 of 11 registries live, 4 assets anchored, matching the verified state.
- **Revocation wording added** to the demo runbook, separating what verifies
offline (signed revocation status, fails closed) from what needs an on-chain
transaction (`RevocationAnchor` Merkle root), so the demo cannot overclaim.
- **Model claims reconciled** — `01-ROUND1-SUBMISSION.md` gains a
"Model of record" table naming the checkpoint the public demo actually loads
(`KRISHNAPURI/q-trust-crypto-detector`, gate 0.50, 256 tokens), the split, the
artifacts, and the two values that are not reproduced — 0.9525 and the
87.6 %-leaked v1 0.9395 — which must not be quoted. `docs-v2/index.md` also claimed "7 frameworks
scored out of the box"; it now says 13 / 59 rules, matching what the evaluators
count.

- **The demo now reproduces from a clean checkout** (PR #181). `run_pqc.py`
imported `qtrust_inspector.passport` and `qtrust_inspector.pqc`, and
`run_demo.py` needed `calculate_migration_priority()`, none of which had ever
been committed — they existed only in one uncommitted work tree, so the command
the README gives a judge failed at import everywhere else. The modules, their
tests and the documented `inspector[pqc]` extra are now on `main`, and a static
test fails the build if a demo script references a name the package lacks.
Verified by exporting `main` to an empty directory and running
`build_estate.py && run_demo.py && run_pqc.py` there: all three exit 0 with the
same numbers this file quotes (NIST 61.5 %, CNSA 0/60, 5/5 checks, tamper
rejected).

Still user-only, still blocking a live submission:

- **Vercel redeploy from `main`** by the owning team account — until then
`/passport`, `/pqc-lab` and `/ledger` are 404 and must be described as
"in the repository".
- **Unstop gates** — a team of 4–6 joined, **every member checked in at
  checkin.daocommunity.in** with the Unstop email (three sponsor sign-ups:
  BharatLiquid, Heap Heap Hurray with the confirmation link clicked, Adaption).
- **Rotate the Hugging Face token** pasted into chat. It was never written to a
file or a command, but a token in a transcript is a leaked token.
