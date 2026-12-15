# Round 2 — the 24-hour build plan

**Event:** 24-hour onsite sprint, VIT Chennai, 9–10 January 2027.
**Constraint that decides everything:** Round 2 must build what Round 1 proposed.
 So the three deliverables below are already named in the Round 1 submission.
If you win a slot and build something else, you are exposed.

This document is also the answer to the question every judge asks:
**"What did you actually build here?"** You do not dodge it. You name the delta.

---

## The 24-hour delta — say this out loud

> "Q-Trust existed before this weekend. What we are building in these 24 hours
> is three things: a public verifier that reads the live registries directly
> from Base Sepolia with no backend in the path — including the exact
> verifyAsset gate read a consumer contract makes; a green dependency audit
> after migrating the wallet stack; and a remediation classifier fine-tuned on
> the Adaption credits this event gave us. Those are the new commits in this
> room."

That is honest, specific, and verifiable. Every one of the three has a
definition of done below.

---

## Scope — three commits, not twelve

### A. Trustless public verification (primary)

**Problem it solves:** today `/v/[id]` exists but the verification story still
leans on an API. A regulator should be able to verify an attestation with only
a browser and an RPC endpoint — no Q-Trust server, no account, no key.

**Build:** a client-side verifier that takes an attestation ID, reads the
registry directly via `eth_call`, rebuilds the Merkle root from the published
bundle, checks the Ed25519 signature offline, and renders pass/fail per check.

**Definition of done:** with the backend stopped, a fresh browser verifies a
real on-chain attestation and shows five green checks. Tamper one leaf → one
red check. Screen-record it.

**Contract-side half (the Web3 answer):** call `verifyAsset(assetId)` on the
live `AssetRegistry` — the exact `(exists, active, orgDid)` condition a
lending or listing contract enforces — for a real anchored asset and show it
holding on-chain. All four assets anchored today return `exists=true,
active=true` (verified 2026-12-14 via a public RPC). One `eth_call`, no
backend, no key. This turns the composability claim in answer 4 from a
diagram into a live read a judge can repeat.

**Evidence already available:** `demo/prove_composability.py` proves the read
path; `demo/run_demo.py` proves the offline verify and tamper path. Join them.

### B. Green dependency audit (technical-rigor signal)

**Problem it solves:** `ci.yml` is currently **red** — 19 high advisories, all
in the wagmi 2 → WalletConnect/Reown/MetaMask chain. Red CI is the first thing
a technical judge sees if they open the repo.

**Build:** migrate to `wagmi@3.7.12` + the matching RainbowKit major, run the
full build and the a11y/Playwright suite, confirm `npm audit --audit-level=high`
passes in both frontend and backend.

**Definition of done:** `ci.yml` green on a fresh push, with the audit step
still at `high`. **Do not lower the threshold** — that hides the problem
instead of fixing it.

**Risk:** highest of the three. Time-box it to four hours; if it fails, revert
and say so. A green demo beats a half-migrated wallet stack.

### C. Adaption remediation classifier (sponsor track + ML story)

**Problem it solves:** the current detector is plateauing on regex-derived
labels. The project's own scorecard says so. Adaption provides 1,250 free
fine-tuning credits — use them on the real gap, not a demo.

**Build:** fine-tune a PQC *remediation* classifier (vulnerable crypto usage →
recommended replacement) and expose it behind the inspector's existing
recommendation path. Keep the regex/baseline result as the comparison row.

**Definition of done:** a side-by-side table on one slide — baseline vs
fine-tuned on a held-out set — with the sample count stated. If it does not
beat the baseline, publish that. The project's credibility comes from doing
this with the retraction, not from hiding it.

**Note:** this requires the Adaption signup and credits to be claimed **before**
the event. That is a Round 1 checklist item, not something to discover onsite.

---

## Optional — only if A, B and C are done by hour 20

**ElevenLabs Auditor Briefing.** `demo/narrate.py` already turns a signed
bundle into a spoken briefing from a local voice backend. Swap in the
ElevenLabs API (3 months Scale/Pro per member) and wire it to the frontend's
"Executive PQC Risk Briefing" button. This is a two-hour integration and a
memorable three-minute pitch, but it is a prize, not the project.

**Do not attempt onsite:** CSP nonce migration (2 days), 84.8 MB video
offload (needs a hosting decision), storage-layout baseline (needs Foundry),
issue #154's intermittent invariant (needs a deterministic reproducer).
Those are documented in `08-GAP-VERIFICATION.md` as known residuals. Naming
them is stronger than half-fixing them at 4 a.m.

---

## Hour-by-hour

| Hour | Work | Exit condition |
|---|---|---|
| 00–01 | Lock scope, create three branches, confirm partner signups | All three deliverables on the whiteboard |
| 01–05 | A — trustless verifier | Backend stopped, verification passes |
| 05–09 | B — wallet migration | Build green, audit green, or reverted with a stated reason |
| 09–13 | C — Adaption fine-tune | Baseline vs fine-tuned table exists |
| 13–16 | Optional ElevenLabs, or hardening if C ran long | One slide, one working path |
| 16–20 | Full demo dry run 5×, screenshots, fixes | Zero failures in five consecutive runs |
| 20–24 | Pitch rehearsal, Q&A drill, sleep if possible | Every member can answer "what did you build here?" |

---

## What Round 1 must say for this to be legal

The submission (`01-ROUND1-SUBMISSION.md`) names these as the onsite scope in
the track-fit and business answers. If you edit those answers, keep the three
items intact. Judges compare the proposal to the build.

One sentence belongs in the pitch too:

> "Our onsite delta is a verifier with no backend in the path, a green audit,
> and a model trained on the credits this event gave us — all three committed
> in this room."

---

## What is already built, so you do not overclaim it

Three layers landed **before** the event (see `10-PQC-AND-PASSPORT.md`):

- `qtrust pqc` — real FIPS 203/204/205 operations, measured and spec-checked.
- `qtrust passport` — signed, self-verifying Quantum Readiness Passport.
- `qtrust explain` — provider-agnostic migration narration with an offline fallback.

Say these are pre-existing when asked. Two consequences, both good:

1. **Item C gets smaller.** The integration seam for a remediation model already
   exists (`explain.py` already speaks OpenAI-compatible `/chat/completions`), so
   the onsite work is the fine-tune and the side-by-side evaluation table — not
   plumbing. Do not spend the 24 hours rebuilding the client.
2. **The demo has a floor.** If the Adaption credits or venue wifi fail, the
   deterministic path still produces a real brief, and `run_pqc.py` still exits 0
   on a machine with no network.

Do **not** present these as built onsite. The credibility of the whole pitch
rests on the delta being exactly three things.
