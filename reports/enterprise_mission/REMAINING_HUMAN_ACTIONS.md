# Remaining Human Actions

- **Branch:** `claude/qtrust-enterprise-operating-system`
- **Date:** 2026-12-24
- **Purpose:** every item below requires a human with authority, money, or an
  external relationship. None can be completed by an autonomous engineering
  agent, and none was attempted. Nine items remain open; H-10 was closed after
  the audit on the owner's explicit instruction to commit and push the branch.

Each item states the **exact approval required**, what is already prepared, and
what changes once it is granted.

## Blocking — must happen before any commercial claim

### H-01 — Legal review of licence, trademark and patent position

**Approval required:** engagement of counsel, and a budget for it.
**Prepared:** [`IP_AND_LICENSE_REVIEW.md`](IP_AND_LICENSE_REVIEW.md) — outbound
licence verified consistent (MIT across all artifacts), direct dependencies
free of copyleft, PQ provenance documented.
**Open:** trademark clearance search (none performed); freedom-to-operate on the
attestation method and the sequencing method; model-weight licence terms.
**Consequence of skipping:** a forced rename after brand investment, or an
injunction against a shipping product.

### H-02 — Corporate entity, cap table and IP assignment

**Approval required:** founder decision and a lawyer.
**Prepared:** `CITATION.cff` records one author identity; `CONTRIBUTING.md` and
`CODE_OF_CONDUCT.md` exist.
**Open:** no CLA and no DCO. For MIT this is legally unproblematic today; it
becomes material at any relicensing, dual-licensing or patent assertion, because
every contributor's permission would be required and none was ever collected.
**Recommendation:** introduce a DCO now, while the contributor count is small.

### H-03 — Independent security audit of the attestation path

**Approval required:** selection and payment of an auditing firm.
**Prepared:** [`SECURITY_ASSESSMENT.md`](SECURITY_ASSESSMENT.md),
[`THREAT_MODEL.md`](THREAT_MODEL.md), the fail-closed verifier with 8 verdicts,
685 passing backend tests, mutation testing configured, gitleaks and OpenSSF
Scorecard wired into CI.
**Open:** no third-party audit exists. A buyer is being asked to trust a
verification system; un-audited is a real objection and cannot be answered by
more internal testing.
**Scope recommendation:** the certification/verification path first —
`assessment-verifier.ts`, the Merkle revocation logic, and the EIP-712 signing
path — not the whole repository.

### H-04 — Customer pilot with a real organisation

**Approval required:** a named design partner willing to sign a scope document.
**Prepared:** [`CUSTOMER_PILOT_PLAYBOOK.md`](CUSTOMER_PILOT_PLAYBOOK.md) — full
procedure, preconditions, success criteria, failure modes, data handling.
**Open:** zero pilots run. All playbook outcomes are
`REQUIRES EXTERNAL VALIDATION`.
**Note:** this is the single highest-value action available. It converts three
unvalidated hypotheses (pricing band, product-market fit, pilot value) into data.

## Infrastructure — requires credentials or spending

### H-05 — Mainnet contract deployment

**Approval required:** explicit, recorded approval **plus** an independent
security review (H-03). The mission's instructions forbid mainnet deployment
without both.
**Prepared:** contracts build and test under `contracts/`; `deploy/` holds
`deploy-contracts.ps1`; Base Sepolia (testnet) is configured in
`contracts/foundry.toml`.
**Status:** `BLOCKED` by policy, not by capability.
**Consequence of skipping:** none short-term — testnet and local verification
work today. Mainnet is a credibility signal, not a functional requirement.

### H-06 — Hosted deployment

**Approval required:** account credentials for Render / Vercel / Neon, and
authority to incur cost.
**Prepared:** `render.yaml` declares the blueprint (`qtrust-backend`,
`qtrust-evidence`, `qtrust-planner`, `qtrust-redis`, `qtrust-postgres`);
`deploy/` holds `deploy-render.ps1` and `vercel-backend.ps1`;
[`DEPLOYMENT_GUIDE.md`](DEPLOYMENT_GUIDE.md) documents the topology.
**Open:** nothing in this mission was deployed to any hosted environment.
**Consequence of skipping:** the product remains runnable locally and via the
zero-config demo stack only.

### H-07 — First paid engagement

**Approval required:** the founder's commercial decision, plus a customer.
**Prepared:** [`COMMERCIAL_READINESS_REPORT.md`](COMMERCIAL_READINESS_REPORT.md),
`BUSINESS_MODEL.md`, shipped `/pricing`, `growth/launch-kit.md`.
**Open:** all paid tiers are published **hypotheses** with zero sales. The first
design partner validates the Validity Report band; the first renewal validates
Certification.

### H-08 — Team and support commitments

**Approval required:** hiring decisions and budget.
**Prepared:** none — this is not a code problem.
**Open:** `CITATION.cff` records a single author identity. Enterprise
procurement treats single-maintainer concentration as a serious risk. There is
also no support tier, no SLA, and no on-call rotation; alerting routes to an
Alertmanager receiver, so alerts are visible in Grafana but **nobody is woken**.
**Consequence of skipping:** regulated buyers will disqualify on vendor-risk
grounds regardless of product quality.

## Database — one deliberate, owner-gated operation

### H-09 — Apply migration 004 to any existing database

**Approval required:** an owner-approved maintenance window.
**Prepared:** `backend/src/db/migrations/004_enterprise_roles_expansion.sql` is
idempotent — `DROP CONSTRAINT IF EXISTS`, then re-`ADD` a `CHECK` covering
`owner | admin | security_engineer | analyst | auditor | viewer`, wrapped in
`BEGIN`/`COMMIT`. It widens a constraint and preserves rows.
**Open:** Postgres init scripts run **only against an empty data directory**. On
an existing volume, 004 will not apply itself. This mission ran it against **no
database**.
**Consequence of skipping:** an existing deployment silently lacks the expanded
role set — a permission model that rejects legitimate enterprise roles.

## Cleanup — verify before deleting

### H-10 — Uncommitted pre-existing work

**Context:** 14 files were already modified in the working tree when this mission
began (e.g. `AGENTS.md`, `backend/src/middleware/rbac.ts`,
`backend/src/routes/enterprise.ts`, `planner/qtrust_planner/_device.py`,
several `planner/tests/*`). The mission's instructions forbid discarding them.
**Status:** all preserved, none reverted, none overwritten.
**Resolved after the audit:** the owner explicitly instructed "if everythinng is
completely done then push and commit". The 14 paths were committed unmodified in
the mission's six code/doc commits and the branch was pushed to `origin`
(`FINAL_ACCEPTANCE_REPORT.md` §5.2). No human action remains on this item.

## Summary table

| ID | Item | Blocking? | Needs |
|---|---|---|---|
| H-01 | Legal review (licence, trademark, patent) | Yes, for commercial claims | Counsel + budget |
| H-02 | Entity, cap table, IP assignment | Yes, for investment | Founder + lawyer |
| H-03 | Independent security audit | Yes, for enterprise sale | Auditor + budget |
| H-04 | Customer pilot | Yes, for product-market fit | Design partner |
| H-05 | Mainnet deployment | No — `BLOCKED` by policy | Approval + audit |
| H-06 | Hosted deployment | No | Cloud credentials + cost authority |
| H-07 | First paid engagement | Yes, for revenue | Founder + customer |
| H-08 | Team and support | Yes, for enterprise procurement | Hiring budget |
| H-09 | Migration 004 on live DB | No — only if a DB exists | Maintenance window |
| H-10 | Review uncommitted work | No — done: committed and pushed on owner instruction | — |

**Nine items remain open. Zero were attempted by this mission. All nine are prepared to
the point where the human decision is the only remaining step.** H-10 was closed
after the audit when the owner instructed the commit and push.
