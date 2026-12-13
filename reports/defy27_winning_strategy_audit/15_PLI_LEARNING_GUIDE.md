# DeFy'27 Audit — 15 PLI Learning Guide

Mentor notes (simple English first). Explained ≠ demonstrated —
exercise at the end is yours to actually do.

## The system in one breath

Q-Trust scans code for cryptography use, scores risk, plans
migration, writes tamper-evident evidence, anchors commitments on
Base Sepolia, and lets anyone verify later. Four different engines
can produce findings (regex snippet scanner, AST repo scanner,
browser ML model, Python library) — **knowing which engine spoke is
part of the finding's truth**.

## Concepts that matter for the hackathon build

1. **Commit binding.** A result about "repo X, branch ref" drifts:
   branches move. Binding the resolved commit SHA (and engine +
   config hashes) into the anchored record makes "which code was
   assessed" a checkable fact. *Alternative:* trust the scanner's
   word — that's the failure mode. *Risk:* SHA resolution must be
   the tarball's actual commit, not whatever the ref pointed at
   during a race.
2. **Hash chains & Merkle roots.** Each evidence record hashes the
   previous → tampering breaks the chain; one root anchors
   everything. Why not sign each record? Chains scale verification
   and anchor one root on-chain. Failure mode: consistency ≠ truth
   (a liar can build a valid chain — hence engine identity + keys).
3. **EIP-712 gasless signatures.** Users sign typed data; a relayer
   broadcasts. Nonces stop replays. Why not plain `eth_sign`? Typed
   data shows humans what they're signing. Risk: relayer becomes
   trust+availability point — hence on-chain nonce + financial guard.
4. **Attestation protocols (EAS).** A shared schema registry +
   attest/revoke on a well-known predeploy. Riding EAS buys a
   public explorer judges can open — credibility you cannot
   self-host. Alternative: own contracts only (already have them) —
   stronger control, weaker "check without us" story. Hence A+B-lite.
5. **Timelock governance.** 7-day delayed, public, cancellable
   changes: prevents instant rug of registries. Trade-off: slow
   emergency response. Resize only with eyes open.
6. **Evaluation integrity.** Split by source (never by file), audit
   path overlap, dedup before scoring, select thresholds on a
   different split than you report, recompute from confusion
   counts. The 8.5% FN rate is the number to remember adversarially.
7. **Fallback honesty.** A hash-based pseudo-model that labels
   itself "ml" (F-ML-1) is the exact anti-pattern. Rule: every
   result carries `origin`; degraded origins say so at result level.
8. **Threat thinking.** Draw boundaries (browser→proxy→API→worker→
   chain), ask "who can make a lie look official?" (attack tree in
   `08_`), fix cheapest paths first (ref-swap, declared-size budget).

## What to understand before touching each roadmap item

R-1: UUPS storage layout + append-only upgrades. R-2: EAS schema
UIDs + resolver/revocation semantics. R-3: your own predict() call
graph. R-8: what Cloudflare tunnels actually guarantee (nothing).
R-9: what "verify without the server" truly requires (evidence
hosting + chain reads + canonical hashing).

## Exercise (30 min, do it for real)

1. Trace one snippet scan: UI → proxy class → route → identity block.
2. Recompute F1 0.9205 from TP/FP/FN by hand; then do 0.9235's counts.
3. Find where `method="ml"` is stamped and write the one-line fix.
4. Answer aloud: "Why not just a signed PDF?" in two sentences.
