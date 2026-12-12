# Q-Trust founder operating system

Everything needed to run the 90 days from 12 December 2026 to 12 March 2027.
This is an operating plan synthesised from two simulated-advisor reviews
(`Q-Trust-Startup-Verdict.md`, `hackathon/Q-Trust-Council-Verdict.md`); their
scores are decision inputs, not endorsements or demand evidence.

| File | Use |
|---|---|
| `90-DAY-PLAN.md` | Phases, gates, decision rules, weekly review, first 72 hours |
| `dashboard.html` | Live tracker: 11 engineering items, KPIs, phases, gate status. Saves to browser storage |
| `OFFER-VALIDITY-REPORT.md` | The $15,000 one-page offer to send |
| `PROSPECTS.csv` | 20-slot pipeline: segment allocation, buyer role, stage |
| `PUBLISHING-CALENDAR.md` | 12 weekly artifacts and the evidence each needs |
| `KPI-TRACKER.md` | Targets, actuals, weekly log |

Engineering checks that support Phase 1:

```bash
node scripts/verify_live_routes.mjs https://<deployment>   # all public routes, status + content marker
bash scripts/clean_clone_check.sh <path-to-git-checkout>   # fresh-clone demo reproducibility
```

## The three outcomes

1. A working, independently reproducible product.
2. One paid Validity Report pilot signed, delivery started.
3. A repeatable open-core adoption and acquisition process.

## Non-negotiables

- No claim without a reproducible artifact behind it.
- No certification where evidence is incomplete.
- No revenue projected from unvalidated prices.
- No week without a buyer conversation.

Open `dashboard.html` in a browser to start. Nothing is sent anywhere; state
lives in `localStorage` under `qtrust-founder-os-v1`.
