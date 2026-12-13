# DeFy'27 Audit — 05 Novelty & Differentiation

Test applied per brief §3.2 to every candidate differentiator.
Confidence reflects fetched evidence only (2026-12-12).

| ID | Claim | Prior art (verified) | Differentiation | Demonstrable in 24h? | Confidence | Uncertainty |
|---|---|---|---|---|---|---|
| N-001 | Commit-bound assessment: result cryptographically tied to exact commit SHA | SonarQube "tied to commit" (internal-only); EAS can carry a hash (generic) | Public, third-party-checkable binding as product surface | **Partially today** — fields exist scattered; single bound manifest missing (build item R-1) | HIGH that gap is real | Sonar internals not inspected beyond vendor pages |
| N-002 | Publicly verifiable result without trusting the assessor | None fetched: Scorecard needs API trust; BadgeApp self-attested | Independent verify (EAS explorer/indexer + evidence hash) | Yes with EAS mirror (R-2, ~2–4h) | HIGH | Full competitor set not exhaustively fetched |
| N-003 | Multi-engine evidence bundle in one passport | SARIF standardizes interchange; no fetched product bundles independent engines into anchored passport | Bundle CodeQL/Semgrep/Trivy SARIF + Q-Trust findings, hash-bound | Yes for 2 engines (Semgrep/Trivy CLIs) | MED-HIGH | Correlated-engine agreement ≠ truth (must say so) |
| N-004 | On-chain anchored repo security assessment | Primitive exists (EAS, 9+ chains); no fetched product anchors assessments | Schema + UX + lifecycle (revoke/supersede/freshness) | Yes (R-2) | HIGH | Attestation products unfetchable (Sign/registries) excluded |
| N-005 | Free public verification (no account/paywall) | GitHub private-repo scanning is paid; results GH-trapped | Open verify API + explorer | Yes | HIGH | — |
| N-006 | ML crypto-usage triage (CodeBERTa F1 0.9205 canonical) | Many ML vuln detectors; regex/AST incumbents | Honestly-labeled recall net + leakage-audited eval | Already built (HF Space) | MED (as feature), LOW (as moat) | Reproducible by any team with CodeBERTa + corpus; keep as supporting evidence, never headline |
| N-007 | PQC-migration passport (CBOM→plan→attest loop) | Scanner vendors inventory crypto; none fetched bundle migration planning + attestation + passport | End-to-end loop with evidence states (VERIFIED/CONDITIONAL/STALE…) | Core exists; loop-closing UI missing (R-5) | MED | Enterprise PQC tools' roadmap features not fully fetched |

## The honest novelty statement (for Round-1 text)

Q-Trust invents no new primitive. It **combines** existing engines,
content addressing, and attestation infrastructure into a product
shape — commit-bound, multi-engine, publicly verifiable, free —
that no fetched competitor currently ships. That combination, if
demoed live with independent verification, is differentiation enough
for a hackathon; claiming deeper novelty would be fabrication.
Defensibility is medium (a determined team could copy in a weekend);
the moat is execution + honesty + timing, not architecture.
