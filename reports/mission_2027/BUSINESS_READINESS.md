# Q-Trust — Business Readiness (Mission 2027)

**Date:** 2027-01-02. This document distinguishes existing repo evidence from
unvalidated strategy. No revenue, customers, partnerships or pilots are
claimed (none are recorded in the repo).

## 1. Public-good vs commercial split

**Free / public good (open source & verified in repo):**
- `qtrust-inspector` CLI (PyPI 2.2.1) — CycloneDX 1.7 CBOM + SARIF.
- `qtrust-sdk` (PyPI 2.3.1) — offline verifier (`python -m qtrust.bundle`),
  risk/compliance engines, VC/DID.
- Public verification: `/certify` and `/v/[id]` pages, `POST /v1/certify/verify`.
- Offline hackathon demo (`hackathon/demo/`).

**Paid enterprise packaging (implemented in backend, listed in plan catalog):**
- Free / Pro / Enterprise plans with server-side entitlement enforcement
  (`backend/src/services/billing.ts`, `billing-entitlements.ts`, quota limits,
  Stripe lifecycle fixes in PR #376/#399/#382).
- Six-role RBAC, org/project isolation, tenant API keys (open PR #363),
  KMS key isolation (open PR #381), audit logs, webhooks, evidence anchoring.

## 2. Ideal customer profile & buyer

- **ICP:** regulated enterprise / public-sector security teams facing NIST IR
  8547 (2030–2035 sunset for RSA/ECC signatures) and CNSA 2.0 deadlines;
  financial institutions (DORA), US healthcare (HIPAA), payment processors
  (PCI DSS 4.0 Req 12.3.3 crypto inventory), cloud/FedRAMP suppliers.
- **Buyer:** CISO / Security Architect (economic), DevSecOps lead (technical),
  compliance auditor (verification consumer).

## 3. Procurement objections (honest)

1. "No external security audit yet (R-01)" — mitigations: Foundry invariant
   tests, Slither/Semgrep/CodeQL, dossier in `docs/audit/DOSSIER.md`.
2. "Testnet only (Base Sepolia), EOA-administered relayer" — production
   multisig/governance not wired (R-08).
3. "GNN planner ties heuristic on real CBOMs (τ-b 0.7168 vs 0.7210)" —
   claimed as engineering asset, not measured superiority.
4. "AI detector F1 0.9205 on repo-disjoint eval" — must be scoped to HF
   CodeBERTa v4; backend regex engine is separate.

## 4. Pricing / unit-economics input (from repo)

- `hackathon/06-UNIT-ECONOMICS.md`, `hackathon/economics.txt`,
  `hackathon/model_economics.py`, `BUSINESS_MODEL.md` exist with modeled plan
  tiers and infrastructure cost logic.
- **Not validated** with any real customer; no revenue or LOI in repo.

## 5. Roadmap after hackathon (evidence-backed)

- Land the 10 open remediation PRs (2 already APPROVED: #346, #381; #387 merge-clean).
- Complete owner-merged PRs for remaining High issues: #376/#399 (billing),
  #397 (enterprise lifecycle), #393 (webhook hardening), #363 (API-key scopes),
  #355 (hosted proxy atomic quota).
- External smart-contract audit (R-01) and production multisig (R-08).
- Real pilot conversations with CISOs — no pilot acceptance criteria met yet;
  provide interview questions in follow-up pilot kickoff.

## 6. Honesty statement

Nothing here should be presented as actual customers, revenue, ARR, or signed
pilots — it is a structured plan aligned with repository capability.
