# DeFy'27 — hackathon kit

Everything needed to enter **DeFy'27** (24-hour Web3 hackathon, VIT Chennai, 9–10 Jan 2027)
and to win the room when you get there.

**Track:** TRK-02 Public Goods — **frozen 2026-12-12**; the DeFy'27 rules lock the track for Round 2
**One line:** *Certificate Transparency for the post-quantum transition.*

---

## The files

| File | What it is | When you need it |
|---|---|---|
| [`01-ROUND1-SUBMISSION.md`](01-ROUND1-SUBMISSION.md) | Copy-paste answers to the five Unstop questions, the entry checklist, and a re-verified claims table | **Now.** Unstop closes 24 Dec 2026, 23:59 IST (extended) — submit by 22 Dec; every member must also check in at checkin.daocommunity.in |
| [`02-PITCH-DECK.md`](02-PITCH-DECK.md) | Slide-by-slide copy and speaker notes for the 5-minute pitch | Before the event |
| [`Q-Trust-DeFy27-Pitch.pptx`](Q-Trust-DeFy27-Pitch.pptx) | The rendered 13-slide deck | At the event |
| [`03-JUDGE-QA.md`](03-JUDGE-QA.md) | The hostile questions, with honest answers — including the one that decides the round | Read twice before you present |
| [`04-DEMO-AND-RUNBOOK.md`](04-DEMO-AND-RUNBOOK.md) | Second-by-second stage script and the hour-by-hour plan for the 24 hours | Night before, and during |
| [`05-RUBRIC-AUDIT.md`](05-RUBRIC-AUDIT.md) | The five published criteria scored against evidence, with the weak ones named | Before you finalise answers |
| [`06-UNIT-ECONOMICS.md`](06-UNIT-ECONOMICS.md) | Business model in numbers — ACV, margin, CAC payback, path to $1M ARR | Round 2 pitch |
| [`07-SPONSOR-PLAYS.md`](07-SPONSOR-PLAYS.md) | Two sponsor prizes and how to claim them honestly | After submitting |
| [`08-GAP-VERIFICATION.md`](08-GAP-VERIFICATION.md) | Every claim in an external gap assessment checked against the code and chain — what is true, stale, or wrong | Before you repeat any of those claims |
| [`09-ROUND2-SCOPE.md`](09-ROUND2-SCOPE.md) | The three-item 24-hour delta, hour by hour — also the answer to "what did you build here?" | Now, and at the event |
| [`10-PQC-AND-PASSPORT.md`](10-PQC-AND-PASSPORT.md) | The PQC lab (`pqc`), the Quantum Readiness Passport, and migration narration — commands, measured numbers, and the scope limits stated up front | When a judge asks "show me the post-quantum part" |
| [`11-WEB3-POSITIONING-AND-JANUARY-BUILD.md`](11-WEB3-POSITIONING-AND-JANUARY-BUILD.md) | The external "QuantumShield for Web3" strategy reconciled against verified reality — what was adopted, what was rejected (track stays TRK-02, pricing unchanged), and the January P0 audit | Before quoting any external review |
| [`demo/`](demo/) | The one-command offline demo | At the event |

---

## The demo — one command, no infrastructure

```bash
cd hackathon/demo
pip install -e ../../inspector   # plus: pip install -e ../../sdk
python build_estate.py          # generate a real cryptographic estate
python run_demo.py --open       # scan → score → plan → attest → verify → tamper-test
```

Runs in about four seconds. No network, no Docker, no chain, no database.
That is the point: **it cannot fail on venue wifi.**

It produces, in `demo/out/`:

- `cbom.json` — CycloneDX 1.7 Cryptographic Bill of Materials
- `bundle.json` — `qtrust.certification.v1`, Merkle-committed and Ed25519-signed
- `evidence.html` — a self-contained certificate page, openable in any browser, offline

And it proves the seal holds: step ⑦ mutates one field on one asset after signing
and shows the bundle being rejected.

Verify a bundle without trusting the issuer, in one command:

```bash
python -m qtrust.bundle demo/out/bundle.json     # exit 0 = valid
```

Two optional extras, neither needed on stage:

```bash
python run_pqc.py                 # real ML-KEM/ML-DSA/SLH-DSA measurement,
                                  # a signed Quantum Readiness Passport,
                                  # and a tamper test that fails on purpose
python prove_composability.py     # reads the live registry from Base Sepolia —
                                  # proves a contract can consume the attestation
python narrate.py out/bundle.json --dry-run      # audio attestation script
```

`run_pqc.py` needs `pip install -e "inspector[pqc]"` for the PQClean wheels. If
the backend is absent it exits 2 with the install line rather than faking a
signature.

---

## Why this is the entry

The project is not a weekend prototype wearing a hackathon badge. It has been in
development since late 2025: ten UUPS registries and a governance contract (eight registries live on Base Sepolia), 242 contract test functions,
real datasets from 277 live TLS hosts and 17,171 real code files, and published
evaluation results — including the ones that came out as ties.

That depth is the moat, but it is also the risk: a judge has five minutes and
will not read 1,600 files. Everything in this folder exists to compress the work
into five minutes without overclaiming any of it.

**Read `03-JUDGE-QA.md` first.** The single most important answer in it is the
one to *"you didn't build this in 24 hours."* Decide your answer before you
arrive, make it specific, and make it true.
