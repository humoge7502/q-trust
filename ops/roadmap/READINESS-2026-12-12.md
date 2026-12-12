# Readiness verdict — 12 December 2026

Checked against `origin/main` (`83f27bd`), not the local master tree.
Re-run before quoting: the live site and the token state change.

## Hackathon (DeFy'27 Round 1, TRK-02) — READY TO SUBMIT, with two honest caveats

| Check | Result |
|---|---|
| Submission text (`hackathon/01-ROUND1-SUBMISSION.md`) | Complete, TRK-02 frozen, five answers paste-ready |
| Model numbers | One set only: clean F1 **0.9205** (repo-disjoint v4). 0.9395 = leaky v1, historical. The pre-reanalysis figure was not reproduced (correction note in `paper/REANALYSIS.md`); quoted nowhere as a result |
| Live routes claimed (/, /scanner, /v, /certify, /pricing, /research, /evidence, /compare) | **200, real content** (verified 12 Dec via external fetch) |
| /passport, /pqc-lab, /ledger | **404 on the deployed site**, present in `main`. The submission already says this. Redeploy before linking them |
| Clean-clone demo (`scripts/clean_clone_check.sh --ref main`, 64-bit Python) | **PASS** — NIST 61.5% (16/26), CNSA 0/60, 5/5 verify, tamper rejected, all four artifacts present |
| `npm audit --audit-level=high` (frontend) | **Passes** — 0 high, 0 critical, 3 moderate (was 1 critical + 16 high) |
| Deadline | 15 Dec 23:59 IST; submit by 14 Dec |

Human-only gates the code cannot close: Heap Heap Hurray subscription +
confirmation email, Adaption signup. Team registration reported complete.

## Startup — NOT ready, by definition not finishable by code today

0 customers, 0 paid pilots, 0 external engineer reviews, 0 grants submitted.
The operating artifacts exist (`90-DAY-PLAN.md`, `OFFER-VALIDITY-REPORT.md`,
`PROSPECTS.csv`, `dashboard.html`, `KPI-TRACKER.md`) but every outcome in
Phase 2–6 requires another human to say yes. No code written today changes
that, and claiming otherwise would be exactly the kind of unverified claim
this project exists to eliminate.

## Blocked on credentials (user-only actions)

1. **Vercel token.** `VERCEL_TOKEN` / `VERCEL_REFRESH_TOKEN` in GitHub
   secrets are dead (403 / invalid_grant). Create a new token at
   vercel.com/account/settings/tokens, then:
   `gh secret set VERCEL_TOKEN` — then dispatch **Vercel Promote** from
   `main` and run `node scripts/verify_live_routes.mjs https://q-trust-nu.vercel.app`.
   Until then /passport, /pqc-lab, /ledger stay 404 and must not be linked as live.
2. **Hugging Face token pasted in chat earlier.** Rotate it. It was exposed
   in plaintext; assume compromised. Only after rotation can the model card
   be reconciled if it still shows the pre-reanalysis figure (correction:
   that value is not a result — see `paper/REANALYSIS.md`).

## Engineering tracker — honest status

| # | Item | Status |
|---|---|---|
| 1 | Credential/deployment repair | **Blocked** — needs working Vercel token (user) |
| 2 | Route availability test | Script done; 8/11 live today, 3 pending redeploy |
| 3 | Clean-clone install | **Done — PASS on main today** |
| 4 | AI detector in product | **Not done** — CodeBERTa v4 runs only in the standalone HF Space browser demo (`deploy/hf-space`), not served behind a product route; needs a deployment project (torch in image), not a checkbox |
| 5 | Evidence verification E2E | Offline bundle verify works (demo tamper test); full deployed E2E unproven until redeploy |
| 6 | Dependency remediation | **Done for the high gate** — frontend 0 high/critical; 3 moderate remain (rainbowkit chain, needs a dependency choice, not `audit fix`) |
| 7 | Benchmark reconciliation | **Done in repo** — 0.9205 clean is the only quoted result; HF card pending token rotation |
| 8 | Validity-gated certification | Not re-verified this pass — do not claim done |
| 9 | Adaption integration | Human/account-gated (credits, signup) |
| 10 | Public verifier polish | `/v` live with example assets; ID-resolution polish incomplete |
| 11 | External security review | Human-gated, 0 done |

**Rule honoured throughout:** a feature is complete when it works in the
deployed product, has a reproducible test, and demonstrates without founder
intervention. By that rule: 3 done, 1 gate-passing, the rest honestly open.
