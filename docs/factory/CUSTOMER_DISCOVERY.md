# Customer Discovery Report — Q-Trust (Factory Stage 2)

**Date:** 2026-12-21 · **Status:** HYPOTHESIS — no customer interviews have been
conducted. This report synthesizes repo evidence and cited public sources. It
does **not** claim problem validation, willingness-to-pay validation, or
traction. External outreach/interviews are a **human gate** (owner only).

## 1. Target customer

| Segment | Role / buyer | Org profile | Geography / regulation |
|---|---|---|---|
| **Primary: regulated enterprise with cryptographic-inventory mandate** | CISO, VP Security Architecture, Head of Cryptography, Compliance lead | 1,000–50,000 employees; financial services, healthcare, critical infrastructure, government contractors; crypto scattered across code, TLS, PKI, HSM and vendors | US federal agencies/contractors (OMB M-26-15, NIST IR 8547, CNSA 2.0), EU financial entities (DORA), NIS2 essential/important entities |
| **Secondary: security engineering teams with CI/CD scanners** | AppSec lead, Staff Security Engineer | 50–2,000 engineers; already run SAST/dependency scanning (GitHub Advanced Security, Semgrep, Trivy) | Global; English-first; developer-led adoption |
| **Tertiary: auditors / third-party assessors / vendors** | Audit partner, supply-chain security manager | Assurance firms; software vendors responding to customer PQC questionnaires | Global |

**Anti-persona (do not target first):** teams seeking runtime crypto-agility /
inline encryption proxies (IBM Quantum Safe Remediator, QuSecure) — Q-Trust is
discovery → plan → attest, not runtime enforcement.

## 2. Painful problem (evidence, not interviews yet)

**Status: NOT VALIDATED.** No verbatim customer interviews are present in the
repo. The problem below is reconstructed from regulatory drivers and existing
repo research (`research/COMPETITIVE_LANDSCAPE_2026-10.md`,
`BUSINESS_MODEL.md`, `PRODUCT.md`) and must be confirmed with ≥5 target users.

Working problem statement:
> Regulated organizations must produce a defensible cryptographic inventory and
> a phased post-quantum migration plan *with evidence*, but cryptography is
> spread across source, manifests, TLS endpoints, certificates, HSM configs and
> third-party packages. Existing tools produce findings or dashboards, not an
> independently verifiable record that a specific asset was migrated.

Regulatory forcing functions cited in `BUSINESS_MODEL.md` (verify current text
before external use):
- NIST IR 8547 (initial public draft): deprecate quantum-vulnerable algorithms
  by 2030, disallow by 2035.
- NSA CNSA 2.0: NSS acquisitions timeline beginning 2027.
- OMB M-26-15 (June 2026 per repo research): cryptographic inventories and
  phased migration plans with evidence.
- EU DORA / NIS2: governance and resilience obligations (note: they do **not**
  define a PQC readiness score threshold — avoid claiming "DORA PQC compliant").

## 3. Current workaround and cost

| Alternative | Published price (checked 2026-12-21) | Strength | Gap Q-Trust exploits |
|---|---|---|---|
| **SandboxAQ AQtive Guard** | AWS Marketplace lists a 12-month Enterprise contract at **$250,000** ("contact sales for custom pricing"); no public licence metric | Broad discovery across code, network, endpoints, cloud, filesystems, binaries | No on-chain/independent attestation of migration evidence; no public self-serve tier; opaque pricing; locked to sales cycle |
| **IBM Guardium Quantum Safe / Quantum Safe Cryptography Manager** | Not publicly listed (quote-based; third-party reports cite resource-unit licensing) | Enterprise breadth, consulting arm, integration with Guardium Data Security Center | Services-led, procurement-heavy; no independent verifiable attestation artifact; not developer-first |
| **Keyfactor / Thales / Venafi** | Not publicly listed | Certificate/key lifecycle, HSM governance | Certificate lifecycle, not code → migration evidence; no migration sequencing/attestation |
| **CBOMkit (PQCA / Linux Foundation, formerly IBM Research)** | **Free / open source (Apache-2.0)** | CycloneDX CBOM generation (Java/Python/C#), container image scanning, GitHub Action | Source-code centric; no network/SSH/TLS estate planning, no outcome-optimized sequencing, no attestation/evidence ledger |
| **CryptoBOM Forge / CodeQL rules** | Free / open source | CodeQL-native CBOM for codebases | Narrow (CodeQL languages), no migration planning or attestation |
| **Internal spreadsheet + consultant engagement** | Unknown; typically weeks of specialist time | Flexible | Stale immediately, not reproducible, not independently verifiable |

Sources:
- SandboxAQ AQtive Guard — AWS Marketplace: https://aws.amazon.com/marketplace/pp/prodview-ccwrhqfeekqwk
- IBM Guardium Quantum Safe — https://www.ibm.com/products/guardium-cryptography-manager (pricing not published; DeployOpen analysis: https://deployopen.com/post-quantum/tools/cryptographic-discovery-and-inventory-tools/ibm-guardium-quantum-safe/pricing)
- CBOMkit — https://github.com/cbomkit/cbomkit and https://pqca.org/blog/2025/pqca-announces-cbomkit-advanced-tools-for-generating-and-analyzing-cryptographic-bills-of-materials/
- Repo research: `research/COMPETITIVE_LANDSCAPE_2026-10.md` (internal)

**Cost of workaround (hypothesis to test):** enterprise PQC discovery tools are
sold as $50k–$250k+/yr enterprise contracts (AQtive Guard listing is a public
anchor at $250k/12 months); open-source tools are free but leave the
evidence/planning/reporting work manual. Buyers likely pay for (a) audit
evidence and (b) time-to-plan, not scanning volume.

## 4. Willingness to pay (hypothesis only)

**Existing repo position (`BUSINESS_MODEL.md`, 2026-10-24):** open-core +
assurance engagements + annual certification + OEM. It explicitly **rejects
per-seat SaaS** and states "no paying customer yet". Published `/pricing`
hypothesis:
- Open: free (MIT scanner/CBOM/SARIF/verifier).
- Validity Report: $15k–40k per engagement.
- Certification: $60k–250k/yr by estate.
- OEM licence: from $250k/yr + royalty.

**Conflict to resolve (human gate F-08/CTO-I):** the new Stage-6 enterprise
catalog in `backend/src/services/billing.ts` proposes Developer Free ($0),
Security Pro ($299/mo), Enterprise PQC ($1,499/mo) with per-seat/project
quotas. That is a **seat-SaaS model rejected by `BUSINESS_MODEL.md`** and
contradicts the shipped `/pricing` page. It must not be presented to customers
or charged until the owner picks one pricing source of truth.

Working price hypotheses to test (pick one with design partners):
- **H1 (assurance-led, aligned with existing model):** free OSS wedge →
  paid **Validity Report / attestation pilot** at $5k–25k design-partner rate →
  annual certification $25k–100k/yr per estate. Value metric: attested assets /
  estate, not seats.
- **H2 (self-serve SaaS, only if interviews demand it):** Free / Team
  $99–299/mo / Business $999–1,999/mo with SSO, persistent RLS tenant,
  per-tenant KMS, audit export. Requires those features to actually exist first.

**Trigger events that likely cause purchase (hypothesis):**
1. Audit, board or regulator request for a cryptographic inventory/migration
   plan with evidence (OMB M-26-15, DORA/NIS2 inquiry, customer security review).
2. A failed/flagged PQC question on a large enterprise RFP or federal contract.
3. Crypto inventory tooling renewal (certificate/HSM management) where PQC
   evidence is missing.
4. Security leadership mandate with a dated migration deadline.

**How to test (owner-executed, human gate for outreach):**
1. Run 5–8 discovery interviews with the proposed script in §7; record verbatim
   notes in `docs/factory/INTERVIEWS.md` (not fabricated).
2. Landing-page + waitlist test with one clear offer ("independently verifiable
   PQC migration evidence") — only after taxonomy/readiness fixes ship.
3. Concierge/paid pilot: offer a Validity Report at a design-partner price to
   3 organizations; a signed order form or paid invoice counts as signal.
   Compliments and "interesting" do not count.

## 5. Competitor summary table

| Competitor | Price (source above) | Strength | Gap Q-Trust exploits |
|---|---|---|---|
| IBM Quantum Safe / Guardium | Quote-based, not public | Breadth, brand, services | Verifiable attestation, self-serve open-core, price transparency |
| SandboxAQ AQtive Guard | $250k/12-mo AWS listing; custom | Six discovery surfaces, remediation orchestration | Open-core wedge, on-chain evidence, outcome-optimized sequencing, lower entry price |
| Keyfactor / Thales / Venafi | Not public | Cert/key lifecycle & HSM | No code→plan→attest chain |
| CBOMkit (PQCA) | Free (Apache-2.0) | Standard CBOM, CI action | Cross-surface discovery, migration planning/sequencing, evidence attestation |
| CryptoBOM Forge | Free | CodeQL integration | Multi-language/manifest/network/TLS coverage, planning, attestation |
| Consulting engagement | Unknown, high | Human judgment | Reproducible artifacts, continuous freshness, lower marginal cost |

## 6. Validation gate (honest status)

- [ ] Problem confirmed by ≥5 target users' verbatim interviews — **NOT DONE**
      (human gate: external communications/outreach requires owner approval).
- [ ] Paid/commitment signal observed (signed pilot, paid invoice, LOI) —
      **NOT DONE** ("no paying customer yet" per `BUSINESS_MODEL.md`).
- [ ] Differentiation stated in one sentence a customer would repeat —
      candidate: *"Q-Trust gives us a cryptographic inventory and PQC migration
      plan we can prove to an auditor without them trusting our vendor."*
      **NOT YET TESTED.**

**Gate verdict:** BLOCKED on human validation. Hypothesis is documented and
testable; do not present pricing or traction as validated.

## 7. Proposed interview script (for owner to run later — not sent)

1. Walk me through how you currently answer "where and how is cryptography used
   in our estate?" What tool/spreadsheet/consultant do you use, and how long
   does it take?
2. What triggered the last request for cryptographic inventory or PQC planning
   (auditor, board, regulator, customer, RFP)? What artifact did they ask for?
3. Which is harder today: finding the assets, deciding what to migrate first,
   or proving the migration happened? Why?
4. Who signs off on a PQC migration plan and budget, and what evidence do they
   require to approve it?
5. What have you tried (IBM, SandboxAQ, CBOMkit, internal)? What was missing or
   too expensive? (Do not lead with Q-Trust.)
6. If you had a signed, independently verifiable migration-evidence bundle per
   phase, what would that be worth versus a dashboard subscription? Would you
   pay per estate, per report, or per seat? (Record exact numbers, don't prompt.)
7. What would block you from uploading source/manifest metadata to a SaaS?
   (Air-gap, data residency, SSO requirements.)
8. Who else should we speak with, and may we follow up when a paid pilot is
   available?
