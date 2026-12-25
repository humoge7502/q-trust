# Commercial Readiness Report

- **Branch:** `claude/qtrust-enterprise-operating-system`
- **Date:** 2026-12-24
- **Status:** `PARTIALLY COMPLETE`

## 1. The honest headline

**No organisation pays for Q-Trust.** That statement is published on the
product's own pricing page and is repeated here unchanged. No customer, no
revenue, no signed pilot, no letter of intent exists. Any document suggesting
otherwise about this project would be false.

What *does* exist commercially is a coherent, written business model
(`BUSINESS_MODEL.md`, research-locked 2026-10-24), a shipped pricing structure,
and a working product behind it.

## 2. Market position

Third-party forecasts disagree on the 2025 base ($0.42B–$1.9B depending on
definition) but agree on trajectory. The figures below are **their** numbers,
not ours:

| Source | 2025 | Target | CAGR |
|---|---|---|---|
| MarketsandMarkets | $0.42B | $2.84B by 2030 | 46.2% |
| Mordor | ~$0.88B | $4.60B by 2034 | ~39% |
| Juniper | ~$1B (2026) | $13B by 2035 | ~30% |

**Cite these as third-party forecasts in any deck.** Presenting them as an
internal model would be a misrepresentation.

### The forcing function is the real driver

- **OMB M-26-15** requires federal agencies to maintain cryptographic
  inventories and submit phased migration plans **with evidence**.
- **NIST IR 8547** (draft) deprecates quantum-vulnerable crypto by 2030,
  disallows by 2035.
- **CNSA 2.0** binds national-security-system acquisitions from 2027-01-01.

This is a compliance-purchased market with statutory deadlines. That is a
materially better dynamic than a discretionary-security market, and it is the
strongest commercial argument the product has.

## 3. Competitive structure

Verified October 2026:

- **IBM QSMO** — consulting-locked; not self-serve.
- **SandboxAQ AQtive Guard** — custom unit-billed enterprise contracts.
- **No major player publishes pricing at any tier.**
- Open-source tooling (CBOMkit, CryptoBOM Forge, QRAMM) is fragmented and weak
  across surfaces.

Q-Trust's structural inversion: **publish the pricing**. In an opaque market,
transparency is itself differentiation, and it makes the sales motion
self-qualifying.

## 4. Pricing model — hypotheses, clearly labelled

The model is `open core → assurance engagements → annual certification → OEM`.

| Tier | Price | Validation status |
|---|---|---|
| **Open** | Free, MIT | `COMPLETE` — shipped and permanent |
| **Validity Report** | $15k–40k per engagement | `REQUIRES EXTERNAL VALIDATION` — published hypothesis, zero sales |
| **Certification** | $60k–250k/yr by estate | `REQUIRES EXTERNAL VALIDATION` — published hypothesis, zero renewals |
| **OEM licence** | from $250k/yr + royalty | `REQUIRES EXTERNAL VALIDATION` — published hypothesis, zero conversations |

**Every paid tier is an untested hypothesis.** The model document says so
explicitly: the first design partner validates the Validity Report band; the
first renewal validates Certification. Until then, these are reasoned prices,
not market-cleared ones.

### Why the structure is defensible

Assurance is a property of an **estate**, not a login. Per-seat pricing would
put the price where the value isn't. The engagement-plus-annual-certification
structure prices against the reference loss — a failed audit on a $50M award
vehicle — rather than against a dashboard subscription.

Cost of goods is expert labelling (~12% of certificate price at the largest
estate in the October model). The margin lever is the labelling scheduler, which
is the measured capability (24–42% fewer labels).

## 5. What converts, and what blocks it

**Converts:** a security lead whose board demands a defensible number and who
must show an auditor *evidence* rather than a screenshot.

**Blocks:**

1. **No reference customer.** Most enterprise buyers will not be first.
2. **No security audit of the attestation path.** A buyer is being asked to
   trust a verification system; un-audited is a real objection.
3. **No compliance certifications held** (SOC 2, ISO 27001). Many regulated
   buyers require them before procurement, regardless of product quality.
4. **No support contract or SLA.**
5. **Single-maintainer risk.** `CITATION.cff` records one author identity.
   Enterprise procurement treats this as a serious concentration risk.

Item 5 is the one most often underestimated. It cannot be fixed by writing
code; it requires either hiring or a credible open-source governance story.

## 6. Go-to-market, as designed

1. **Wedge** — M-26-15's "plans with evidence". The `/evidence` page maps
   agency requirements to capabilities; Validity Reports are the first paid step.
2. **Motion** — one-command OSS scan → CI action → Validity Report (first
   invoice) → Certification (annual) → OEM for ecosystem players.
3. **Narrative** — 46%-CAGR market + regulatory forcing + verified moats +
   a pricing page honest enough to survive diligence.

## 7. The honesty-as-brand position, and its risk

The published statement "no organisation pays for Q-Trust yet" is a genuine
strategic asset: it survives due diligence intact and makes every other claim
more credible.

The risk is symmetric. Once the brand is built on refusing to overstate, any
single inflated metric does disproportionate damage. `PRODUCT.md` records this
as a hard constraint: any new metric must cite its artifact and carry its
protocol framing — synthetic versus observed must always be stated. The τ 0.975
figure is synthetic-only and must always be labelled so.

## 8. Commercial readiness scorecard

| Dimension | Status |
|---|---|
| Written business model | `COMPLETE` |
| Published pricing | `COMPLETE` (as hypothesis) |
| Competitive analysis | `COMPLETE` (verified 2026-10) |
| Shipped product behind the model | `COMPLETE` |
| Paying customer | `NOT STARTED` |
| Design partner | `NOT STARTED` |
| Sales collateral / deck | `PARTIALLY COMPLETE` — `growth/launch-kit.md` |
| SOC 2 / ISO 27001 | `NOT STARTED` |
| Support & SLA definition | `NOT STARTED` |
| Reference architecture for procurement | `PARTIALLY COMPLETE` — `docs/` |

## 9. What a first commercial month would require

1. One named design partner, discounted, with written permission to describe
   the engagement.
2. A third-party security review of the attestation path.
3. A one-page procurement pack: architecture, data-handling, hash-only on-chain
   proof, and the licence terms.
4. A support commitment someone can actually honour.

Steps 1 and 2 need a human with authority to spend and to sign. **OWNER ACTION.**
