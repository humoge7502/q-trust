# DeFy'27 — Rubric Audit

The organisers publish exactly five criteria and no weightings:

> **Innovation and originality · Technical complexity · Feasibility · Real-world impact · Scalability and sustainability**

Everything below is scored against those five, using only things that exist and
can be checked. Where a criterion is weak, it says so — a self-assessment that
flatters itself is worth nothing, and this project's whole brand is that it
does not do that.

**Shortlisting rule:** 10 teams per track, 30 total. Round 1 is the written
submission only. So this document is about *surviving a written screen*, not
about winning a demo — the demo matters in January.

---

## Score summary

| Criterion | Score | Basis |
|---|---|---|
| Innovation and originality | **Strong** | Validity-gated attestation has no commercial equivalent; the refusal-to-sign is the novel mechanic |
| Technical complexity | **Very strong** | 227 inspector tests + 243 contract test functions, dual-implementation verifier, GNN planner, 13 compliance frameworks |
| Feasibility | **Strong** | Live on Vercel, 8 registries with real state on Base Sepolia, one-command offline demo |
| Real-world impact | **Strong** | Fixed regulatory deadlines (NIST IR 8547, CNSA 2.0, OMB M-26-15) create compulsory demand |
| Scalability and sustainability | **Adequate → Strong** | Unit economics now modelled; the weakness is zero revenue, not margin |

**The one that decides the round:** a judge will notice the depth and ask
*"you didn't build this in 24 hours."* That is true, it is allowed (the rules
only require you to build the submitted idea at the event), and it must be
answered in one sentence with a specific delta. See `03-JUDGE-QA.md` §1.

---

## 1. Innovation and originality — Strong

**What is genuinely new.** Not "post-quantum" and not "on-chain attestation" —
both are common. The novel mechanic is that **issuance refuses to sign when
the evidence does not support the claim**: the API returns `409` with
per-reason failures rather than a certificate. Every competitor in this space
sells a report that always renders. A system that can decline to certify its
own customer is structurally different, and it is what makes the on-chain
record worth anything — an attestation that is always granted carries no
information.

Second novel element: **migration priority as a separate quantity from quantum
exposure.** Shor's algorithm breaks RSA-2048 and RSA-4096 identically, so
exposure saturates at 100 across an entire estate and cannot rank anything.
The project computes priority separately (exposure 35% / classical weakness
25% / blast radius 20% / data exposure 20%), which is why the demo surfaces the
RSA-1024 key as the fire and the RSA-4096 cert as a later chore. This is a real
insight, not a feature.

**Where it is weak.** "We anchor a Merkle root on Base" is the single most
common sentence in a Web3 hackathon. If the pitch leads with that, it reads as
familiar. The lead must be the *refusal* and the *ranking*, with the chain as
the thing that makes the refusal verifiable by a third party.

**Action:** lead the 90-second pitch with "this system refuses to certify its
own customer", then show the `409`. Do not open with the chain. When the chain
does come up (slide 6), answer "why a blockchain" with a live read:
`verifyAsset(assetId)` on the deployed `AssetRegistry` returns `exists=true,
active=true` for all four anchored assets — the exact gate condition a
consumer contract enforces (`hackathon/demo/prove_composability.py`, verified
2026-12-14).

---

## 2. Technical complexity — Very strong

**Verifiable depth** (all counts from the repo, reproducible):

| Surface | Evidence |
|---|---|
| Scanner | 15 languages, 10 modules, CycloneDX 1.7 + SARIF 2.1 |
| Compliance | 13 frameworks, 59 rules — all 13 evaluate and differentiate |
| Contracts | 10 UUPS registries + governance, 243 test functions, 7-day timelock, EIP-712 gasless |
| Crypto | Ed25519 signing, sorted-pair Merkle root, fail-closed verification |
| Dual implementation | The same bundle verifies byte-for-byte in Python and TypeScript; CI diffs the fixture so they cannot drift |
| Planner | PyTorch Geometric GNN + RL sequencing, honest LOO τ-b 0.7263 |
| Model | CodeBERTa v4, clean F1 0.9205 at 0% train/eval overlap, quantised ONNX |
| Tests | 227 inspector tests passing, 7 skipped |

**The strongest single artefact** is the dual-implementation verifier: the
bundle verifies identically in Python and TypeScript, with a CI check that the
two cannot diverge. That is the kind of thing that is hard to fake and easy to
demonstrate.

**Where it is weak.** Complexity can read as *unfocused* — six subsystems looks
like six projects unless the pitch shows one product. The four-stage spine
(discover → score → plan → attest) is the answer, and every slide must sit on
it.

**Action:** never list subsystems without the spine. "Six subsystems, one
pipeline" is the frame.

---

## 3. Feasibility — Strong

Feasibility for a 24-hour event means "does it run", and this runs:

- `q-trust-nu.vercel.app` returns 200; 18 routes prerendered.
- **8 registries hold bytecode** on Base Sepolia (verified via `eth_getCode`).
- **4 assets are anchored** on chain — `assetCount()` returns 4, read by any
  third party with no permission (`demo/prove_composability.py`).
- The demo runs **offline** in ~4 seconds: scan → score → comply → plan →
  attest → verify → tamper test. No network, no key, no account. It cannot
  fail because a conference wifi fails.
- `python -m qtrust.bundle out/bundle.json` verifies offline, exit 0.

**Where it is weak.** Two honest ones:

1. **No paying customer.** A published price is a hypothesis until someone pays
   it. Say this before a judge finds it.
2. **Scope vs. 24 hours.** The repo predates the event. The rules permit this
   (Round 2 must *build the submitted idea*, not start from zero), but the
   delta must be named, not dodged.

**Action:** the demo is the feasibility proof. Lead with the tamper test —
falsifiable in ten seconds.

---

## 4. Real-world impact — Strong

**The demand is legislated, not hoped for:**

- **NIST IR 8547** — quantum-vulnerable crypto deprecated by 2030, disallowed
  by 2035.
- **CNSA 2.0** — binds national-security acquisitions from 2027-01-01.
- **OMB M-26-15** (June 2026) — federal agencies must hold cryptographic
  inventories and submit migration plans **with evidence**.

That last one is the wedge: the requirement is not "be quantum-ready", it is
"produce evidence". A PDF is not evidence a counterparty can check.

**Who is actually helped.** The public-good layer means a district hospital, a
municipal utility or a university gets the same inventory capability as a bank,
free, MIT-licensed, with no account. The migration is mandatory and the only
organisations able to execute it today are those who can afford Big Four
consulting.

**Where it is weak.** Impact is one step removed — you help an engineer who
helps an institution. A concrete named beneficiary is stronger than a market
size. If a design partner exists by January, name them.

---

## 5. Scalability and sustainability — Adequate → Strong

This was the weakest criterion and is now modelled. Full model and output in
`06-UNIT-ECONOMICS.md`; `model_economics.py` reproduces every number.

**Headline economics** (certification, mid-band ACV $155k):

| Metric | Value |
|---|---|
| Gross margin | 85% (COGS = 12% expert labelling + 3% infra) |
| CAC | ~$20.5k at 1 deal per solutions-engineer month |
| LTV / CAC | 19.3x · payback 1.9 months |
| At 4× worse sales productivity | 6.8x · payback 5.3 months — still healthy |
| $1M ARR | **6 logos** |
| $5M ARR | 30 logos |

**Why it scales rather than degrades:** the scanner, planner, CBOM export and
verification are already written and MIT-licensed, so marginal software cost
per additional estate is ~zero. The only real variable cost is expert
labelling, and the tie-aware scheduler is *measured* to cut it 24–42%. Margin
improves with scale.

**Why it is sustainable:** annual renewal is the model, and the on-chain
verified history is not portable — switching means abandoning it.

**Where it is weak, stated plainly.** Unit economics are not the binding
constraint; **demand is**. There are zero paying customers. The model shows
that if anyone buys at the published price, the business works — it does not
show that anyone will. The first design partner is the experiment that
resolves it, and a judge should hold you to that sentence.

---

## Required gates — these void the entry, not just lose points

Not scored, but fatal if missed:

- [ ] **Team of 4–6**, every member registered on Unstop and joined.
- [ ] **Every member checks in** at https://checkin.daocommunity.in/ with the Unstop email — three sponsor sign-ups (BharatLiquid, Heap Heap Hurray, Adaption) are verified before the spot is confirmed.
- [ ] **BharatLiquid** signup through the DeFy'27 link (required for every member).
- [ ] **Heap Heap Hurray** subscription **confirmed via the inbox link**.
- [ ] **Adaption** signup through the DeFy referral link.
- [ ] One track, declared, and the same track in Round 2.
- [ ] Submitted by **24 Dec 2026, 23:59 IST** (extended; re-verified 2026-12-14) — target 22 Dec, margin is free.

---

## Two prizes currently unclaimed

Both are additive — they sit **on top of** the track prizes and are open to
every track. Neither is mentioned anywhere in the current submission.

### Adaption track — $1,000 credits + 3 months Builder **per member**

> "Train your own AI model on Adaption and build it into your project."

This is an unusually good fit: the project already ships a trained
crypto-detection model with a public corpus. Fine-tuning it on Adaption is a
real task, not a bolt-on, and the 1,250 free credits are the required signup
anyway. With 4–6 members the Builder access alone is worth having.

**To claim it:** fine-tune the crypto detector on Adaption, and add one line to
answer 2 naming it as the training platform. See `07-SPONSOR-PLAYS.md`.

### ElevenLabs — 3 months Scale **per member ($897 each)**

> "Best project built with ElevenLabs."

Genuine integration exists: **voice narration of an attestation** for
accessibility — a blind auditor can hear the verdict, the asset count and the
revocation status without reading a dashboard. That is a real accessibility
feature for a verification product, not a gimmick.

**To claim it:** add narration to the certificate page with a Web Speech
fallback so the demo works without a key. See `07-SPONSOR-PLAYS.md`.

---

## What to do, in order

1. **Claim the gates** (team, newsletter, Adaption). Non-negotiable, and the
   newsletter confirmation is the one people forget.
2. **Submit in TRK-02** with the answers as written.
3. **Decide the Adaption play** — it is the highest-value optional item on the
   board and it is genuinely aligned.
4. **Name the 24-hour delta** before Round 2, in writing.
5. **Rehearse the tamper test** until it is boring.
