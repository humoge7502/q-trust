# Q-Trust Unit Economics (Factory Stage 2) — HYPOTHESIS, NOT FORECAST

**Date:** 2026-12-21 · **Status:** No paying customers, no measured CAC/churn.
All figures are assumptions or cited vendor list prices. Owner approval is
required before publishing or contracting any price (human gate F-08).

Two candidate models exist in the repo and must be reconciled (CTO-I):
- **H1 — Assurance-led (documented in `BUSINESS_MODEL.md` / `/pricing`):**
  Open free → Validity Report $15k–40k → Certification $60k–250k/yr by estate →
  OEM from $250k/yr. Rejects per-seat pricing.
- **H2 — Seat/project SaaS catalog currently in `billing.ts` (unvalidated):**
  Free $0 / Pro $299/mo / Enterprise $1,499/mo. Contradicts `BUSINESS_MODEL.md`.

## 1. Per-customer monthly economics (H1: assurance-led — primary)

| Line item | Validity Report (one-time, assumed $25k mid-point) | Certification (assumed $60k/yr low end = $5,000/mo) | Basis |
|---|---|---|---|
| Price (ARPU) | $25,000 one-time | $5,000/mo | Hypothesis band from `BUSINESS_MODEL.md` ($15–40k / $60–250k yr) |
| Payment processing | $725 (2.9% + $0.30 card) | $145/mo (2.9% + $0.30) | Stripe published pricing [1]; ACH/wire would be lower |
| Expert review / labelling | $2,000–4,000 (2–4 days @ $1,000/day loaded) | $500–1,000/mo retainer + annual review | BUSINESS_MODEL states expert labelling ≈12% of certificate price at largest estate; hypothesis here |
| Hosting / compute share | ~$5–20 | ~$10–40/mo | See §3; self-hosted ONNX on small instances |
| Support / delivery | $500–1,500 | $300–600/mo | Assumption: 0.5–1.5 h at $60/h loaded for report; 5–10 h/mo for cert |
| **Total COGS** | **$3,230–6,245** | **$955–1,785/mo** | |
| **Gross margin %** | **75–87%** | **64–81% (at $5k/mo)**; **85–88% at $60k/yr with 12% delivery** | Margin lever = labelling scheduler + productised evidence |
| CAC (assumed) | $3,000–8,000 (content/OSS + 5–10 h sales) | $5,000–20,000 expansion/outbound | Must be measured |
| Payback | Immediate (one-time) | 2–7 months | CAC / (monthly GM) |
| LTV (assumed) | n/a (one-off + expansion) | $25k–120k (3–5 yr at 10–20%/yr churn) | Hypothesis only; no churn data |
| LTV:CAC | — | ~2–10× | Depends entirely on unmeasured CAC/churn |

## 2. Per-customer monthly economics (H2: in-code SaaS catalog — unvalidated)

| Line item | Free | Security Pro ($299/mo) | Enterprise PQC ($1,499/mo) |
|---|---|---|---|
| ARPU | $0 | $299 | $1,499 |
| Payment fees (Stripe 2.9% + $0.30) [1] | $0 | $8.97 | $43.77 |
| Hosting/DB/Redis share | ~$0.20–1 (subsidised) | $8–25 | $40–120 |
| AI inference (CodeBERTa v4, CPU/ONNX) | $0.05–0.50 | $5–30 (up to 2,500 queries) | $25–150 (up to 100k queries) |
| Support (assumed $60/h loaded) | $0 | $10–25 (10–25 min) | $60–180 (1–3 h) |
| **Estimated COGS** | **$0.25–2** | **$32–89** | **$169–494** |
| **Gross margin %** | negative (acquisition cost) | **70–89%** | **67–89%** |
| Key risk | free-tier inference abuse via multi-org signups | low ARPU vs support load; NDR requires expansion | "Enterprise" features (SSO, RLS, per-tenant KMS, SLA) are not built yet; delivery cost could exceed estimate |

**Sensitivity (what breaks margin first):**
1. **H1:** delivery/labelling labour hours (a 2× underestimate cuts GM by
   ~15–20 pts). Automation of evidence generation and the tie-aware labelling
   scheduler are the margin levers.
2. **H2:** support time and free-tier inference abuse. The $299 price does not
   cover a client requiring SSO, custom procurement and 5 h/mo support.
3. **Billing provider integration cost** is unmeasured until a provider is
   selected (owner gate); payment fees are known (Stripe 2.9% + $0.30 [1]).
4. Model inference is **not** the dominant margin risk at these prices unless
   maxed-out quotas are hit by near-zero-ARPU accounts; measure p50/p95 and
   cost per 1k queries on ONNX int8 before pricing usage overages.

## 3. Infrastructure cost estimate (assumptions; verify vendor prices)

| Item | Free tier | ~100 users / ~10 orgs | ~1k users / ~100 orgs | ~10k users / ~1k orgs | Notes / trigger |
|---|---|---|---|---|---|
| App hosting (API + frontend) | Render free web service (spins down) or local | 2 × Render Starter $7/mo = **$14** [2] | 2 × Standard $25 = **$50–100** [2] | 4–8 × Standard + LB ≈ **$150–400** | Render: Starter (0.5 CPU/512 MB) $7/mo, Standard (1 CPU/2 GB) $25/mo [2]; Railway Hobby is $5/mo incl. $5 usage [3] as alternative |
| PostgreSQL | Render free / Railway trial | Basic-256mb ≈ **$6** [2] | Managed 1–2 GB ≈ **$20–50** | Managed HA 8–16 GB ≈ **$150–400** | **Requires F-06 persistence work first**; current store is in-memory |
| Redis | Upstash/serverless free tier | **$0–10** | **$10–25** | **$50–150** | Needed for shared rate-limit/operator sessions; production already degrades without it |
| ML inference (CodeBERTa v4) | Local CPU / free HF Space | 1 small container **$7–25** | 1–2 containers **$25–80** | Autoscaled pool **$150–500** + batch/quantisation | Assumes ONNX int8 + batching; **p50/p95 and cost per 1k calls must be measured**; worst case CPU-only max_len 256 is 10–20× |
| Object storage / backups | Free tier | **$0–5** | **$5–20** | **$30–100** | CBOM/report artifacts, Postgres backups, log retention |
| Monitoring/analytics | Sentry free, PostHog free | **$0–26** | **$26–100** | **$100–400** | Upgrade triggers: error quota, session replay, log retention |
| Domain/TLS/email (transactional) | Free tiers | **$0–10** | **$10–30** | **$50–150** | Email verification not yet implemented (CTO-J) |
| **Approx total / month** | **~$0** (local) | **$40–100** | **$120–400** | **$700–2,200** | Excludes labour/support and payment fees |

Sources:
- [1] Stripe pricing — 2.9% + $0.30 per successful domestic card transaction: https://stripe.com/pricing
- [2] Render pricing — Starter web service $7/mo, Standard $25/mo; Render article cites always-on Starter + Basic-256mb Postgres ≈ $13/mo: https://render.com/hosting/web-apps and https://render.com/articles/how-much-does-cloud-application-hosting-cost-for-small-businesses
- [3] Railway pricing — Hobby $5/mo including $5 usage: https://docs.railway.com/pricing/plans
- Competitor price anchor for willingness-to-pay context: SandboxAQ AQtive Guard 12-month Enterprise AWS Marketplace listing $250,000 — https://aws.amazon.com/marketplace/pp/prodview-ccwrhqfeekqwk

## 4. CAC / payback / LTV formulas & scenarios (assumptions, not claims)

- Payback months = CAC / (ARPU × gross margin).
- LTV = average lifetime months × ARPU × gross margin; LTV:CAC = LTV / CAC.

| Scenario (H2 SaaS) | CAC (assumed) | ARPU | GM% | Payback | Avg lifetime | LTV | LTV:CAC |
|---|---|---|---|---|---|---|---|
| OSS/content-led Pro | $450 | $299 | 80% | **1.9 mo** | 24 mo (4%/mo churn) | $5,741 | 12.8× |
| Paid-search Pro | $1,200 | $299 | 80% | 5.0 mo | 24 mo | $5,741 | 4.8× |
| Outbound Enterprise | $12,000 | $1,499 | 75% | 10.7 mo | 36 mo | $40,473 | 3.4× |
| Enterprise with heavy support | $12,000 | $1,499 | 55% | 14.6 mo | 36 mo | $29,680 | 2.5× |

For H1 (assurance), the deliverable is the report/certificate, so CAC is mostly
founder/GTM time plus content; it is not meaningful to quote an LTV:CAC until
the first paid engagement and renewal are observed.

## 5. What must be measured next (in priority order)

1. **Real inference cost:** run the ONNX int8 model on the target instance
   type; record p50/p95 latency and $ per 1,000 classifications (backend warm
   benchmark alone does not measure transformer inference).
2. **Pilot delivery hours:** time a Validity Report on one real estate
   (anonymised); replace the 2–4 day assumption.
3. **Hosting bill at 10-org pilot:** measure actual Render/Railway/Postgres/
   Redis/ML spend; replace table estimates.
4. **Free-tier abuse:** monitor org signups per IP/domain and inference spend
   on free accounts; add email verification before public launch.
5. **Conversion and churn:** after 3–5 design partners, record offer→pilot→paid
   conversion, time-to-close, renewal/churn, and support hours per account.
6. **Payment rails:** choose processor (owner gate) and record effective fee %
   (card vs ACH/wire) on actual invoices.
7. **One pricing source of truth:** owner decision between H1 and H2 (or hybrid)
   before changing `/pricing`, `PLAN_CATALOG`, or customer-facing docs.
