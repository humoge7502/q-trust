# DeFy'27 Audit — 11 Strict Judge Scorecard

Internal weights per brief §12 (NOT official — Devpost publishes 5
criteria, no weights). Official mapping: Innovation→Technical
Complexity/Feasibility/Impact/Sustainability align closely.
Scoring rule: implementation credit only for verified execution.

## Current Q-Trust — 54/100

| Dimension (weight) | Score | Evidence | Judge objection | Required improvement |
|---|---:|---|---|---|
| Novelty & differentiation (20) | 10 | Verifiability combo unoccupied (N-001…N-005) but core artifact unbuilt | "Scorecard but on-chain?" | R-1+R-2 demoable binding |
| Technical depth (15) | 11 | 11 UUPS + timelock + EIP-712 + evidence chain + honest ML eval | "Your own verifier proves your own claims" | R-2 EAS mirror |
| Real-world impact (15) | 7 | Maintainer/grant pain plausible; zero external passports | "Who uses this?" | R-6 seeded OSS passports |
| Feasibility (10) | 7 | Everything demoable exists except laptop path | "Will it run at the venue?" | R-8 hosted/off-laptop path |
| Demo quality (15) | 7 | Strong screens; wallet/key/tunnel friction on path | "First CTA dead-ends" | R-7 wallet-free path + progress |
| Public Goods alignment (10) | 8 | Free verify/schema/datasets; no token | "Free until you host it?" | Standalone verifier (R-9) |
| Sustainability (10) | 3 | No paid tier built; laptop infra | "Dies after the hackathon?" | `09_` model + hosted svc |
| Scientific/security credibility (5) | 4 | Canonical eval honest; **hash-fallback defect**; T-1/T-2/T-4 | "ML findings from a hash?" | R-3 label fix; R-4 budget fix |

## After realistic pre-hack work (Stage B) — ~71/100

+Novelty 15 (bound manifest live), +Technical 13 (EAS public verify),
+Feasibility 9 (off-laptop demo path), +Demo 12, +Credibility 5
(R-3/R-4 done), +Impact 9 (3 seeded passports). Sustainability stays
low until hosted tier exists.

## After ambitious-but-feasible roadmap — ~80/100

Adds: multi-engine SARIF bundle (+Novelty/Technical), revocation/
supersession UI + minimal DAO-grant view (+Demo/Impact), standalone
verifier CLI (+Public Goods), hosted private-scan tier (+Sustainability).
Ceiling drivers beyond 80 require adoption evidence no 24h build can fake.

Confidence: MEDIUM — criteria official, weights ours; scores move ±5
with judge composition. The *ranking* (fix R-1/R-2/R-8 first) is
robust to weight perturbation: those three items feed 55 points.
