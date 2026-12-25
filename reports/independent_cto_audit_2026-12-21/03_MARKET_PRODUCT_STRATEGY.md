# Competitor, Market & Product Strategy (independent)

**Snapshot:** 2026-12-21. Draws on the repo's own
`research/COMPETITIVE_LANDSCAPE_2026-10.md` + update, `BUSINESS_MODEL.md`,
`docs/ENTERPRISE_SAAS_ARCHITECTURE.md`, and the new Stage 6 SaaS code. I re-checked
the claims against the code and flag where the product narrative now contradicts
itself.

---

## 1. What is genuinely differentiated (defensible)

1. **Attestation fabric** — 11 UUPS contracts, EIP-712 typed attestations with
   chainId/verifyingContract domain + per-signer nonces, Merkle-proof revocation,
   timelocked governance, deployer role renouncement. **No commercial competitor
   has on-chain PQC-migration attestation** (only academic work). This is the
   patentable core.
2. **Independent verifier** — fail-closed verdicts
   `VALID|INVALID|EXPIRED|REVOKED|SUPERSEDED|INCOMPLETE|UNSUPPORTED|UNVERIFIABLE`;
   empty trust-anchor list ⇒ INCOMPLETE, never VALID. Rare and credible.
3. **Honest, leakage-corrected ML methodology** + CV/audit rigor in `paper/`.
   A differentiator only if the claims stay honest (see §4 risks).
4. **Migration sequencing with an outcome objective** — the only self-serve,
   published, measured version vs IBM QSMO (consulting-locked).
5. **Open-source distribution surface** — PyPI packages (`qtrust-inspector`,
   `qtrust-sdk`), `cbom-action`, public `/v` verification, manifests.

## 2. Competitive landscape (from repo research, sanity-checked)

| Player | Discovery | Migration plan | Attestation | AI | Weakness vs Q-Trust |
|---|---|---|---|---|---|
| IBM (Guardium/QSMO) | strong (code + CLM) | QSMO consulting-only | none | marketing | services-locked, not self-serve |
| SandboxAQ AQtive Guard | broadest (code/FS/net/certs) | no | none | research | no sequencing/attestation |
| Keyfactor / Thales / Venafi | cert/HSM lifecycle | no | none | no | not PQC-migration evidence |
| QIZ / QuSecure / Qinsight | narrow | runtime remediation | none | thin | no evidence fabric |
| CBOMkit (PQCA) | Java/Py/Go source only | no | none | PoC | no network/binary/SSH, PoC-grade |
| CryptoBOM Forge | CodeQL-only | no | none | no | narrow |
| Q-Trust | code+manifest+TLS+SSH+PKI, CBOM/SARIF | outcome-optimized GNN | on-chain, verifier | v4 0.92 | polish + enterprise plumbing |

**Read:** the gap is *distribution and enterprise plumbing*, not raw capability.

## 3. Realistic target customers (ranked)

1. **Regulated enterprises with CBOM/evidence mandates** — OMB M-26-15 (US federal
   agencies + contractors, phased plans with evidence), EU DORA/NIS2 entities.
   They need an *evidence trail*, not a dashboard. Best fit for attestation.
2. **Security engineering teams already scanning** — want one-command CBOM +
   CI gate (Trivy/Semgrep users). Land via OSS, expand to attestation.
3. **Auditors / 3P assessors** — verify claims independently (public `/v`).
4. **Vendors / supply-chain** — attest PQC readiness to customers.

Anti-persona: anyone wanting a crypto-agility runtime proxy (IBM Remediator,
QuSecure solve that; Q-Trust does discovery→plan→attest, not runtime enforcement).

## 4. Product coherence risks in the new SaaS layer (must reconcile)

**P1 — Pricing contradicts the stated business model.** `BUSINESS_MODEL.md`
explicitly rejects per-seat SaaS and says "no paying customer yet"; the new
`PLAN_CATALOG` sells `pro $299/mo`, `enterprise $1499/mo` with seat limits, and
`/v1/billing/checkout` creates a session — while the checkout is **simulated**
(no real provider, F-12). Shipping a "buy" path with no real payment and a
contradictory model is a live product/legal risk. *Fix:* one source of truth;
keep paid tiers explicitly "not purchasable / contact us"; gate pricing behind
the owner decision (F-08).

**P2 — SaaS features advertised that the code cannot back.** `enterprise` tier
features claim "Dedicated PostgreSQL Row-Level Security (RLS) tenant isolation"
and "Zero-downtime KMS key rotation & custom HSM/KMS integration" — but
`TenantStore` is in-memory (F-06) and KMS rotation is ephemeral (F-11). Selling
not-yet-true capabilities is the fastest way to lose an enterprise pilot. *Fix:*
either implement (P1 backlog) or strike the claims from the catalog until real.

**P3 — AI over-narration.** The strongest assets are assurance/attestation;
the weakest is "AI migration". Lead with assurance. Keep the ML as a measured,
honestly-labelled assistant.

## 5. Enterprise product requirements (what buyers need to sign off)

| Requirement | Why | Current state |
|---|---|---|
| Persistent, tenant-isolated data (Postgres + RLS) | data loss/multi-instance kills SaaS | **missing** (in-memory) |
| SSO (SAML/OIDC) + SCIM provisioning | enterprise baseline | **missing** (email/password only) |
| Per-tenant keys + durable rotation (KMS/HSM) | isolation & compliance | **partial** (global, ephemeral) |
| Truthful audit export (who/what/when, chain) | forensics, audits | partial; JWT callers logged anonymous (CTO-G) |
| Data residency / retention policy | DORA/GDPR | **missing** |
| SLA + monitoring/alerting | procurement | ops present, no SLA |
| CBOM import/export (CycloneDX 1.6) + SARIF | interop with existing stacks | **present** |
| Offline verification | air-gapped auditors | **present** (verify CLI/SDK) |
| Pen-test / threat model / vuln disclosure | security review | SECURITY.md present, pentest absent |
| Wrong-output guardrails (see 04) | trust in compliance claims | **defective now** (CTO-D/E) |

## 6. Unmet customer needs Q-Trust can own

- **"Prove I migrated, don't just tell me I did"** — evidence ledger +
  independent verifier + on-chain anchor. Nobody else packages this.
- **"Turn my inventory into a defensible, prioritized plan with evidence per
  phase"** — self-serve outcome-optimized sequencing + attestation artifacts.
- **"One CBOM across code + manifests + TLS + SSH + PKI"** — inspector breadth
  beyond CBOMkit; needs polish + distribution.
- **"Which findings actually matter (KEX vs signature, HNDL vs forgery)"** —
  only if the taxonomy fixes (CTO-D/E) land; today the primitive logic is wrong.

## 7. SaaS unit-economics sketch (hypothesis — must be validated)

Not a pricing recommendation (owner gate). Framework only:
- **COGS drivers:** scanner compute (CPU/GB-min), transformer inference (CPU
  p50/p95 + int8), Postgres storage, RPC reads. The transformer is the likely
  COGS spike; batch + cache + int8 ONNX are the levers. Measure before pricing.
- **Value metric:** attested assets / projects / reports (not seats).
  Assurance pricing aligns with audit cost avoided, not user count.
- **Free tier role:** adoption funnel for `qtrust-inspector`; the paid value is
  evidence/attestation + enterprise controls, not scanning volume.

## 8. Go-to-market (realistic, low-spend)

1. **OSS wedge:** one-command hero at the very top of README
   (`pip install qtrust-inspector && crypto-inspector scan-source .`), GitHub
   Action, SARIF into code scanning. The repo already has these; surface them first.
2. **Public data asset:** publish a live PQC telemetry / CBOM dataset (the
   Cloudflare-Radar / OpenCryptography playbook) sourced from opt-in scans.
3. **Evidence-first content:** the OMB M-26-15 / DORA "phased plan with evidence"
   requirement is the demand catalyst — write to that buyer, not to "AI".
4. **Design partners (3–5):** regulated entity + OSS security team + auditor.
   Do not charge until F-06/F-11/SSO land and the taxonomy fixes prove correct output.
5. **Design-partner pilot gates:** persistent RLS, SSO, correct taxonomy,
   truthful audit, signed attestation verified independently.

## 9. Acceptance criteria for product readiness

- Single pricing source of truth; no "purchasable" paid path without a real
  provider; tier features only list capabilities that exist and have a test.
- A 3-5 design-partner validation note (human gate) with the exact questions
  asked — not fabricated traction numbers.
- Enterprise requirements table above has an explicit status per row, with
  "missing" rows visible on the pricing/docs rather than hidden.
