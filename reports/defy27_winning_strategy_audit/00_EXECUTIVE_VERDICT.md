# DeFy'27 Audit — 00 Executive Verdict

**Verdict: PROMISING BUT MAJOR GAPS.**

Q-Trust is a real, working system — not a mockup. The core loop
(scan → score → evidence → on-chain attest → public verify →
certify) executes end-to-end in code with strong tests and one dated
full-stack runtime record (2026-10-21, audit:live 146/146). Mission 3
removed the false-ML-lineage claims and designated a defensible
canonical evaluation. Its honesty infrastructure (research page that
admits where models lose, "What is NOT proven" certifier disclaimer,
failure-state design on /v) is genuinely top-decile for hackathon
work and is a judging asset under DeFy'27's credibility-sensitive
criteria.

It is not yet a winning candidate because the *demonstrable*
differentiator is incomplete where it matters most:

1. **The commit-bound assessment does not exist as one object.**
   Repo, commit SHA, engine/config/model identity, evidence root and
   assessment ID live in separate records; nothing atomically binds
   them, no `supersedes` pointer exists, and the repo-scan result
   carries the ref string, not the resolved commit SHA. The winning
   story ("this exact commit, scanned by this exact engine, anchored
   publicly") is ~80% built and 0% demoable as a single artifact.
2. **Public verification runs through Q-Trust's own services.** A
   judge cannot yet verify a claim without trusting Q-Trust's
   backend — the exact trust assumption the product exists to remove.
   (Fix is cheap: the repo already contains an EAS schema-registration
   script; recommended Option A+B-lite in `07_`.)
3. **The live demo path is one laptop.** Production scanning depends
   on Docker + Cloudflare quick tunnels on the author's machine
   (`deploy/STATUS.md:12-14`); Vercel is owner-paused. At the venue,
   this is the single most likely failure.
4. **One real integrity defect remains**: the Python detector's hash
   fallback emits unlabeled `method="ml"` findings (`code_detector.py:685,909`)
   — offline-only today, but it contradicts the project's own honesty
   standard and would be fatal if wired live during the hack.
5. **Entry risk**: official rules require a 4–6 member team registered
   on Unstop; the brief's Round-1 deadline and TRK-02 track were not
   found on official pages (NOT VERIFIED). Eligibility mechanics, not
   engineering, may be the nearest hard blocker.

None of these require new science. The critical path to a credible
top-6 demo is small and specific (see `12_`): bind the assessment
manifest (+resolved SHA +engine identity +supersedes), mirror to EAS
for public verification, label the hash fallback, de-laptop the demo
path (or pre-record honestly with live verify), and confirm
registration/deadline/track with organisers this week.

**Scores (internal weights, §12): current 54/100 → after realistic
pre-hack work ~71/100 → after ambitious-but-feasible roadmap ~80/100.**
Official criteria have no published weights; these are our strict
internal estimates, not DeFy numbers.

Round-1 recommendation: **submit** — the idea is differentiated and
honest, but frame it around the *verifiability layer* (commit-bound,
multi-engine, publicly checkable), never around the ML score, and
commit only to the Stage-B build list in `12_`.
