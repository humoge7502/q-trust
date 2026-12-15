# Sponsor Plays — two prizes currently unclaimed

Both are **additive**: they sit on top of the track prizes, and both are open to
every track. Neither appears anywhere in the current submission. One of them is
a genuine technical fit; the other is a small, honest feature.

Read the last section before doing either — there is a real risk of diluting a
strong submission to chase a small prize.

---

## 1. Adaption — $1,000 credits + 3 months Builder **per member**

**What the organisers say:**

> "Adaption track. Train your own AI model on Adaption and build it into your
> project. The best build on Adaption wins $1,000 in credits and 3 months of
> Builder access for each member, plus swag."

**Why this is the strongest play on the board.** It is not a bolt-on. The
project already ships a trained model with a public corpus:

- `KRISHNAPURI/q-trust-crypto-detector` — CodeBERTa v4, clean F1 0.9205 at 0%
  train/eval overlap, quantised ONNX for in-browser inference.
- `KRISHNAPURI/q-trust-datasets` — the training corpus, ~940 downloads.
- The model is *load-bearing*: it is the discovery layer of the pipeline, not a
  demo ornament.

So "train a model on Adaption" is a re-run of a task the team has already done
once, on infrastructure that is being given away. With 4–6 members, three
months of Builder access is the larger part of the prize.

**What to do:**

1. Sign up through the DeFy referral link (required for the hackathon anyway,
   and it grants 1,250 credits).
2. Fine-tune the crypto-usage classifier on Adaption using the existing corpus.
   The task, labels and evaluation split already exist — reuse them exactly, so
   the result is comparable to the published F1 rather than a new number
   nobody can check.
3. Add **one sentence** to answer 2 naming the platform, and one line to the
   demo README pointing at the Adaption-trained checkpoint.

**What not to do:** do not claim an Adaption-trained model until it exists and
has been evaluated on the same de-identified split. The project's entire
credibility rests on not doing that, and a judge who checks will find a
published F1 that the new checkpoint must match.

---

## 2. ElevenLabs — 3 months Scale **per member ($897 each)**

**What the organisers say:**

> "Best project built with ElevenLabs: 3 months of Scale per member ($897 each)."

**The genuine integration.** Q-Trust produces a *certificate* — a verdict about
whether an organisation is quantum-ready. The people who must act on that
verdict include auditors, and some of them cannot read a dense HTML table. An
**audio attestation** — the verdict, the asset count, the revocation status,
spoken — is a real accessibility feature for a verification product. It is not
a chatbot and not a gimmick, which matters because judges have seen a hundred
gimmicks.

**What to do:**

1. `demo/narrate.py` in this repo already builds the narration text from a
   signed bundle. It needs one thing: a key.
   ```bash
   export ELEVENLABS_API_KEY=...
   python narrate.py out/bundle.json --out out/attestation.mp3
   ```
2. Run it once before the event and **commit the produced mp3**. The demo must
   never depend on a live API call on stage — conference wifi is the single
   most reliable way to lose a hackathon.
3. In the pitch, frame it as accessibility for auditors, not as "we added
   voice". One sentence.

**Honest caveat:** the network path in `narrate.py` is written but has not been
executed here, because no key was available. Verify it end-to-end before you
rely on it, and keep the committed mp3 as the fallback.

---

## 3. Crouton Digital — infrastructure credits

> "Top 3 teams in every track: $2,000, $1,000 and $300 in Crouton Digital
> infrastructure credits."

This one needs no action. It is automatic on placement, and the credits are
useful for the anchoring/verification infrastructure that is the only recurring
infra cost in the model. Mention it in the deck's cost line if asked, not
before.

---

## The risk, stated plainly

**Do not let this dilute the submission.** Round 1 is judged on five criteria
against a written form, and the competition is 10 slots per track. A submission
that reads like a sponsor checklist is weaker than one that is sharply about
one problem.

The right order:

1. Submit the strong TRK-02 answer set **first**, unmodified.
2. Then, if time remains before 24 Dec (extended cutoff), add the Adaption sentence to answer 2 —
   one sentence, nothing more.
3. Treat ElevenLabs as a **Round 2** play. It is judged at the event on a
   working build, not on the written form, so building it in December buys
   nothing.

The prize pool is ₹20 lakh. The Adaption and ElevenLabs prizes together are
worth a few thousand dollars. The track win is worth far more, and it is won on
the five criteria — which is what `05-RUBRIC-AUDIT.md` is for.
