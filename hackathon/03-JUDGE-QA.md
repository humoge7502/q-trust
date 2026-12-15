# Judge Q&A — the questions that decide the round

Hackathon judging is not a demo. It is a cross-examination with a scorecard.
This document is the hostile version: the questions a good judge asks to find
out whether you built something real or narrated something impressive.

**Rules of engagement**

1. **Never bluff a number.** One invented metric loses more credibility than ten
   honest weaknesses. If you don't know, say "we haven't measured that."
2. **Answer in one sentence, then stop.** Judges interrupt. Let them.
3. **Concede fast, then redirect.** "Yes — and that's exactly why we…" beats
   defending an indefensible claim.
4. **Volunteer the weakness before they find it.** The repo already publishes
   its own ties and gaps. Use that; it reads as confidence, not confession.

---

## 🔴 The question that will be asked, and must be answered perfectly

### "This is 1,600 files and 200 tests. You did not write this in 24 hours."

**Do not dodge this.** Every judge who has seen a hackathon has seen a team
present a mature repo as a weekend build, and it is the fastest way to lose the
room. The rules do not require a from-scratch build — they require you to build
*the project you proposed, in the same track*. Prior work is normal and allowed.

**Say this:**

> "Correct — Q-Trust has been in development since late 2025. Ten UUPS registries
> and a governance contract, 243 contract test functions, real datasets, a paper.
> What we built in these 24 hours is the trustless verifier (in the browser and
> the live verifyAsset gate read), the green dependency audit, and the Adaption
> remediation classifier. The pre-existing depth is why the 24-hour work could be
> the interesting part instead of scaffolding."

**Before the event, write down the delta and rehearse it.** It must be specific,
true, and ideally demoable. If the delta is thin, make the delta bigger during
the hack — that is what the 24 hours are for.

---

## 🟠 The architecture attacks

### "Isn't this just a CBOM scanner? CBOMkit is free and IBM ships one."

> "A CBOM is the input, not the product. CBOMkit gives you an inventory file.
> We give you a signed attestation a third party can verify without trusting us,
> plus a migration ranking that separates an RSA-1024 key from an RSA-4096 one.
> Inventory is commoditising — we say so on our own pricing page. The assurance
> layer is the product."

### "Why does this need a blockchain? You're anchoring a hash."

> "Three properties, and none of them survive on a database. One: the trust root
> is neutral — the vendor, the auditor and the customer all distrust each other,
> so a database owned by any of them is exactly what the other two reject. Two:
> revocation is non-retractable — a Merkle root makes quietly un-revoking a
> compromised certificate impossible. Three, and this is the one that matters
> commercially: a smart contract can *read* the attestation and gate on it. A
> lending market can require a valid PQC attestation before extending credit.
> A Postgres row cannot do that."

If pressed on cost: *"Writes are EIP-712 gasless through a relayer, so an
enterprise never holds a wallet or pays gas. Anchoring is one transaction per
attestation, not per asset — 21 evidence leaves, one root."*

### "Why Base and not Ethereum mainnet?"

> "Cost and finality for an evidence log that is written maybe monthly per
> customer. Base gives cheap writes and Ethereum-grade settlement. The registries
> are UUPS-upgradeable behind a seven-day timelock, so the chain choice is
> revisitable — multi-chain anchoring is on the roadmap, not a rewrite."

### "Your contracts aren't audited. Why should anyone trust them?"

> "They shouldn't, yet — and we say that in the README under 'Reality Check.'
> There are 243 test functions including an adversarial suite and invariant fuzzing, a
> Halmos symbolic execution gate in CI, and a storage-layout guard. But test
> coverage is not an audit. Treating it as one is how people lose money."

---

## 🟠 The ML attacks

### "Does your GNN actually beat the heuristic?"

> "On real out-of-sample estates, no — it ties. τ-b 0.7168 for the model versus
> 0.7210 for the hand-written doctrine, across 42 host-disjoint real CBOMs.
> We publish the tie in the README and wrote an essay about why we published it.
> The model's value is that it is learned, retrainable and feature-attributable,
> not that it wins. The defensible edge is the certification fabric."

**This answer is stronger than a fake win.** A judge who catches you claiming
superiority you don't have will discount everything else. A judge who sees you
publish your own negative result will believe your positive ones.

### "So why is the ML there at all?"

> "Because ranking migration order is a real problem with a real cost — the
> doctrine heuristic encodes human judgement that doesn't transfer across
> estates. We trained it, measured it honestly, and found it reproduces the
> doctrine rather than beating it. That's a valid engineering result: a learned
> model that matches expert judgement can be retrained when the doctrine
> changes; a hard-coded formula cannot."

---

## 🟠 The repo-quality attacks

### "Your CI badge is red. Why?"

Answer it before they scroll: "Because `npm audit --audit-level=high` found 19
high advisories in the WalletConnect chain behind wagmi 2. The fix is a wagmi 3
and RainbowKit major migration, which is one of the three things we are doing
in the 24-hour round. I did not lower the audit threshold to make the badge
green — that would hide the advisories, which is the opposite of this
project's whole argument." That answer is stronger than a green badge.

### "An external review says you still need on-chain deployment."

"That review is out of date. Eight registries have live bytecode on Base
Sepolia and four real assets are anchored there. You can call `assetCount()`
on `0x9872…32BC` right now with any public RPC and get 4 — the exact calldata
a Solidity contract would emit. Eleven contracts exist in code; eight are
deployed, and we say eight."

---

## 🟠 The business attacks

### "Who actually pays for this?"

> "Today, nobody — and our pricing page says so in those words. The buyer we're
> targeting is a security lead whose board or regulator demands a defensible
> number, in an organisation where a failed audit costs more than the
> certificate. The honest answer is that this is a validated hypothesis, not a
> validated business."

### "IBM and SandboxAQ will crush you."

> "They're consulting-locked and none of them publishes pricing at any tier.
> They sell to the Fortune 500 with a sales team. We're not trying to win that
> deal — we're trying to be the free inventory layer everyone starts with, and
> the certification layer a mid-market organisation can actually buy. Different
> motion, and the open-source wedge is one they structurally can't copy without
> cannibalising six-figure contracts."

### "A district hospital is never going to run a Python CLI."

> "Correct, and that's why the CLI is not the product — it's the distribution.
> The product is the certification an auditor accepts. But the CLI matters
> because it's how a hospital's MSP, or a student, or a regional CERT gets the
> inventory for free. The public-good layer is the top of the funnel, not the
> bottom of the market."

---

## 🟠 The security attacks

### "You scan source code and private keys. How do you not become the breach?"

> "Three things. Keys are never echoed — hardcoded secrets are redacted before
> they enter a report, because reports get attached to tickets and SARIF
> uploads. The evidence model is hash-only: the chain stores a Merkle root, not
> your findings. And the backend is fail-closed — it refuses to boot without a
> relayer key, an explicit CORS allowlist and configured scan roots, so a
> misconfigured deploy fails loudly instead of exposing an open scanner."

### "What stops me from scanning and lying about the results?"

> "Nothing — and that's by design. We attest what we measured, not what you
> claim. The bundle carries the evidence records, so a verifier recomputes every
> digest. If you tamper with one field, verification fails closed — you saw that
> in the demo. What we cannot do is prove the scan itself was honest; that
> requires an accredited auditor, which is why issuer accreditation is its own
> registry."

### "What if quantum computers arrive in 2040, not 2030?"

> "Then the migration still happens, because the deadline is a standard, not a
> prediction. NIST IR 8547 disallows RSA signatures in 2030–2035 regardless of
> hardware. And harvest-now-decrypt-later means the loss is already accruing for
> any data with a confidentiality lifetime longer than the runway — a patient
> record, a settlement ledger, a source-code secret."

---

## 🟢 Questions you should hope for

- **"What's the most impressive thing here?"** → the tamper test. It is
  falsifiable in ten seconds, on stage, with no network.
- **"What would you do with $100k?"** → fund the external audit and one design
  partner. Not features.
- **"What's the biggest risk?"** → distribution, not technology. The tech works;
  nobody knows it exists.
- **"Can I try it?"** → yes. `python run_demo.py`. It runs offline.

---

## The three sentences to end on

If you get thirty seconds at the end, say these and stop talking:

> "The migration is mandatory and the deadline is fixed. Right now only
> organisations that can afford Big Four consulting can execute it. We made the
> inventory free, the ranking honest, and the proof checkable by anyone."

Then shut up. The silence is more persuasive than another slide.
