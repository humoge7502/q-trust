# Judge Q&A Sheet — DeFy'27 (use verbatim-safe answers)

**"Scorecard already does repo scores — what's new?"**
Scorecard gives heuristics you must trust Scorecard for. We bind the
exact commit + engine + evidence into an anchored record anyone can
verify on a public explorer without our servers. The score is
commodity; the checkability is the product.

**"Why blockchain? A signed PDF is simpler."**
A signed PDF proves who signed, not that the underlying evidence
wasn't swapped afterward, and verification dies with the signer.
Hash-anchoring + public attestation registry lets anyone re-derive
the evidence root and check revocation/freshness years later,
without trusting us — demoed live on easscan.

**"Your ML F1 — is it real?"**
Canonical: 0.9205 on a leakage-audited, deduplicated held-out split,
recomputable from published confusion counts. Earlier v1 0.9395 was
leak-inflated and we label it historical. The model is one labeled
engine among deterministic ones; the backend snippet scanner is
regex and says so.

**"Stale passport for old commit?"**
Freshness is computed from anchored timestamp + validUntil; a new
commit supersedes explicitly — history shows both, old one marked
superseded, never silently edited.

**"Who issued this, and can they lie?"**
Issuers are accredited on-chain (TrustAnchorRegistry, timelock
governance). Lying issuers are possible — that's why evidence roots
and engine identities are anchored: lies become detectable.

**"What runs if your laptop dies?"**
Honest answer post-R-8: hosted scanner. Pre-R-8 demo: labeled
pre-recorded segment + live chain verification (reads survive).

**"Business model / token?"**
Free public verification forever; paid hosted private scanning
later. No token — verification infrastructure doesn't need one.

**"What's NOT proven here?"** (certify page's own framing)
Correctness of findings beyond evidence consistency; issuer
honesty; near-duplicate leakage in ML eval (unmeasured, stated).
