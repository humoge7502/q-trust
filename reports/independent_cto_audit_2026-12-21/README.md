# Independent CTO Audit — Q-Trust (2026-12-21)

Read-only independent review of Q-Trust and OpenCode's Stage 1–8 SaaS work.
No existing files were modified; no commits, pushes, merges, or deployments were
made. This folder is additive.

**Snapshot caveat:** the working tree (`feat/factory-saas-hardening`) was being
edited by OpenCode during the audit. Findings marked `[live]` were re-verified at
2026-12-21 ~23:50 IST and must be re-checked before merge.

## Files

| File | Deliverable |
|---|---|
| `00_CTO_REVIEW.md` | Master audit + prioritized backlog + acceptance criteria + approval |
| `01_PQC_STANDARDS_COMPLIANCE.md` | PQC standards mapping, defects D1–D13, golden tests |
| `02_AI_MODEL_DATASET_EVALUATION.md` | CodeBERTa v4 / dataset evaluation + reproducible benchmark design |
| `03_MARKET_PRODUCT_STRATEGY.md` | Competitors, customers, enterprise requirements, product coherence, GTM |
| `04_SECURITY_THREAT_MODEL.md` | Threat model + verified findings S-1..S-12 + adversarial test matrix |
| `05_STARTUP_READINESS.md` | Startup readiness scorecard + sequencing |
| `06_IMPLEMENTATION_STATUS.md` | What was implemented after the audit, with verification evidence + remaining open items |

## Empirical evidence (this snapshot)

- Backend vitest full: **1 failed / 516 passed / 2 skipped** at 23:47; the one
  failure (`security-hardening.test.ts`) **passed (8/8)** on re-run at 23:50
  after OpenCode's concurrent edit. Full suite not re-run after.
- Frontend vitest full: **5 failed / 338 passed** at 23:47; the two affected
  files **passed (9/9, 83/83)** on re-run at 23:50 after the tenant-class edit.
- Python: `torch` not installed → ML/planner/inspector/sdk pytest not runnable.
- Contracts: `forge` not on PATH → contract suite unverified.

## Top 5 findings (see 00 for the full register)

1. **CTO-A (HIGH, live):** proxy classifies `/v1/ai/*` and
   `/v1/scan/dependencies` as `public-compute` while the backend gates two
   `/v1/ai/*` routes and `POST /v1/scan/dependencies` with `requireApiKey` →
   anonymous callers get the server admin key on protected routes. Violates
   AGENTS.md invariant #1.
2. **CTO-B/C (HIGH):** `ml-inference` cannot load its model in compose (no
   torch, no ONNX path), pins revision `main`, fail-open auth, and ships the
   v1-era temperature 1.2142 instead of v4's 1.841566.
3. **CTO-D/E (HIGH, product correctness):** ECDH/P-256 misclassified as ECDSA;
   `secp256r1` unknown; `RSA-OAEP-256` key-size misparse; unknown algorithms
   count as NIST IR 8547 compliant; Mosca applied to signatures; `EU_DORA
   "compliant"` invented; empty estate = 100/compliant.
4. **F-06/F-11 (HIGH):** `TenantStore` in-memory (migrations/RLS unused); KMS
   keys global and rotation ephemeral → data loss, no real multi-tenancy.
5. **CTO-I (MEDIUM):** Stage-6 pricing/plan catalog contradicts
   `BUSINESS_MODEL.md` and sells capabilities (RLS, zero-downtime KMS) that do
   not exist; checkout is simulated.

## Independent verdict

**DO NOT MERGE / DO NOT EXPOSE PUBLICLY** until P0 items in
`00_CTO_REVIEW.md §5` are implemented and re-verified. Direction approved;
current readiness rejected.
