# DeFy'27 Audit — 14 24-Hour Hackathon Execution Plan

Assumes Stage B done (R-1/R-2/R-3/R-8 pre-built). If Stage B slips,
this plan degrades to: existing contracts + pre-recorded scan,
live EAS verify only — still demoable, honestly labeled.

## Hour blocks (team 4–6 splits by skill)

| Block | Work | Owner skill |
|---|---|---|
| H0–2 | Freeze scope; venue network test (wifi/VPN/hotspot); demo repo pinned; keys/config checklist; tunnels-off rehearsal | all |
| H2–6 | R-5 UI: revocation/supersession history + freshness states; R-7 progress phases | frontend |
| H6–10 | R-10 multi-engine (Semgrep SARIF into bundle) if slack; else hardening + tests | backend |
| H10–14 | End-to-end rehearsals ×2 with failure drills (scanner down → labeled backup; chain slow → queued state) | all |
| H14–18 | Pitch build: demo script, slides from `10_` story, judge Q&A sheet (registers/judge_qa.md) | product |
| H18–22 | Buffer: fix what rehearsals broke; seed final demo passports | backend |
| H22–24 | Final rehearsal ×1 full run timed ≤6 min; freeze; submit artifacts | all |

## Demo runbook (the 6-minute path)

1. Problem hook (Scorecard disclaimer slide). 2. Live repo submit
(pinned SHA shown). 3. Live scan (per-phase progress; engine chips).
4. Finding drill-down (evidence drawer). 5. Attest (gasless) →
EAS mirror link opened immediately. 6. /v verify (freshness +
revoked=false states). 7. Fix commit → rescan → supersede; history
timeline shows both. 8. Close: "verify it yourself" URL + schema.

Failures → response: scanner down = pre-recorded segment *introduced
as recording*, steps 5–7 still live (chain reads are robust);
wallet absent = demo-mode path (R-7); chain congested = show queued
state honestly, cut to easscan of earlier attestation.

## Rules of engagement

No new features after H14. No ML-headline claims. Every number on a
slide traceable to `17_EVIDENCE_REGISTER.md`. Track stays TRK-02.
Demo machine is not the production path (R-8) — if R-8 failed,
present the limitation plainly rather than hiding the laptop.
