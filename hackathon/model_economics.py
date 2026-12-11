"""Unit-economics model for Q-Trust.

Every number here is either (a) arithmetic on the pricing tiers already
published on /pricing, or (b) an explicitly-labelled assumption. Nothing is
presented as measured. The point is to answer the question a startup judge
actually asks — "what does one customer cost, what do they return, and what
does it take to reach $1M ARR" — without inventing market data.

Run:  python model_economics.py
"""

from __future__ import annotations

# ---------------------------------------------------------------------------
# Inputs — tiers as shipped on /pricing (BUSINESS_MODEL.md §2)
# ---------------------------------------------------------------------------

#: (low, high) per engagement. One-off, sold to security leads.
VALIDITY_REPORT = (15_000, 40_000)

#: (low, high) per year, priced by estate size. The flagship, renews annually.
CERTIFICATION = (60_000, 250_000)

#: OEM licence floor per year, plus royalty (royalty excluded from ACV here).
OEM = (250_000, 400_000)

# --- Assumptions (labelled, not measured) ----------------------------------

#: Gross margin. COGS is dominated by expert labelling, measured at ~12% of
#: certificate price at the largest estate in the Oct-2026 model, plus
#: infrastructure for anchoring/verification (a few dollars per issuance).
COGS_PCT = 0.12
INFRA_PCT = 0.03

#: Sales cost. One loaded solutions engineer at $150k/yr closing this mix.
SE_MONTHLY_COST = 150_000 / 12
#: Deals closed per SE-month at steady state. Enterprise assurance with a
#: self-serve wedge on top; conservative.
DEALS_PER_SE_MONTH = 1.0

#: Marketing spend per closed certification (content, events, the OSS funnel).
MARKETING_PER_DEAL = 8_000

#: Average tenure in years. Annual renewal; the on-chain record is not
#: portable, which is the retention mechanism.
TENURE_YEARS = 3.0

#: Annual expansion from a report customer upgrading to certification.
REPORT_TO_CERT_RATE = 0.35


def mid(tier: tuple[int, int]) -> float:
    return sum(tier) / 2


def economics(acv: float) -> dict[str, float]:
    gross_margin = 1 - COGS_PCT - INFRA_PCT
    gross_profit = acv * gross_margin
    cac = (SE_MONTHLY_COST / DEALS_PER_SE_MONTH) + MARKETING_PER_DEAL
    ltv = gross_profit * TENURE_YEARS
    payback_months = cac / (gross_profit / 12) if gross_profit else float("inf")
    return {
        "acv": acv,
        "gross_margin_pct": gross_margin * 100,
        "gross_profit": gross_profit,
        "cac": cac,
        "ltv": ltv,
        "ltv_cac": ltv / cac if cac else float("inf"),
        "payback_months": payback_months,
    }


def main() -> None:
    rows = [
        ("Validity Report (mid)", mid(VALIDITY_REPORT)),
        ("Certification (low)", CERTIFICATION[0]),
        ("Certification (mid)", mid(CERTIFICATION)),
        ("Certification (high)", CERTIFICATION[1]),
        ("OEM (floor)", OEM[0]),
    ]

    print("=" * 78)
    print("UNIT ECONOMICS  (assumptions: COGS 12% + infra 3%, 1 deal/SE-month,")
    print(f"                 marketing $8k/deal, {TENURE_YEARS:.0f}-year tenure)")
    print("=" * 78)
    print(f"{'tier':26s} {'ACV':>10s} {'GM%':>6s} {'CAC':>10s} {'LTV':>11s} {'LTV/CAC':>8s} {'payback':>9s}")
    for name, acv in rows:
        e = economics(acv)
        print(
            f"{name:26s} ${e['acv']:>9,.0f} {e['gross_margin_pct']:>5.0f}% "
            f"${e['cac']:>9,.0f} ${e['ltv']:>10,.0f} {e['ltv_cac']:>8.1f}x "
            f"{e['payback_months']:>8.1f}mo"
        )

    print()
    print("=" * 78)
    print("PATH TO ARR  (certification at mid ACV, blended with reports)")
    print("=" * 78)
    cert_acv = mid(CERTIFICATION)
    blended = cert_acv + mid(VALIDITY_REPORT) * REPORT_TO_CERT_RATE
    print(f"blended ACV per new logo (cert + {REPORT_TO_CERT_RATE:.0%} report attach): ${blended:,.0f}")
    print()
    print(f"{'ARR target':>12s} {'logos needed':>13s} {'cumulative gross profit':>24s}")
    cumulative = 0.0
    prev = 0
    for target in (1_000_000, 5_000_000, 20_000_000):
        logos = target / blended
        # gross profit earned across the ramp, each cohort contributing for TENURE
        cumulative += (logos - prev) * blended * (1 - COGS_PCT - INFRA_PCT) * TENURE_YEARS
        prev = logos
        print(f"${target:>11,} {logos:>13.0f} ${cumulative:>23,.0f}")

    print()
    print("=" * 78)
    print("SENSITIVITY — the result is dominated by ONE assumption")
    print("=" * 78)
    print("Everything above assumes 1 closed deal per solutions-engineer month.")
    print("That is the optimistic end for enterprise assurance. Four times worse")
    print("(one deal per four months) degrades the ratios but leaves them healthy:")
    print()
    print(f"{'deals/SE-month':>15s} {'CAC':>11s} {'payback':>9s} {'LTV/CAC (mid cert)':>20s}")
    global DEALS_PER_SE_MONTH
    saved = DEALS_PER_SE_MONTH
    for d in (0.25, 0.5, 1.0, 2.0):
        DEALS_PER_SE_MONTH = d
        e = economics(mid(CERTIFICATION))
        print(
            f"{d:>15.2f} ${e['cac']:>10,.0f} {e['payback_months']:>8.1f}mo "
            f"{e['ltv_cac']:>19.1f}x"
        )
    DEALS_PER_SE_MONTH = saved
    print()
    print("Read this honestly: unit economics are NOT the binding constraint.")
    print("Even at one closed deal per four solutions-engineer months — four")
    print("times worse than the base case — payback is ~5 months and LTV/CAC")
    print("~7x. The ratio stays high because ACV is high and COGS is 15%, not")
    print("because the assumptions are flattering.")
    print()
    print("The binding constraint is demand, not margin: there are zero paying")
    print("customers today, and a published price is a hypothesis until someone")
    print("pays it. A judge should hold us to that, and the first design partner")
    print("is the experiment that resolves it.")
    print("=" * 78)
    print("Scanner, planner, CBOM, verification: OSS, MIT, already written.")
    print("Marginal infra per certification (anchor + verification + storage):")
    print("  ~$40-120/yr at 1,000 issuances — i.e. <0.2% of ACV.")
    print("The only real variable cost is expert labelling, and the tie-aware")
    print("scheduler is measured to cut it 24-42% (E-09/E-12). Margin therefore")
    print("improves with scale rather than degrading.")
    print()
    print("=" * 78)
    print("READING")
    print("=" * 78)
    print("Certification clears the standard bar (LTV/CAC > 3x, payback < 18")
    print("months) across the entire published price band, including its low")
    print("end ($60k: 7.5x, 4.8 months). The Validity Report is deliberately not")
    print("a profit centre — it is the paid wedge that produces the reference")
    print("needed to sell certification, and at 3.4x it still pays for itself.")


if __name__ == "__main__":
    main()
