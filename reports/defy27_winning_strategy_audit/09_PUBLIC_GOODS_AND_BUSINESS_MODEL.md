# DeFy'27 Audit — 09 Public Goods & Business Model

Evidence discipline: demand below is labeled VALIDATED (fetched
evidence) or HYPOTHESIS (reasoned, untested). No invented interviews.

## User groups — problem / workaround / adoption evidence

| Group | Real problem | Current workaround | Evidence level |
|---|---|---|---|
| OSS maintainers (Web3/crypto-adjacent) | "Is my repo safe to depend on / fund / merge?" — no portable, checkable answer | Scorecard badge (heuristic, unbound), manual review | VALIDATED pain (Scorecard FP/FN disclaimers; BadgeApp self-attest gap — fetched docs) |
| Grant committees / DAOs | Can't cheaply verify a grantee repo's recent security state | Trust screenshots/self-reports; ad-hoc audits | HYPOTHESIS (no fetched committee workflow found; Immunefi Vaults show adjacent demand for verifiable signals) |
| Security auditors/researchers | Findings die in PDFs; no portable reputation artifact | PDFs, Immunefi submissions | PARTIAL (Immunefi model verified; passport demand inferred) |
| Protocol dev teams | PQC migration inventory + evidence for regulators/community | Manual CBOM spreadsheets; vendor tools | PARTIAL (product exists for this; buyer willingness untested) |
| Enterprise security | Private-code scanning + policy evidence | Sonar/Snyk/Sourcegraph paid tiers | VALIDATED market exists; Q-Trust wedge unproven |

## Public-goods offering (the pitch that must be true by Jan 9)

Free forever: public passport + verification pages, open verify API,
open schemas (EAS schema strings + evidence manifest format),
public benchmark/eval artifacts (already on HF with canonical
registry), inspector CLI + rules. This is genuinely public-goods
shaped: non-rival verification infrastructure others can build on —
*if* the verify path stops requiring trust in Q-Trust's own backend
(EAS mirror, R-2).

## Sustainability (no token — explicit recommendation)

**Do not issue a token.** Nothing in the loop needs one; a token
would subtract credibility under every judging criterion. Revenue
candidates (post-hack, in order): (1) hosted private-repo scanning +
policy automation for teams (paid tier; public passport stays free);
(2) verification API SLO/support for DAOs/foundations (sponsorship-
shaped); (3) auditor-workflow integrations. Costs are modest
(serverless + Base gas + optional tunnel replacement); the laptop-
tunnel topology **must** be replaced before any paid claim.

Distribution: GitHub App/Action presence where maintainers already
are; EAS explorer as discovery surface; passport badge embeds.
Network effect (hypothesis): more anchored passports → more
commit-bound history → verification becomes the default ask in
grant/security workflows. Unproven until passports exist for repos
Q-Trust doesn't own — **seed with 3 well-known OSS repos pre-hack
(R-6) and say so**.

Governance: timelock already separates deployer power (7-day delay);
open-sourcing the manifest schema + verifier (standalone verify CLI
that needs no Q-Trust server) is the highest-leverage trust move —
a verifier anyone can run is the product's thesis made literal.
