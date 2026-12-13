# Q-Trust — Judge UX & 6-Minute Demo (Mission 4, Phase 9/13)

## Wallet-free principle (enforced, not aspirational)

Public verification requires **no wallet and no account**:

- Snippet scanner, repo scanner, bundle verifier, passport lookup, and the
  standalone CLI all work anonymously. Wallets are offered only where a
  write genuinely needs a signer (attest/migrate flows), and those actions
  explain themselves when no key is present.
- The hero trust row now states it plainly: "Open verification — no wallet
  needed to verify" (`frontend/src/app/page.tsx`). The VerifyBox sits above
  the fold with chain context.
- The proxy invariant (Missions 1–3) is what makes this safe: public-*
  routes are exactly the routes the backend leaves open; the server admin
  key is never lent anonymously beyond the audited public-compute set.

## What a judge sees, screen by screen

| Screen | Shows | Wallet? |
| --- | --- | --- |
| Home hero | VerifyBox (live lookup), "no wallet needed to verify", demo records labeled as seeded | No |
| `/scanner` | Snippet scan with honest engine label ("Pattern engine · no ML model loaded"); repo scan results now include `commitSha` + bound manifest | No |
| `/certify` | Bundle verifier: 5 checks + chain anchor + **lifecycle state in words** (Phase 6) | No |
| `/passport` | Org passport; assets show status meta | No (address entry) |
| `/v/[id]` | Public record view | No |
| `/dashboard`, write flows | Attest/migrate actions | Yes — only here, explained |

## The 6-minute demo script

1. **(0:00) The problem in one sentence.** "Crypto agility claims are
   promises. Q-Trust makes them verifiable." Hero VerifyBox: look up a
   record live.
2. **(1:00) Scan.** `/scanner` → paste `hashlib.md5(...)`. Result names the
   pattern engine truthfully — no fake ML. Then scan a repo ref: the
   response shows the resolved commit SHA and the bound manifest
   (commit-pinned evidence a judge can re-derive).
3. **(2:30) Certify + verify offline.** `/certify` → verify the sample
   bundle: digest ✓, Merkle ✓, signature ✓, validity ✓, lifecycle state
   ACTIVE. Point at the unpinned-issuer warning: "the signature proves
   key possession; pin the DID to prove identity."
4. **(3:30) Break it.** Edit one byte → digest fails. Verify an expired
   bundle → EXPIRED stated in words. Show REVOKED_UNCHECKED semantics:
   "missing revocation proof is a refusal now, not a caveat."
5. **(4:30) No backend trust.** Standalone verifier CLI on the manifest
   fixtures: torn manifest → INCOMPLETE (exit 2); missing chain → 
   UNVERIFIABLE (exit 3). "Infrastructure failure is never a pass."
6. **(5:30) Close.** Multi-engine evidence (semgrep findings with engine
   identity, trivy honestly unavailable on this network — the label says
   single-engine), then the roadmap: live EAS anchoring + contract upgrade
   are one owner key away (§18).

## Demo data honesty

Seeded demo records (`seed-demo-records.mjs`) are labeled demo/seeded in
the UI and in `docs/DEMO_RUNBOOK.md`; they exist so screens are populated
without a wallet. They are never presented as live chain state, and the
runbook's failure table tells a judge exactly what each unavailable
dependency looks like (503s and explicit errors, never fabricated scores).

## Verification performed this session

- Frontend suite 339/339 (includes certification-verifier + passport
  component tests); production build PASS with documented demo opt-in.
- New lifecycle copy covered by the existing verifier component tests
  (7/7 in `certification-verifier.test.tsx`).
- Not captured: fresh browser screenshots. The preview server path
  (localhost dev) was available in earlier missions; this session relied
  on component tests + prod build. Screenshots remain a nice-to-have for
  the evidence folder — flagged in §16 rather than claimed.
