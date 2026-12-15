# DeFy'27 — Pitch Deck

**Format:** 5 minutes, 11 slides, investor-style. Judged on innovation, technical
complexity, feasibility, impact, scalability.
**Rule that governs every slide:** one claim, one number, one sentence. If a slide
needs two breaths to explain, it is two slides.

---

## Slide 1 — Title

> # Q-Trust
> ### Certificate Transparency for the post-quantum transition
>
> *Discover the cryptography you forgot you had. Prove you fixed it.*

**Speaker:** "Every bank in this room is running cryptography that a quantum
computer will break. None of them can prove what they're running today. We fix
the second problem, because you can't fix the first one without it."

---

## Slide 2 — The clock is set by regulators, not attackers

| | |
|---|---|
| **2030–2035** | NIST IR 8547 disallows RSA and ECC signatures on US federal systems |
| **Jan 2027** | CNSA 2.0 binds national-security acquisitions — that's **next month** |
| **Today** | Harvest-now-decrypt-later: your traffic is already being stored |

**Speaker:** "The deadline isn't when the quantum computer arrives. It's when the
standard says you can't use RSA any more. That's 2030 for signatures, and CNSA
2.0 starts binding acquisitions in January — next month. And the effective
deadline for long-lived secrets is *already past*, because anything captured
today gets decrypted the day the machine exists."

---

## Slide 3 — The real bottleneck isn't crypto. It's evidence.

**Three parties. Zero trust between them.**

```
   Vendor  ──claims readiness──▶  Customer
      │                              │
      └──── Auditor certifies ───────┘
```

Everyone in this transaction distrusts everyone else. So today the answer is a
consultant's PDF — and **a PDF cannot be verified by the person receiving it.**

> You cannot migrate what you cannot see.
> You cannot prove what you cannot verify.

**Speaker:** "This is the slide that matters. The hard part of PQC migration
isn't swapping an algorithm — libraries already ship ML-KEM. The hard part is
that when a bank tells a regulator 'we're quantum-ready', nobody can check.
The bank's own database is not evidence. The vendor's database is not evidence.
So the entire market runs on PDFs."

---

## Slide 4 — Demo: one command, end to end

```
$ python run_demo.py

① DISCOVER   20 assets · 3 classes · 8 certs · 8 private keys
② SCORE      all asymmetric crypto is quantum-broken
             → exposure can't rank, so we rank by migration priority
③ COMPLY      NIST 800-131A  61.5%      CNSA 2.0  0.0%
④ PLAN       5 assets/6d · 13/17d · 2/5d · $33,600
⑤ ATTEST     21 evidence leaves → 1 Merkle root → 1 Ed25519 signature
⑥ VERIFY     structure ✓ digest ✓ merkle ✓ signature ✓ validity ✓
⑦ TAMPER     one field changed → bundle rejected
```

**Speaker:** "This runs offline, on this laptop, in about four seconds. No
network, no chain, no docker. Watch the last two lines — we change one field
on one asset after signing, and the whole bundle fails. That's the product:
not a report, a seal."

> **Stage note:** run it live. If the projector or wifi dies, the run is
> already recorded — play `out/evidence.html` from the local file. It has no
> external dependencies at all.

---

## Slide 5 — How it works

```
  ┌──────────┐   ┌──────────┐   ┌──────────┐   ┌──────────┐
  │ DISCOVER │──▶│  SCORE   │──▶│   PLAN   │──▶│  ATTEST  │
  └──────────┘   └──────────┘   └──────────┘   └──────────┘
   TLS · SSH      quantum        GNN + RL       Merkle root
   source ×15     exposure       sequencing     Ed25519
   manifests      + priority     + cost         Base L2
   binaries       NIST · CNSA    roadmap        10 registries
   configs        13 frameworks                 gasless EIP-712
        │
        └──▶ CycloneDX 1.7 CBOM · SARIF 2.1 · offline-verifiable bundle
```

**Speaker:** "Six independently deployable subsystems, all shipped. The scanner
handles fifteen languages and ten manifest formats, and evaluates thirteen
compliance frameworks — 59 rules — not the seven we originally claimed. The planner is a real
PyTorch Geometric model. The on-chain layer is ten UUPS registries and a governance contract in the
codebase — eight already deployed and verifiable on Base Sepolia — behind a
seven-day timelock, with two hundred and twenty-seven contract test functions."

*If asked why only eight are live:* "The remaining three are the governance
contract and two registries that only matter once an issuer is accredited.
Deploying them before there is anything to anchor would be a theatre of
bytecode. The eight that hold data are all live."

---

## Slide 6 — Why this needs a blockchain (the crux)

**What a database gives you:** a row. Owned by one of the three parties. Trusted by neither of the others.

**What the chain gives you:**

| Property | Why it cannot be reproduced off-chain |
|---|---|
| **Neutral trust root** | No party in the transaction controls it |
| **Non-retractable revocation** | A Merkle root makes "we un-revoked it" impossible |
| **Composability** | A smart contract can *read* the attestation and gate on it |

> A database cannot be read by a smart contract.
> That is the difference between a report and a primitive.

**Live evidence (checkable in ten seconds):** `verifyAsset(assetId)` on the
deployed `AssetRegistry` returns `exists=true, active=true` for all four
anchored assets — the exact read a gating contract makes, no backend, no key.

**Speaker:** "If you take one thing from this pitch, take this. We are not
'putting a hash on a chain' for the badge. Revocation is the killer: if a key
gets compromised and we revoke the attestation, the issuer must not be able to
quietly un-revoke it later. And because it's on-chain, a lending protocol can
read it and price it. A Postgres row can't do either."

---

## Slide 7 — This is not a weekend prototype

| Metric | Number |
|---|---|
| Contract tests | **242** test functions — unit, invariant, fuzz, adversarial |
| Real TLS hosts scanned → estates | **277** → **42** host-disjoint CBOMs |
| Real code corpus | **17,171** files, 58 sources |
| Code detector, clean held-out | **F1 0.9205** (0% train overlap) |
| Compliance frameworks | **13** (NIST, CNSA 2.0, FIPS 140-3, PCI DSS 4.0, NIS2, DORA, HIPAA, FISMA, FedRAMP, CMMC, BSI, NCSC, ASD ISM) — 59 rules |
| API throughput | **147.8 req/s**, p95 **11.3 ms** |
| Deployed | Base Sepolia (84532) + Vercel |

**Speaker:** "I want to be careful here, because judges should be suspicious of
hackathon metrics. These are out-of-sample numbers with the train/eval split
audited for leakage — we found 87% of an earlier eval set was in training and
we threw the number away rather than ship it. The 0.9205 is clean."

> **Honesty lever — use it deliberately.** If a judge probes the ML, say:
> "the planner's out-of-sample ranking ties the hand-written doctrine heuristic
> on real estates (τ-b 0.7168 vs 0.7210). We publish the tie. The defensible
> edge is the certification fabric, not ranking accuracy." Judges reward this.

---

## Slide 8 — It is already running

A screenshot of the production build, with a four-line panel of what is live:
18 pages statically prerendered, Base Sepolia live, public verification with no
account, MIT licensed.

**Speaker:** "This is not a mockup. That is the production build of the
marketing site and the app, deployed. I am showing it because the next question
a judge asks is 'does it actually run', and the answer is a URL, not a
promise."

**If asked why this matters:** it converts the rest of the pitch from claims to
inventory. Everything after this slide is depth on something already shipped.

---

## Slide 9 — Business model

| Layer | Who pays | Price |
|---|---|---|
| **Open** | Nobody — MIT, free forever | $0 |
| **Validity report** | Security lead whose board wants a number | $15k–40k / engagement |
| **Certification** | Organisation needing annual proof | $60k–250k / yr by estate |
| **OEM licence** | Scanner vendors needing the validity gate | from $250k / yr |

**Why annual, not per-seat:** assurance is a property of an *estate*, not a
login. And the on-chain record is **not portable** — switching means abandoning
verified history.

**Speaker:** "Discovery is commoditising — three open-source CBOM tools already
exist. The defensible layer is assurance a counterparty can verify. And the
renewal is structural: your verified history lives on-chain, so leaving means
starting your audit trail from zero."

---

## Slide 10 — Market and wedge

- **$0.42B (2025) → $2.84B (2030), 46% CAGR** — MarketsandMarkets
- **No incumbent publishes pricing at any tier** — IBM is consulting-locked,
  SandboxAQ sells unit-billed enterprise contracts
- **Regulatory forcing function**, not a growth bet: OMB M-26-15 requires
  agencies to maintain cryptographic inventories *with evidence*

**Wedge:** free one-command scan → CI gate → first validity report → annual
certification → OEM.

**Speaker:** "We don't need to create demand. OMB M-26-15 already requires
federal agencies to submit migration plans with evidence. The question is only
who supplies the evidence format."

---

## Slide 11 — Unit economics

| Metric | Value |
|---|---|
| Gross margin | 85% (12% expert labelling + 3% anchoring) |
| CAC payback | 1.9 months at one deal per SE-month |
| At 4× worse sales | 5.3 months, LTV/CAC 6.8× |
| $1M ARR | **6 logos** |

**The stress test is the point.** 19× LTV/CAC looks like a pitch, so show the
row a sceptic would ask for: at a quarter of the sales productivity the business
still pays back in five months. That is the honest claim.

**Speaker:** "Six customers is a million ARR. I do not need to win a market — I
need six organisations with an audit deadline, and there are fifteen US cabinet
departments alone. The ratios are high because the ACV is high and cost of goods
is fifteen percent, not because I picked flattering assumptions — here is the
same model at four times worse sales productivity, and it still works."

**The question you must answer before it is asked:** "so how many customers do
you have?" — **Zero.** Say it first: "Zero paying customers. The model shows
that if someone buys at this price the business works; it does not show that
anyone will. That is the experiment, and it is why I want a design partner out
of this room."

Saying "zero" before they ask is worth more than any number on this slide. Every
judge has heard a team hide it and then get caught.

---

## Slide 12 — Why us

- The only PQC platform whose output a third party can verify **without an account**
- The only one that **refuses to sign** when the evidence doesn't support the claim
  (409, with per-reason failures — we'd rather lose the sale than issue a misleading certificate)
- Real, licensed-scale datasets; a published head-to-head that claims no superiority
- Open source, MIT, running on itself every Monday

**Speaker:** "The last one is the tell. This repo scans itself for quantum
vulnerability every Monday in CI. We eat our own cooking, and when the scan
found problems in our own code we published them."

---

## Slide 13 — Close

> ## The migration is mandatory.
> ## The deadline is fixed.
> ## Right now, only organisations that can afford Big Four consulting can execute it.
>
> **Q-Trust makes the inventory free, the ranking honest, and the proof checkable
> by anyone — including a district hospital with no security team and no budget.**

**Ask:** a design partner with a real estate to scan, and an intro to one
regulated entity — bank, hospital, or government — willing to run the first
certification.

**Speaker:** "We're not asking you to believe our numbers. Run the command.
Break the bundle. Then decide."

**Then, before you stop talking — the delta.** Say it unprompted, because they
will otherwise ask and the question is not hostile if you answer first:

> "Q-Trust predates this weekend. In these 24 hours we built three things: a
> verifier that reads the live registries with no backend in the path —
> including the exact verifyAsset gate read a consumer contract makes — a green
> dependency audit after migrating the wallet stack, and a remediation model
> fine-tuned on the Adaption credits this event gave us."

If the migration did not land, do not claim it: "The wallet migration did not
land; we reverted rather than ship a half-migrated wallet, and here is the
audit output." That answer wins more trust than the claim.

---

## Appendix slides (hold, don't present)

- **A1** — Architecture: six subsystems, data flow, trust boundaries
- **A2** — The 10 registries and what each anchors
- **A3** — Evaluation methodology: why τ-b, why the tie is published
- **A4** — Competitive matrix vs SandboxAQ / IBM QSMO / CBOMkit
- **A5** — Regulatory mapping: OMB M-26-15 clause → capability
