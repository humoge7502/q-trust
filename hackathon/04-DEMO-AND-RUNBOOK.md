# Stage demo script & 24-hour runbook

---

# Part 1 — The 5-minute demo

## Setup (do this before you're called, not while you're being watched)

```bash
cd q-trust/hackathon/demo
pip install -e ../../inspector -e ../../sdk   # two separate installs; pip rejects a bare path+extras
python build_estate.py          # regenerate the estate (fresh certs, fresh dates)
python run_demo.py --open       # warm run — verify it works, leave browser open
```

**On the laptop, before you present:**

- [ ] Terminal font size **20pt minimum**. If the back row can't read it, the demo didn't happen.
- [ ] Terminal window **full screen**, prompt cleared, scrollback clean.
- [ ] `out/evidence.html` already open in a browser tab, scrolled to top.
- [ ] **Wifi off.** Prove the point: this demo has no network dependency.
- [ ] A second terminal tab with `python -m qtrust.bundle out/bundle.json` ready to run.
- [ ] The repo open on GitHub in a third tab (for the "show me the code" moment).

**Fallback if the laptop dies:** the run is on video. Do not debug on stage —
switch to the video, keep narrating, offer to re-run after.

---

## The run, second by second

### 0:00 — Frame it (30s, no screen)

> "Every bank in this room is running cryptography a quantum computer will break.
> NIST says RSA signatures are disallowed by 2030. CNSA 2.0 binds acquisitions
> from January. And none of these organisations can prove what they're running
> today.
>
> You can't migrate what you can't see, and you can't prove what you can't verify.
> We do both. Watch."

### 0:30 — Run it (10s)

```bash
python run_demo.py
```

Say nothing while it runs. Let the output land. **Resist narrating the spinner.**

### 0:40 — ① Discover (20s)

> "Twenty cryptographic assets. Eight certificates, eight private keys, four
> source-level usages. All real — these are actual X.509 certificates with actual
> keys, parsed from DER. Nothing here is a fixture."

### 1:00 — ② Score (45s) ← **the intellectual core**

Point at the priority column.

> "Now here's the interesting part. Every asymmetric algorithm is completely
> broken by Shor's algorithm — RSA-2048, RSA-4096, Ed25519, all of them. So
> exposure scores saturate at a hundred and can't rank anything. That's true and
> it's useless.
>
> So we score *migration priority* separately: exposure, discounted by how much
> runway the key still has, weighted by blast radius — an unencrypted private key
> on disk is a total compromise, a source reference is a code change — and by how
> much data sits behind it.
>
> Look: the legacy RSA-1024 private key is 100. The RSA-4096 certificate is 75.
> Both are equally quantum-broken. Only one of them is on fire."

> **This is the moment that separates you from every other scanner demo.**
> Do not rush it.

### 1:45 — ③ Comply (20s)

> "Thirteen compliance frameworks. NIST 800-131A at 61%, CNSA 2.0 at zero — and zero is honest,
> because nothing here is ML-KEM or ML-DSA yet."

### 2:05 — ④ Plan (25s)

> "Five assets in the emergency phase, six engineer-days. Thirteen in quick wins,
> seventeen days. Thirty-three thousand dollars to be done. That's a number a
> CISO can put in front of a board — not a backlog."

### 2:30 — ⑤ Attest (25s)

> "Twenty-one evidence records. Each hashed, committed to a Merkle root, signed
> with Ed25519. This bundle is self-contained — the evidence travels inside it."

### 2:55 — ⑥ Verify (40s) ← **the differentiator**

> "And here's what nobody else in this room can do. We verify it without
> trusting us. Structure, digest, Merkle commitment, signature, validity window.
> Five checks, all pass, offline, no API call, no account."

Then, in the second terminal:

```bash
python -m qtrust.bundle out/bundle.json
```

> "Same result from the command line, with no Q-Trust code in the trust path
> beyond the public key."

### 3:35 — ⑦ Tamper (30s) ← **the closer**

> "Now the part that makes it real. We change one field — one asset's exposure
> score — after signing."

Show the `valid = False` line.

> "Rejected. Digest mismatch. The seal isn't decorative — it's the only thing
> that makes the claim checkable. A PDF can't do that. A database row can't do
> that."

### If a judge asks to see revocation (30s, optional)

Revocation is the one claim most likely to be probed, because a signed report
that can never be withdrawn is worse than a PDF. Answer in two parts, and keep
them separate:

> "Offline, the passport carries its own revocation status inside the signed
> body — flip it and verification fails closed, exactly like the tamper test."

> "On-chain, the `RevocationAnchor` registry is deployed on Base Sepolia
> (`0x2bb1…974f`). An issuer publishes a signed Merkle root of revoked
> attestations; updating it is an on-chain transaction, so it costs gas and
> cannot be done offline in front of you. That is the point — once a root is
> published, re-publishing a root that *un*-revokes it is a visible, dated
> transaction on Basescan, not a silent database edit."

Do **not** claim the on-chain revocation path was exercised live unless it was.
If pushed, open the registry on Basescan: the deployed code and the current
revocation roots are public on-chain values, which is the evidence that matters
— but check the page before you promise what it shows.

### If a judge asks "can a contract actually read it?" (30s, needs wifi)

Run `python prove_composability.py`. It calls `assetCount()` and the gate read
`verifyAsset(assetId)` on the live `AssetRegistry` with public RPC calldata —
the same bytes a Solidity consumer would emit.

> "Four assets anchored, and every one returns exists and active. That is the
> exact condition a lending contract would require before it extends credit.
> No backend, no key, no permission from us."

If wifi is down, do not fake it: show the recorded output or say the read is
in `demo/prove_composability.py`, and let the offline floor stand.

### 4:05 — Open the certificate (30s)

Switch to the browser tab with `evidence.html`.

> "This is what the auditor receives. Every asset, its priority, the compliance
> posture, the migration sequence, the Merkle root, the signature, and the
> tamper evidence. One HTML file, no dependencies, works offline, in ten years."

### 4:35 — Close (25s)

> "The migration is mandatory and the deadline is fixed. Right now only
> organisations that can afford Big Four consulting can execute it. We made the
> inventory free, the ranking honest, and the proof checkable by anyone.
>
> Thank you."

**Stop. Do not add a slide. Do not add a caveat. Let them ask.**

---

## Failure modes and what to do

| If this happens | Do this |
|---|---|
| Demo errors on stage | Don't debug. "Let me show you the recorded run" → play video. Offer to re-run after. |
| Output scrolls past too fast | Have a pre-run terminal open showing the finished state; scroll up slowly instead of re-running. |
| A judge asks "did you build this?" mid-demo | Stop, answer it directly (see `03-JUDGE-QA.md`), then resume. Dodging it poisons the rest. |
| Someone asks for a number you don't have | "We haven't measured that." Then say what you *have* measured. |
| Time is cut to 2 minutes | Run it, say the priority sentence, do the tamper test, close. Drop everything else. |

---

# Part 2 — The 24-hour runbook

Round 2 is 24 hours on campus, then a pitch. Time is the scarce resource, not code.

## Decide the delta *before* you arrive

Write one sentence: *"The thing we build in these 24 hours is ______."*

It must be:

- **Demoable in under 60 seconds** on the projector
- **Not scaffolding** — the scaffolding already exists
- **Defensible** when a judge asks what you did today

Good deltas: the priority-ranking engine with a visual explorer; a live
Base-Sepolia write you can point at on Basescan; a `qFactor` consumer contract;
a real customer estate scanned end-to-end.

Bad deltas: "refactor the backend", "more tests", "polish the UI".

## Hour-by-hour

| Hours | Do | Rule |
|---|---|---|
| **0–1** | Lock the delta. Write it on a whiteboard. Everyone agrees on the one demo path. | No code yet. Disagreement here costs six hours later. |
| **1–2** | **Build the demo path end to end, badly.** Ugly, hardcoded, whatever — it must run start to finish. | A working ugly path beats a beautiful broken one. |
| **2–8** | Make it correct. Real data, real signatures, real failure cases. | Commit every hour. Sleep is a later problem. |
| **8–10** | **Freeze the demo.** Record it. | After this, no changes to the demo path. Ever. |
| **10–12** | Pitch deck. 11 slides, from `02-PITCH-DECK.md`. | The deck is written; you're cutting, not creating. |
| **12–14** | Rehearse the 5 minutes **four times**, out loud, timed. | If it runs over 5:00, cut a slide. |
| **14–18** | Buffer. Something will break. This is where it gets fixed. | Do not add features. |
| **18–20** | Sleep in shifts. At least one person sleeps. | A tired presenter loses to a rested one. |
| **20–23** | Final rehearsal. Charge everything. Print the Q&A doc. | |
| **23–24** | Present. | |

## The three things that lose hackathons

1. **Changing the demo after freezing it.** The demo that worked at hour 10 is
   the demo you show. No exceptions.
2. **A pitch that describes the architecture instead of the problem.** Judges
   don't score your module diagram. They score whether you understand who hurts.
3. **Not answering the "did you build this" question head-on.** Prepare it.

## What to have open on the laptop at all times

1. Terminal, demo directory, `run_demo.py` ready
2. `out/evidence.html` in a browser
3. GitHub repo, `hackathon/` folder visible
4. The pitch deck, in presenter mode
5. `03-JUDGE-QA.md`, on a second screen or printed
