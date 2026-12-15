# DeFy'27 — Round 1 Submission

**Project:** Q-Trust — Decentralised Post-Quantum Trust Infrastructure
**Track:** **TRK-02 Public Goods — frozen 2026-12-12.** The rules lock the track for Round 2, so this is a decision, not a preference: submit the Public Goods answers below and ignore every other framing in this repository. The Open Innovation and DeFi sections further down are archive only.
**One line:** *Certificate Transparency for the post-quantum transition — a neutral, verifiable public record of which systems are still quantum-vulnerable.*
**Deadline:** **24 December 2026, 23:59 IST** — the organiser extended registrations and Round 1 submissions; re-verified on defy.daocommunity.in and Unstop on 2026-12-14. **Submit by 22 Dec anyway**; two days of margin costs nothing and a day late voids the entry.
**Repo:** https://github.com/humoge7502/q-trust
**Live:** https://q-trust-nu.vercel.app · contracts on Base Sepolia (84532)

> **This file is the submission. `DEFY27_SUBMISSION.md` in the repository root is now a retired stub** that points here and lists what was wrong in it (it claimed CycloneDX 1.6, called the unrebuilt `/passport`, `/pqc-lab` and `/ledger` routes live, and left the track open). Do not paste from it, from an old chat, or from an external review — paste from here.

### Re-verified 2026-12-11 — every number here is checked, not remembered

| Claim made in this submission | Status |
|---|---|
| 10 UUPS registries + a governance contract in code, 7-day timelock | **true** — 11 `.sol` files in `contracts/src` (10 registries + `QTrustGovernance`) |
| 8 registries live on Base Sepolia (84532) | **true** — all 8 return bytecode via `eth_getCode` |
| `assetCount()` = 4 assets anchored | **true** — via a public RPC, no key (`hackathon/demo/prove_composability.py`) |
| 13 compliance frameworks / 59 rules | **true** — counted per evaluator: 6·6·5·4·3·3·3·5·6·5·5·4·4 |
| Offline demo: scan → attest → verify → tamper | **true** — `hackathon/demo/run_demo.py` passes in ~4 s with no network |
| CycloneDX 1.7 CBOM | **true** — `specVersion: "1.7"` |
| `qtrust-inspector` on PyPI | **true** — 2.2.1 live (the README said “pending” until this check) |
| `qtrust-sdk` on PyPI | **true** — 2.3.1 live |
| Live routes `/`, `/scanner`, `/v`, `/certify`, `/pricing`, `/research` | **200** |
| `/ledger`, `/passport`, `/pqc-lab` | **404 on the live site** — merged to `main` (PR #175) but the site has not been rebuilt since. Call them “in this repository”, and redeploy before linking them. |

### Model of record — one set of numbers, checked against the artifacts

Judges comparing the repo, the Hugging Face model card and the deck have found three different F1 values. This table is the reconciliation, and it is the only version to quote.

| Item | Value |
|---|---|
| Detector of record | CodeBERTa v4, fine-tuned on corpus v4 (17,171 files / 58 sources) |
| Public checkpoint | `KRISHNAPURI/q-trust-crypto-detector` — `deploy/hf-space/index.html` loads that repo in the browser (`transformers.js`, gate 0.50, 256 tokens); the legacy `KRISHNAPURI/q-trust-codebert` is kept for lineage only |
| Evaluation split | repo-disjoint v4 split, pinned digest, **0 % train/eval path overlap**; 1,779 unique paths after de-duplication |
| Clean result | **F1 0.9205** de-duplicated (P 0.9264 / R 0.9146) · **0.9235** native · 0.9167–0.9223 across de-dup policies |
| Artifacts | `qtrust_ai/artifacts/training_report_v4.json` · `eval_dedup_v4.json` · `ensemble_scores_v4_{pinned,native}.json` (E-14/E-15/E-16) |
| **Not quoted anywhere** | Not reproduced, so never a result: **F1 0.9525** (no threshold on the shipped weights reaches it). Also retracted: **F1 0.9395** — v1, whose eval set was 87.6 % paths it had trained on. Both survive only as history in `paper/REANALYSIS.md` and `/research` |

The planner is a separate claim and stays separate: τ_b **0.7168** against the doctrine's **0.7210** is a **tie, not an improvement** (0 wins / 41 ties / 1 loss), while the outcome-objective re-baseline (ratio 1.0000 vs 1.0473, p = 1.7e-08, on simulator-derived labels; Smith's rule ties it) is the planner claim that does hold. Do not merge the two into one "performance" line.

---

## Before you paste anything: the non-negotiable checklist

These are gates, not nice-to-haves. Missing any one voids the entry.

- [ ] **Team of 4–6**, every member registered on Unstop and joined to the team.
- [ ] **Every member completes the participant check-in** at https://checkin.daocommunity.in/ with the **same email used on Unstop** — it requires three sponsor sign-ups (BharatLiquid, Heap Heap Hurray, Adaption) before the organisers verify the spot. This is per-member: the team is not confirmed until every member has checked in.
- [ ] **Sign up for BharatLiquid** through the DeFy'27 link (https://www.bharatliquid.xyz/?ref=A660FF4AD5) — required for every member.
- [ ] **Subscribe to Heap Heap Hurray** (https://dub.sh/i7rsRPz) and **click the confirmation link in the inbox.** No confirmation, no entry.
- [ ] **Sign up for Adaption** via the DeFy'27 referral link (1,250 free credits). Required for every member; also the Adaption bounty.
- [ ] Pick **one** track and stay in it. Round 2 must build what Round 1 proposed.
- [ ] Answer all five questions below.
- [ ] Submit before **24 Dec 23:59 IST** (target 22 Dec). Do not plan to submit at 23:50.

---

## The five answers

Copy-paste ready. Each is written to stand alone if the form shows them separately.

### 1. What problem are you solving?

Every organisation that stores long-lived secrets — banks, hospitals, government agencies, exchanges — is running cryptography that a future quantum computer will break. The data is already being harvested: traffic captured today gets decrypted the day a cryptographically-relevant quantum computer exists. NIST IR 8547 disallows RSA and ECC signatures on US federal systems by 2030–2035; CNSA 2.0 binds national-security acquisitions from January 2027.

The people who own this problem are security engineers and CISOs, and today they cope with spreadsheets, one-off consultant PDFs, and vendor questionnaires. That falls short for one reason: **a PDF cannot be verified.** When a bank tells a regulator, a partner, or an auditor "we are quantum-ready," the counterparty has no way to check the claim except by trusting the bank — or the vendor that produced the report. There is no neutral place where a cryptographic-posture claim can be independently confirmed. And you cannot migrate what you cannot see: most organisations do not know how many RSA-2048 keys they have, let alone where they are.

### 2. What is your solution?

Q-Trust is a four-stage protocol: **discover → score → plan → attest.**

A single command — `pip install qtrust-inspector` — scans a real estate: TLS endpoints, SSH keys, source code in 15 languages, package manifests, binaries, configs. It emits a CycloneDX 1.7 Cryptographic Bill of Materials. Every asset is scored for quantum exposure and ranked for migration priority (an RSA-1024 key and an RSA-4096 key are equally quantum-broken, but not equally urgent). The estate is checked against thirteen compliance frameworks — NIST SP 800-131A, CNSA 2.0, FIPS 140-3, PCI DSS 4.0, EU NIS2, DORA, HIPAA, FISMA, FedRAMP, CMMC, BSI TR-02102, NCSC UK and ASD ISM, 59 rules in total — and a costed migration sequence is generated.

Then the findings are sealed: each evidence record is hashed, committed to a sorted-pair Merkle root, and signed with Ed25519 into a self-contained bundle. That bundle is anchored on Base L2 and verifiable offline by anyone holding the issuer's public key — no account, no API call, no trust in us. Change one byte and verification fails closed.

How someone uses it: a security engineer runs one command, gets a CBOM and a signed certificate, and hands a link to their auditor. The auditor verifies it in a browser or with `python -m qtrust.bundle bundle.json`. If the estate changes, a new attestation supersedes the old one, and the old one can be revoked through an on-chain Merkle root.

### 3. How does it fit your track?

Public Goods is "infrastructure, identity, governance and access — the things everything else stands on." Cryptographic trust is the most literal instance of that: every TLS connection, every signed update, every payment authorisation rests on it. The quantum transition breaks that substrate for everyone at once, and it breaks it on a schedule set by standards bodies rather than by any market signal.

The public-good argument is that **the record of who has migrated should be neutral infrastructure, not a vendor's private database.** That is precisely the Certificate Transparency model — a public, append-only, permissionless log that anyone can audit, which became the backbone of web PKI trust without anyone owning it. Q-Trust applies that model to the post-quantum transition.

The base layer is a public good in the strict sense: the scanner is MIT-licensed and free forever, the public verification page needs no account, and the on-chain registries are readable by anyone. The commercial layer sits on top of it, not in front of it.

### 4. How does Web3 contribute to it?

**What goes on-chain:** the evidence Merkle root, issuer accreditation, revocation roots, versioned policy commitments, migration records and compliance attestations — ten UUPS-upgradeable registries and a governance contract in the codebase, **eight registries already deployed and verifiable on Base Sepolia**, behind a 7-day timelock, with EIP-712 gasless submission so an enterprise never touches a wallet. (Verified addresses: `AssetRegistry` `0x9872…32BC`, `VendorRegistry` `0xd8Bb…5607`, `MigrationRegistry` `0xe5c7…287D`, `AuditRegistry` `0xDA8C…EA82`, `RevocationAnchor` `0x2bb1…974f`, `PolicyCommitment` `0xde9c…3187`, `SchemaRegistry` `0x6d8d…8850`, `TrustAnchorRegistry` `0xF89B…e15d` — all hold bytecode on chain 84532.)

**What would be lost without it:** the claim becomes unverifiable in the only situation that matters. Three parties are in every one of these transactions and none of them trusts the other two — the vendor asserting readiness, the auditor certifying it, the customer relying on it. A database owned by any one of them is exactly the thing the other two cannot accept. A public chain is the only trust root that none of the three controls.

Two properties are load-bearing and cannot be reproduced off-chain:

- **Non-retractable revocation.** If an attestation is withdrawn because a key was compromised, that withdrawal must be globally visible and must not be quietly reversible by the issuer. A Merkle-rooted revocation anchor makes "we un-revoked it" impossible.
- **Composability.** Because the attestation is a public on-chain record, *other protocols can read it*. A lending market can require a valid PQC attestation before extending credit; an exchange can gate listing on it. A database cannot be read by a smart contract. This is the difference between a report and a primitive.

**What stays off-chain, deliberately:** source code, the full CBOM, AI analysis and migration recommendations never go on-chain. The chain carries only the evidence root, issuer, timestamp, revocation status and policy commitments — integrity, provenance and revocation that anyone can check without trusting our database or seeing anyone's source. The public face of that record is the **Quantum Readiness Passport**: a minimal, signed, expiring statement of what was found, what still needs migrating, and what has been *verified* migrated (built and tested in this repository; it ships on the live site with the next deployment — see the route table above). A passport is evidence-backed assessment of specified controls, not a certification that a protocol is safe, and we word it that way.

This is not a hypothetical. Anyone can verify it right now with a public RPC and no permission from us — the identical four bytes of calldata a Solidity contract would emit:

```
to    0x98727508C2ca1dba85DbB10A1b1DBAc255c232BC   (AssetRegistry, Base Sepolia)
data  0xeafe7a74                                    (assetCount())
→     0x…04                                         (4 assets anchored)
```

There is nothing to authorise and no API key to request. That is what "composable" has to mean to be worth saying, and it is why the attestation is infrastructure rather than a vendor dashboard.

### 5. What is its business value and real-world impact?

**Who pays:** the organisation that needs a defensible number for a board or a regulator (annual certification, priced by estate size); vendors who must prove PQC readiness to enterprise buyers; and auditors who need a verification path that does not depend on the auditee. The assurance market is forecast at roughly $0.4B today growing at ~46% CAGR to ~$2.8B by 2030, and no major incumbent publishes pricing at any tier.

**Who benefits free:** everyone below the paywall — the scanner, the CBOM export, the migration planner and public verification are free and open source. A small hospital gets the same inventory capability as a bank.

**How it keeps running:** open core plus assurance engagements. The scanner drives adoption, the certification drives revenue, and the on-chain record drives retention — a certified organisation cannot port its verified history to a competitor, so renewal compounds. Cost of goods is dominated by expert review, which the protocol's own labelling scheduler reduces by 24–42%.

**The economics of a single customer.** At the published mid-band price of $155k for annual certification, gross margin is 85% — cost of goods is expert labelling (12%) plus anchoring and verification (3%). Modelled against one closed deal per solutions-engineer month, that is a 19× lifetime-to-acquisition ratio and a two-month payback. Those ratios are flattering, so we stress-tested them: at a *quarter* of that sales productivity the payback is still five months and the ratio still 7×. **Six customers is $1M ARR.** The business does not need a large market — it needs six organisations with an audit deadline.

We are explicit that these are modelled figures, not measured ones: the published price is a hypothesis until someone pays it, and no organisation pays for Q-Trust yet. What the model does establish is that the constraint on this business is demand, not margin — and demand is created by a regulatory deadline that has already passed for some agencies.

**Real-world impact:** the migration is mandatory and the deadline is fixed. Today the only organisations that can execute it are those who can afford Big Four consulting. Q-Trust's public-good layer means a district hospital, a municipal utility or a university can find its quantum-vulnerable cryptography, rank it, and prove it fixed the worst of it — for free, and in a form an auditor can check without taking anyone's word for it.

---

## What we will build onsite — the Round 2 delta

Q-Trust existed before this event, and we will say so plainly. The 24-hour
build is three specific new capabilities, committed in that room:

1. **A trustless public verifier — for a browser and for a contract.** An attestation ID is resolved directly from Base Sepolia with a public RPC and verified offline — no Q-Trust backend, no account, no API key in the path; tampering with one leaf fails one check. The same live read a gating contract makes — `verifyAsset(assetId)` returning `(exists, active, orgDid)` — is called against a real anchored asset, so a judge sees the gate condition hold on-chain rather than in a diagram.
2. **A green dependency audit.** Migrate the wallet stack so
   `npm audit --audit-level=high` passes in both frontend and backend. The
   audit threshold stays at `high`; we will not make the badge green by hiding
   the advisories.
3. **An Adaption-trained remediation classifier.** Fine-tune a model on the
   1,250 credits this event provides to recommend PQC replacements, and
   publish a side-by-side result against the current baseline — including a
   loss if that is what we measure.

These are the only three things we will claim as built onsite. An optional
ElevenLabs spoken auditor briefing may follow if all three are done, and a
ZK proof of private compliance is explicitly **out of scope**
for 24 hours rather than promised and half-delivered.

---

## Built beyond the Round 1 text — say it as depth, not as shipped

These are merged into `main` with their tests and are worth naming when a judge asks how deep the build goes. The deployed site has **not** been rebuilt since the merge, so describe them as "in the repository", never as live demo links:

| Capability | Where | Status |
|---|---|---|
| NIST **OSCAL 1.1.2** assessment export alongside CycloneDX + SARIF | `backend/src/routes/scanner.ts` | built, tested — merged to `main` |
| **Outcome-optimal planner**: exact subset-DP over quantum-risk-days with a Risk/Speed/Budget Pareto frontier (`POST /v1/plan/objective`) | `backend/src/services/planner-embedded.ts` | built, tested — merged to `main` |
| **Quantum Readiness Passport**: separates discovered / needs-review / planned / independently verified, and never counts a plan as a completed migration | `inspector/qtrust_inspector/passport.py`, `/passport` page | built, tested — merged to `main` |
| **Live FIPS 203/204/205 probe lab**: ML-KEM, ML-DSA, SLH-DSA keygen / encapsulate / sign, plus a 1-byte tamper rejection | `backend/src/services/pqc-lab.ts`, `/pqc-lab` | built, tested — merged to `main` |
| **Public Trust Ledger** + Base Sepolia transaction-hash verifier | `frontend/src/app/ledger`, `backend/src/services/verify.ts` | built, tested — merged to `main` |
| **AI remediation advisor** with a deterministic NIST/CNSA fallback (`POST /v1/advise`) | `backend/src/services/advisor.ts` | built; runs with no key via the fallback |

The honest sentence for the pitch: *"The scanner, the planner, the attestation and the offline verifier are live today. The Passport, the PQC lab and the Trust Ledger are merged into `main` and ship with the next deployment."*

---

## Public artifacts a judge can verify in ten seconds

Not claims — links. Every one of these resolves today, and the two quantitative ones are deliberately stated at their *audited* value rather than their best value.

| What | Where | How to check it |
|---|---|---|
| Live product | https://q-trust-nu.vercel.app | Loads the production build (18 routes). |
| Eight registries on Base Sepolia | `0x9872…32BC` and seven others (listed in Q4) | Any BaseScan query on chain 84532 returns bytecode for all eight. |
| Offline verification | `cd sdk && python -m qtrust.bundle ../bundle.json` | Verifies a signed bundle with no network, no account, no web3 dependency. Run it from `sdk/` — at the repo root the ML-factory `qtrust/` package shadows the SDK (fixed in the README and checked 2026-12-11). |
| Published packages | `pip install qtrust-inspector` · `pip install qtrust-sdk` | Both resolve on PyPI (2.2.1 / 2.3.1); no clone needed to run the scanner. |
| Discovery model | https://huggingface.co/KRISHNAPURI/q-trust-crypto-detector | v4, clean held-out **F1 0.9205** at **0 % train/eval path overlap**. |
| Training corpus | https://huggingface.co/datasets/KRISHNAPURI/q-trust-datasets | Public, ~940 downloads. |
| Browser scanner | https://huggingface.co/spaces/KRISHNAPURI/q-trust-scanner | Runs the quantised ONNX model client-side; nothing is uploaded. |

**Why the model number matters:** the first version of this classifier reported F1 0.9395. Our own leakage audit then found 87.6 % of its evaluation paths were inside its training set. We retrained on a repo-disjoint split, published the audit, and now quote the lower, honest number — the retired checkpoint's model card says so in its first line. We would rather show a judge the audit than a better-looking number that would not survive one.

---

## Shorter variants

If the form truncates, these are the 60-word cuts.

**1. Problem** — Organisations hold long-lived secrets encrypted with RSA and ECC, which a future quantum computer breaks; captured traffic is already being stored to decrypt later. Regulators now demand a cryptographic inventory and a migration plan, but a consultant's PDF cannot be verified by the counterparty — so the claim rests entirely on trust.

**2. Solution** — One command inventories an estate (TLS, SSH, source, binaries, configs) into a CycloneDX CBOM, scores every asset for quantum exposure and migration priority, generates a costed migration plan, then seals the findings into an Ed25519-signed bundle anchored on Base L2 and verifiable offline by anyone.

**3. Track fit** — Cryptographic trust is the substrate everything else stands on, and the quantum transition breaks it for everyone on a fixed schedule. A neutral public record of who has migrated is infrastructure in the strict sense — the Certificate Transparency model applied to PQC.

**4. Web3** — The evidence root, issuer accreditation and revocation roots go on-chain. Without it, the attestation is a database row owned by a party the other two distrust. On-chain gives non-retractable revocation and lets other contracts read the attestation and gate on it.

**5. Value** — Certification revenue from organisations needing a defensible number, free and open below the paywall. Open core plus assurance engagements; the on-chain record is not portable, so renewal compounds.

---

## Archive — Open Innovation framing (NOT the submitted track)

Kept so the reasoning is on record and so nobody re-pastes it by mistake. **TRK-02
is frozen; do not submit this section.**

An external review of this project recommended Open Innovation over Public Goods,
on the argument that it gives more room to present the whole protocol without
being confined to identity/governance infrastructure. That is a fair point and
the two framings are close — but they are not the same submission, and the rules
lock the track for Round 2.

**What actually changes:** the *product* is identical. The *justification* shifts
from "this record should be neutral public infrastructure" to "this is a new
security layer for decentralised systems, and no existing tool covers the
discovery-to-attestation path." Open Innovation asks you to be ambitious; Public
Goods asks you to be foundational. Q-Trust can argue both, so pick the one you
can defend under questioning rather than the one that sounds bigger.

**The five answers, in the Open Innovation framing.** Swap these in wholesale —
do not mix them with the Public Goods text, because Q3 is where the tracks
diverge and a mixed answer reads as indecision.

### 1. What problem are you solving?

Web3 systems secure wallets, contracts, validators and infrastructure with
public-key cryptography that a cryptographically-relevant quantum computer would
break. The exposure is not hypothetical and it is not symmetric: signatures
recorded on-chain today stay verifiable forever, and data harvested now can be
decrypted later. Meanwhile the ecosystem has no shared answer to four questions —
which algorithms are actually in use, which assets are exposed, what to migrate
first, and whether a claimed migration really happened.

Existing scanners find conventional vulnerabilities. None of them produce a
post-quantum migration lifecycle that ends in a claim a third party can check
without trusting the party making it.

### 2. What is your solution?

Q-Trust is a discover → score → plan → attest protocol for quantum-safe trust.

It inventories an estate (TLS, SSH, source in 15 languages, binaries, manifests,
PCAP) into a CycloneDX 1.7 CBOM, scores every asset for quantum exposure, ranks
migration by a four-factor priority model, checks thirteen compliance frameworks
against 59 rules, and generates a costed sequence. It then seals the result: each
evidence record hashed into a sorted-pair Merkle root, signed with Ed25519, and
anchored on Base L2 — verifiable offline by anyone holding the issuer key.

The output is a **Quantum Readiness Passport**: a signed statement of what was
found, how much needs migrating, and how much has been *verified* as migrated.
The score is arithmetic a reader can recompute from the counts in the same
document, and a migration only counts once it carries a transaction hash.

### 3. How does it fit Open Innovation?

Because it is not another application built on a chain — it is a trust layer the
applications above it can consume. The attestation is a public on-chain record,
so a lending market can gate on it, an exchange can require it before listing,
and a foundation can aggregate it across its ecosystem. A database cannot be read
by a smart contract; that difference is what makes this infrastructure rather
than a report.

It also combines four disciplines in one working system — static analysis, a
fine-tuned CodeBERT classifier (F1 0.9205 on a repo-disjoint split), lattice
cryptography, and on-chain attestation — which is the kind of ambition this track
is asking for.

### 4. How does Web3 contribute to the solution?

Web3 is the verification layer, not a bolt-on. Ten UUPS registries and a governance contract exist in
the codebase and **eight are live on Base Sepolia**, holding evidence roots,
issuer accreditation, revocation roots and migration records, behind a 7-day
timelock with EIP-712 gasless submission so an enterprise never handles a wallet.

Two properties cannot be reproduced off-chain: **non-retractable revocation** (a
withdrawn attestation must stay withdrawn, globally, and not be quietly reversed
by the issuer) and **composability** (other contracts can read the record and act
on it). Anyone can confirm the deployment right now with a public RPC:

```
to    0x98727508C2ca1dba85DbB10A1b1DBAc255c232BC   (AssetRegistry, Base Sepolia)
data  0xeafe7a74                                    (assetCount())
→     0x…04                                         (4 assets anchored)
```

### 5. What is its business value and real-world impact?

Buyers are blockchain foundations, protocols, exchanges, wallet providers and
enterprise chain teams — anyone who must show a counterparty that their
cryptographic posture is real. Revenue is open core: a free scanner and public
verification, paid continuous monitoring, enterprise CBOM management, a
verification API, and assurance engagements. At the published mid-band of $155k
annual certification with 85% gross margin, six customers is $1M ARR.

Stated plainly: no organisation pays for Q-Trust today, and those prices are a
hypothesis. What the model establishes is that the constraint is demand, not
margin — and demand is created by a regulatory deadline that has already passed
for some buyers.

**Recommendation:** TRK-02, unless you specifically want the higher-variance
swing. The Public Goods answer is the one this repository's evidence supports
most directly — the free scanner, the open licence, the permissionless
verification page. Open Innovation is defensible, but it asks you to carry a
bigger claim with the same 24 hours.

---

## Archive — TRK-01 (DeFi) framing (NOT the submitted track)

**TRK-02 is frozen; do not submit this section.** The swap is real but it is a different project, and Round 2 would need the extra primitive built.

**The reframe:** stop selling compliance, sell a DeFi risk input. Add a `qFactor` — a collateral haircut derived from an on-chain-verified PQC attestation. A lending market reads the borrower's attestation, sees RSA-2048 keys on their signing infrastructure, and prices the loan accordingly, exactly as it prices oracle risk today.

**What changes in the answers:** Q3 becomes "quantum risk is unpriced collateral risk; DeFi already prices oracle, smart-contract and liquidation risk, but not the cryptographic assumption underneath every signature." Q4 becomes much stronger — the attestation is only useful to a lending protocol *because* it is on-chain and readable by a contract, which is a cleaner Web3 justification than the compliance framing. Q5 changes from certification fees to protocol fees on collateral.

**What it costs:** you must ship a working `qFactor` consumer in 24 hours. The registries and the attestation already exist, so it is a new contract plus a demo UI — feasible, but it is the whole ballgame if you pick it.

**Recommendation:** TRK-02. The project is genuinely infrastructure, the depth you already have is a moat in that track, and you are not inventing a second product under time pressure. Take TRK-01 only if you want the higher-variance swing.
