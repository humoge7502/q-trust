# DeFy'27 — this file is retired

**Do not submit this file.** It was the first draft of the Round 1 answers and it
has drifted from the code. The canonical submission is
[`hackathon/01-ROUND1-SUBMISSION.md`](hackathon/01-ROUND1-SUBMISSION.md), which was
re-verified claim by claim on 2026-12-11 and carries the frozen track decision.

What was wrong here, so nobody reconstructs it from memory or from an old link:

| Claim in the old draft | What is actually true |
|---|---|
| CycloneDX **1.6** CBOM | `1.7` — `specVersion: "1.7"` in `inspector/qtrust_inspector/cyclonedx.py` |
| Demo script routes to `/passport`, `/pqc-lab`, `/ledger` as live | Those pages are merged to `main` but **404 on the deployed site** until it is rebuilt; call them "in this repository" |
| "Pick whichever track fits" | **TRK-02 Public Goods is frozen.** The rules lock the track for Round 2 |
| Model F1 quoted without the leakage history | `0.9205` on the repo-disjoint split; the retired checkpoint's `0.9395` was inflated by 87.6 % path overlap |

Everything a judge should see — the five answers, the verified-claims table, the
shorter cuts, the Round 2 delta, and the judge Q&A — lives in `hackathon/`.
Start at [`hackathon/README.md`](hackathon/README.md).
