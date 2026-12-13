# DeFy'27 Audit — 16 Open Blockers & Owner Decisions

## Blockers (external/authority-gated; audit changed none of them)

| ID | Blocker | Evidence | Unblock action | Owner? |
|---|---|---|---|---|
| B-1 | Vercel deployment paused | M3: 503 `DEPLOYMENT_PAUSED`; this audit: connection failure on recheck | Unpause in dashboard (O-1 from M3) | OWNER |
| B-2 | Live demo compute = laptop + quick tunnels | `deploy/STATUS.md:12-14` | R-8 hosted scanner | owner-approved work |
| B-3 | HF Space live inference never exercised | M3 Phase 4 (harness-bound); A4 code-read clean | 2-min manual check (O-2) | OWNER |
| B-4 | Docker daemon down locally | rechecked this audit | start daemon / CI-only builds | owner machine |
| B-5 | Official deadline + TRK-02 track unverified on fetched pages | `02_` F-list gaps | confirm via Unstop/organisers (OD-2) | OWNER |
| B-6 | Team 4–6 requirement | Devpost F-4 | recruit/register (OD-3) | OWNER |

## Owner decisions

| ID | Decision | Options | Recommendation |
|---|---|---|---|
| OD-1 | Land closed PR #187's unique content (M2 package 00–18 + handover) onto main? | land / leave on branch / delete branch | Land via fresh PR from `0422cb4` cherry-pick — historical evidence shouldn't live only on a closed PR; zero code risk |
| OD-2 | Confirm Round-1 deadline + track officially | ask organisers / trust brief | Ask this week; brief date (15 Dec 23:59 IST) is planning assumption only |
| OD-3 | Team formation to 4–6 | recruit / enter smaller via organiser exception | Recruit; rules say team required |
| OD-4 | Base-model license sentence (M3 O-5) | cite CodeSearchNet terms / restrict redistribution / seek upstream clarification | Cite + caveat on cards; fix Space Apache/MIT mismatch either way |
| OD-5 | v1 duplicate safetensors canonical copy (M3 O-4) | root canonical, delete nested | Root canonical (loaders resolve root) |
| OD-6 | Whitepaper "production-ready" wording (M3 O-6/C-9) | qualify / keep | Qualify before any judge-facing sharing |
| OD-7 | Approve Stage-B build list (R-1…R-4, R-8) as next implementation mission | approve / trim | Approve; this audit was read-only by design |
| OD-8 | Merge strategy | merge #188 already done ✓; future PRs owner-only | keep |

Nothing here requires secrets in chat. B-1/B-3 are dashboard/browser
actions only.
