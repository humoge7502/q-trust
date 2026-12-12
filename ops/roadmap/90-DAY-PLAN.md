# Q-Trust — 90-Day Founder Execution Plan

**Period:** 12 December 2026 – 12 March 2027
**Strategic objective:** technical credibility, first paid customer, repeatable delivery.
**Status:** operating plan. Targets below are proposals, not results.

> The two council reports this plan consolidates (`Q-Trust-Startup-Verdict.md`,
> `hackathon/Q-Trust-Council-Verdict.md`) are simulated-advisor assessments.
> Their scores are decision inputs, not proof of market demand.

## North Star

Turn Q-Trust into an independently verifiable post-quantum security assessment
platform, validated by external engineers and at least one paying design partner.

## Three primary outcomes (by 12 March 2027)

1. A working, independently reproducible Q-Trust product.
2. One paid Validity Report pilot, signed, with delivery started.
3. A repeatable open-source adoption and customer acquisition process.

## What we are deliberately not doing

- Building more unrelated dashboard features.
- Claiming enterprise adoption without customers.
- Claiming certification where evidence is incomplete.
- Fundraising for months without talking to buyers.

## One product, one promise, one paying customer

| | |
|---|---|
| Product | Q-Trust |
| Promise | Independently verifiable evidence of an organisation's cryptographic posture and post-quantum migration readiness |
| Initial offer | Q-Trust Validity Report (`OFFER-VALIDITY-REPORT.md`) |
| Long-term vision | A trusted, decentralised post-quantum security certification fabric |

---

## Phase 1 — DeFy submission readiness · 12–15 December

Critical deadline.

- Fix credentials and deployment.
- Test all eight live routes (`scripts/verify_live_routes.mjs`).
- Integrate the AI detector with the main product.
- Complete a clean-clone reproduction (`scripts/clean_clone_check.sh`).
- Obtain three independent engineer reviews.
- Reconcile every model metric and technical claim.
- Submit the narrow, verifiable DeFy application.

**Gate:** three unfamiliar engineers reproduce the core workflow without assistance.

## Phase 2 — Evidence and credibility · 16–30 December

- Resolve the high-severity dependency advisories.
- Publish the corrected model benchmark (legacy CodeBERT vs v4, stated as such).
- Publish the leakage correction and the 42-estate result — only after the
  methodology, dataset and correction are verified.
- Complete public verifier documentation.
- Create the one-page Validity Report offer.
- Identify 20 prospective buyers (`PROSPECTS.csv`).
- Send 10 personalised emails.
- Run five discovery conversations.
- Submit one grant application, capped at eight hours of work.

**Gate:** working product, traceable claims, validated customer problems.

## Phase 3 — Customer discovery · 1–15 January

- Interview security and infrastructure buyers.
- Identify filing deadlines and evidence requirements.
- Demonstrate the Validity Report.
- Send paid proposals.
- Secure written design-partner feedback.
- Prepare the DeFy technical demonstration.

**Gate:** at least one serious paid-pilot opportunity with a defined scope.

## Phase 4 — Hackathon and commercial conversion · 16–31 January

- Build the trustless verification demonstration.
- Complete dependency security remediation.
- Demonstrate Adaption model fine-tuning and benchmark results.
- Pitch Q-Trust as decentralised security infrastructure.
- Close one paid pilot.
- Start delivery.

**Gate:** one signed paid engagement and delivery started.

## Phase 5 — Product validation · 1–28 February

- Complete the customer assessment.
- Measure delivery effort and customer value.
- Obtain permission for an anonymised case study.
- Productise the repeated manual delivery work.
- Improve open-source installation and grow usage.
- Build partnerships; continue targeted grants.

**Gate:** repeatable delivery and evidence of willingness to pay.

## Phase 6 — Strategic review · 1–12 March

Review revenue and paid demand, product reliability, independent verification,
open-source usage, customer feedback, delivery costs, grant and partnership
pipeline. Choose next quarter on evidence, not hope.

**Gate:** a documented next-quarter strategy based on actual results.

---

## Engineering tracker

Eleven items, tracked live in `dashboard.html`. A feature is **not** complete
because the code exists: it is complete when it works in the deployed product,
has a reproducible test, and can be demonstrated without founder intervention.

| # | Item | Priority |
|---|---|---|
| 1 | Credential and deployment repair | P0 |
| 2 | Eight-route availability test | P0 |
| 3 | Clean-clone installation | P0 |
| 4 | AI detector integrated into the product | P0 |
| 5 | Evidence verification (signatures, Merkle proofs, integrity, revocation) | P0 |
| 6 | Dependency vulnerability remediation | P1 |
| 7 | Model benchmark reconciliation | P1 |
| 8 | Validity-gated certification (reject incomplete evidence) | P1 |
| 9 | Adaption model integration (fine-tune, benchmark, demonstrate) | P1 |
| 10 | Public verifier polish (verify by attestation ID) | P2 |
| 11 | External security review | P2 |

P0 items gate the DeFy submission. P1 items gate the December evidence claim.
P2 items are post-submission.

## Commercial acquisition targets

| Metric | Target |
|---|---|
| Named prospects | 20 |
| Personalised emails | 10 |
| Discovery calls | 5 |
| Technical demonstrations | 3 |
| Paid proposals | 2 |
| Signed paid pilot | 1 |

Proposed execution targets, not guaranteed conversion rates.

## Weekly founder allocation (20 h)

| Area | Hours |
|---|---|
| Product engineering | 8 |
| Customer discovery and sales | 5 |
| Research and publishing | 3 |
| Grants and partnerships | 2 |
| Planning and review | 2 |

Adjust around coursework and examinations. The biggest risk is spending the
whole week coding and never talking to a buyer.

## Decision rules

| Decision | Trigger | Response |
|---|---|---|
| Continue paid-pilot strategy | Buyers engage and paid scope emerges | Keep selling |
| Repackage the offer | Buyers have the problem but reject scope or price | Narrow the report |
| Open-core strategy | No paid scope by day 45 (26 January) | Switch focus to open-core |
| Stop feature expansion | No external user validates new functionality | Freeze development |
| Reconsider product direction | No meaningful demand after structured testing | Reassess segment and problem |
| Remove a claim | No evidence behind it | Delete the claim |
| Do not advertise superiority | No validated benchmark improvement | State parity |

**Runway rule:** never spend grant money or personal funds against assumed
future revenue. Track cash, commitments and delivery costs separately.

## Weekly founder review (every Sunday)

1. What did we ship?
2. What did an external person successfully use?
3. What did a potential customer tell us?
4. What evidence did we publish?
5. What is the single biggest blocker for next week?

Log the answers in `KPI-TRACKER.md`; the dashboard keeps the running copy.

## First 72 hours

**12 December — stabilise.** Fix credentials and deployment. Verify all eight
routes. Make the AI detector reachable from the main application. Write down the
three biggest product claims and the evidence for each.

**13 December — reproduce.** Clean-clone install. Record an uninterrupted
demonstration. Test scanning, report generation and verification. Prepare the
narrow Round 1 submission.

**14 December — challenge.** Three external engineers reproduce the workflow
without help. Fix what breaks. Hostile review of every numeric and security
claim. Freeze the submission.

**15 December — submit.** Verify team registration, track selection, every
submission field and link. Submit before 11:59 PM IST.

## Two parallel tracks

- **Track A — DeFy:** technical credibility, Web3 infrastructure, sponsor
  opportunities, external recognition.
- **Track B — Startup:** customer interviews, paid pilot, open-source adoption,
  grants and partnerships.

Winning DeFy is valuable. The more important milestone is a customer who pays
because Q-Trust solves a real security problem.

**Final principle: build less, prove more, sell earlier.**
