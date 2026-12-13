# DeFy'27 Audit — 10 UI/UX & Demo Review

Source: Agent 6 screen-by-screen review + lead verification
(routes listed, DAO grep-zero, `deploy/STATUS.md:12-14` tunnels).

## Judge's first 60 seconds

Landing passes the 10-second test ("Make trust verifiable… evidence,
not promises", page.tsx:70-80) and copy discipline is exceptional
(no SAFE/100%/AI-powered marketing hits). Weakness: the *blockchain
necessity* answer sits one scroll too deep (anchor rationale at
:273-290). Fix by copy order, not redesign (R-7): state the
verification-without-trust claim in the hero sub-line.

## Screen verdicts (required set)

| Screen | Verdict |
|---|---|
| Landing | EXISTS+WORKS (heavy: 11 sections; trim path exists) |
| Repo onboarding | EXISTS (scan-repo action; org/vendor wizards separate) |
| Scan dashboard | EXISTS+WORKS (spinner-progress; per-phase status = improvement) |
| Findings + evidence | EXISTS+WORKS |
| Security Passport | EXISTS+WORKS (static-ish; freshness loop missing) |
| Attestation creation | EXISTS+WORKS (gasless EIP-712 form) |
| Public verification explorer | EXISTS+WORKS — strongest screen; honest 3-state failures |
| Revocation/dispute history | **DISPLAY-ONLY** (badge; no initiate/history UI) → R-5 |
| Remediation workflow | READ-ONLY plan (no complete→re-attest loop) → R-5 |
| DAO grant verification | **MISSING** → build minimal view or remove claim (R-5) |

States/a11y/mobile: strong (skeletons, empty/error primitives,
skip-link, aria-live, documented responsive fixes). Two competing
product identities (HF Space "private in-browser" vs main site
"upload to your scanner") must be narratively separated in the demo
— judges *will* conflate them.

## Live-demo failure modes (ranked)

1. **Laptop + quick tunnels die** (STATUS.md:12-14) → scans/evidence/
   GPU/plans fail publicly. Mitigation: hosted scanner-service (R-8)
   or an honest pre-recorded fallback *labeled* as such.
2. Operator-key gating dead-ends the first CTA on fresh deploys.
3. Wallet-gated dashboard (no WC project ID in prod) → judge sees
   gates. Demo path must be wallet-free until the verify step.
4. Base Sepolia testnet noticed → pre-empt in script ("testnet by
   design; mainnet = config change", true per predeploy parity).

## The 4–6 minute demo (designed; build requirements in `14_`)

1. **Problem (30s):** Scorecard-style trust can't be checked — show
   its own FP/FN disclaimer. 2. **Submit real repo** (well-known OSS,
   pinned commit visible). 3. **Run scan live** — per-phase progress,
   engine identity chip per finding origin. 4. **Open findings +
   evidence drawer** (file:line + hash). 5. **Create attestation**
   (gasless) → anchor. 6. **Open easscan attestation** (third-party
   surface — the credibility beat). 7. **Verify on /v** — badge
   states incl. freshness. 8. **Fix commit → rescan → supersede** —
   history shows both assessments, old marked superseded. 9. Close:
   "Verify it yourself — here's the schema" + QR/URL. Backup:
   pre-recorded run, introduced *as* a recording, with steps 6–7
   still executed live (read-only verification survives most outages).
