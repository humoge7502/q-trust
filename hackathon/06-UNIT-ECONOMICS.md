# Q-Trust — Unit Economics

DeFy'27 says it judges "like a startup" and that the top 10 pitch "their
prototype **and business model**". This document is the business-model half.

Everything here is either arithmetic on the prices already published on
`/pricing`, or an explicitly labelled assumption. **Nothing is measured.**
`model_economics.py` reproduces every number in this file.

---

## The model in one table

Certification is the flagship; the Validity Report is the paid wedge.

| Tier | ACV | GM | CAC | LTV | LTV/CAC | Payback |
|---|---|---|---|---|---|---|
| Validity Report (mid) | $27,500 | 85% | $20,500 | $70,125 | 3.4× | 10.5 mo |
| Certification (low) | $60,000 | 85% | $20,500 | $153,000 | 7.5× | 4.8 mo |
| **Certification (mid)** | **$155,000** | **85%** | **$20,500** | **$395,250** | **19.3×** | **1.9 mo** |
| Certification (high) | $250,000 | 85% | $20,500 | $637,500 | 31.1× | 1.2 mo |
| OEM (floor) | $250,000 | 85% | $20,500 | $637,500 | 31.1× | 1.2 mo |

## Assumptions, stated so they can be attacked

| Input | Value | Why |
|---|---|---|
| COGS | 12% of certificate price | Expert labelling, measured at the largest estate in the Oct-2026 model |
| Infra | 3% | Anchoring, verification, storage — a few dollars per issuance |
| Sales capacity | 1 closed deal / solutions-engineer month | The optimistic end for enterprise assurance |
| SE cost | $150k/yr loaded | Standard India/US blend |
| Marketing | $8k / closed deal | Content, events, the OSS funnel |
| Tenure | 3 years | Annual renewal; on-chain history is not portable |

---

## The number that actually matters

LTV/CAC of 19× looks like a pitch, so here is the stress test. The whole model
turns on one assumption — how fast enterprise assurance sells:

| Deals / SE-month | CAC | Payback | LTV/CAC (mid cert) |
|---|---|---|---|
| 0.25 (one per quarter) | $58,000 | 5.3 mo | 6.8× |
| 0.50 | $33,000 | 3.0 mo | 12.0× |
| 1.00 (base case) | $20,500 | 1.9 mo | 19.3× |
| 2.00 | $14,250 | 1.3 mo | 27.7× |

**At four times worse sales productivity the business still pays back in five
months.** That is the honest claim, and it is the one to make out loud: the
ratio is high because ACV is high and COGS is 15%, not because the assumptions
are flattering.

---

## Path to revenue

Blended ACV per new logo, assuming certification plus a 35% attach of a
Validity Report first: **$164,625**.

| ARR | Logos needed |
|---|---|
| $1M | **6** |
| $5M | 30 |
| $20M | 121 |

Six logos to $1M ARR is the sentence that lands with an investor judge,
because it means the business does not need a market to be enormous — it needs
six organisations with an audit deadline. There are 15 US cabinet departments
alone.

---

## Why margin improves with scale

The usual SaaS story is that gross margin erodes as you grow. Here it does the
opposite, and the reason is structural:

- The scanner, planner, CBOM export and verifier are **already written and
  MIT-licensed**. Marginal software cost per additional estate is ~zero.
- The only real variable cost is **expert labelling**, and the tie-aware
  scheduler is measured to cut it **24–42%** (E-09/E-12). As the labelled
  corpus grows, each new certificate needs fewer expert hours.
- Anchoring and verification cost **tens of dollars per issuance**, i.e.
  <0.2% of ACV at 1,000 issuances.

So the 85% gross margin is a *floor*, not a target.

## Why it is sustainable, not just scalable

Renewal is the model, and the retention mechanism is structural rather than
contractual: a certified organisation's verified history lives in on-chain
records tied to its issuer accreditation. Switching vendors means abandoning
that history and re-earning trust from zero. That is a switching cost the
customer cannot buy their way out of, which is why renewal compounds.

---

## The weakness, stated plainly

**Unit economics are not the binding constraint. Demand is.**

There are zero paying customers. The model demonstrates that *if* someone buys
at the published price the business works; it does not demonstrate that anyone
will. The published price is a hypothesis and the first design partner is the
experiment that resolves it.

A judge who reads this far should be told that directly rather than discovering
it. It is also, deliberately, the same posture as the `/pricing` page, which
states "No organisation pays for Q-Trust yet" in public.

---

## If asked "what is your TAM"

Do not lead with a third-party forecast. The honest answer:

> "The assurance layer of a market that MarketsandMarkets puts at $0.42B in
> 2025 growing 46% to $2.84B by 2030. I do not need to win that market — I need
> six logos for $1M ARR, and the reason they buy is a deadline, not a
> forecast."

Cite the forecast as third-party, never as your own model.
