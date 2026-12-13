# Mission 4.1 — Judge UX & Demonstration (Phase 9/12)

## Journey verification (wallet-free read path)

1. **Landing** — VerifyBox above the fold; "Open verification — no wallet
   needed to verify" (M4 hero copy, unchanged, suite-green).
2. **Scan** — `/scanner` snippet path honestly labeled ("Pattern engine ·
   no ML model loaded"); repo scan returns resolved `commitSha` + bound
   manifest (M4 wiring, tests green).
3. **Findings/evidence** — multi-engine merged evidence with per-engine
   provenance (§08 live run is the demo-grade artifact).
4. **Manifest** — deterministic, inspectable; digest recomputable offline.
5. **Attestation** — anchor-ready; live step owner-gated (§05 template).
6. **Independent verification** — standalone CLI package (§06): VALID →
   tamper → rejected, no backend involved. This is the demo's climax.
7. **Lifecycle** — REVOKED_UNCHECKED/EXPIRED states in words (M4 Phase 6);
   CLI revoked fixture demonstrates REVOKED end-to-end offline.
8. **Passport** — lifecycle-aware status display (M4).

## Six-minute script (rehearsed order, all artifacts exist)

| Time | Beat | Artifact shown |
| --- | --- | --- |
| 0:00 | Problem: a badge can't prove *this revision* was assessed | Hero |
| 0:40 | Immutable identity: resolve ref → SHA | repo-scan response |
| 1:20 | Real assessment: two engines, same tree | `multi_engine=true` merge (§08) |
| 2:15 | Manifest + digest | sample manifest (§06 package) |
| 3:00 | Public attestation | Sepolia (owner-live) or readiness template (§05) — labeled honestly |
| 3:45 | Independent verification + tamper rejection | CLI VALID → INCOMPLETE (§06) |
| 4:50 | Lifecycle: revoked fixture | CLI REVOKED |
| 5:30 | Public Goods close | runbook + open verifier |

Fallback if network dies mid-demo: the §06 CLI fixtures run fully offline;
the recording (if made) must be labeled as a recording — never presented
as live. Evidence captured this session from the RUNNING demo containers:
homepage HTML (149,434 B, saved as `evidence/homepage-container.html`)
contains "Make trust" + "no wallet needed to verify"; /scanner, /certify,
/passport all HTTP 200 through the container frontend. Pixel screenshots
remain a nice-to-have (no live preview server attached this session) —
declared gap, mitigated by served-HTML evidence + 339 component tests.

## UX honesty rules (unchanged, re-verified)

Seeded demo data labeled seeded; unavailable engines listed, never hidden;
no fake metrics; lifecycle states in words; wallet only for writes.
