# DeFy'27 Audit — 02 Official Competition Requirements

Sources fetched 2026-12-12: Devpost homepage HTML (136,535 B, saved to
`evidence/devpost-homepage.html`; `/rules` returned 403 to the fetcher
but the homepage carries the rules summary), DAO Community site
(`evidence/dao-community-site.html`), Unstop listing (HTTP 200).
Text quotes are verbatim from those pages.

## Verified facts

| # | Fact | Official evidence |
|---|---|---|
| F-1 | Event: DeFy'27, 24-hour Web3 & Blockchain Hackathon, VIT Chennai (M.G. Auditorium) | Devpost: "Event Date: 9–10 January 2027, Venue: M.G. Auditorium, VIT Chennai" |
| F-2 | 4th edition, DAO Community + Business Innovation Club (BIC) | Devpost About |
| F-3 | Format: online ideation round (Dec 2026) → top 30 teams to offline 24h build (9–10 Jan) → top 6 present to judges | Devpost |
| F-4 | Team size **4–6 members** (REQUIRED) | Devpost "Team required: 4 to 6 members" |
| F-5 | Eligibility: above legal age of majority; all countries excl. standard exceptions | Devpost |
| F-6 | Registration via **Unstop** (`unstop.com/hackathons/defy27-...-1806122`) | Devpost "register through Unstop"; listing HTTP 200 |
| F-7 | Round-1 submission = idea description + problem statement + proposed solution/approach | Devpost "What to Submit" |
| F-8 | Prizes: ₹100,000 cash pool (2 winners, ₹50k cash component stated), + ElevenLabs (Overall ₹/$297pp Pro; Best ElevenLabs project $897pp Scale), + Adaption ($1,000 credits etc.) | Devpost prize blocks |
| F-9 | Judging criteria (5, **no weights published**): Innovation & Originality; Technical Complexity (incl. "effective use of Web3 and blockchain technologies"); Feasibility; Real-World Impact; Scalability & Sustainability | Devpost Judging Criteria |
| F-10 | Judges: "Will be revealed soon" (unnamed at fetch time) | Devpost |

## NOT VERIFIED / absent from official pages fetched

- **Exact Round-1 deadline** (date/time/timezone): page says only
  "December 2026" + "Submissions open soon". The mission brief's
  "15 Dec 2026, 11:59 PM IST" is **NOT VERIFIED** officially — treat
  as planning assumption until Unstop/organisers confirm. (OD-2)
- **Named tracks**: no track list found on Devpost page (grep `track`
  = 0 substantive hits). The brief's "TRK-02 Public Goods (FROZEN)"
  could not be confirmed from these pages — it may live in Unstop
  form fields or organiser comms. **Do not change the track** per
  brief, but its official existence is NOT VERIFIED here.
- Numeric judging weights: none published (brief's §12 weights are
  internal-only and are labeled as such).
- Web3 mandate specifics: "effective use of Web3 and blockchain
  technologies" is a *criteria* line, not a stated hard requirement
  or tech list. No required-chain/library found.
- Sponsor build-with requirements: ElevenLabs/Adaption appear as
  **prize** sponsors; no mandatory-integration or bounty terms found.
- IP terms, prohibited activities: not on fetched pages ("View full
  rules" → /rules 403 to fetcher). NOT VERIFIED.

## Inconsistencies flagged

1. Brief assumes a published Round-1 deadline + TRK-02 track; official
   pages show neither yet. Submission planning must not rely on the
   brief's date until confirmed (OD-2).
2. "Top 30 advance" + "team 4–6": a solo/small founding team cannot
   validly enter without recruiting — feasibility risk for the owner
   timeline (OD-3).

## Requirements matrix (summary; full strategy in 13_)

| Requirement | Status | Gap | Action | Priority |
|---|---|---|---|---|
| Register team 4–6 on Unstop | Unknown (owner) | team formation | OD-3 | P0 |
| Round-1 idea submission (problem/solution/approach) | Not started in audit scope | text + differentiation | §13 draft | P0 |
| Confirm deadline/track officially | NOT VERIFIED | organiser confirmation | OD-2 | P0 |
| Web3 depth (judged) | partial (contracts exist; attestation story thin) | commit-bound passport demo | roadmap Stage B | P0 |
| 24h buildable scope | needs scoping | cut list | §14 plan | P1 |
