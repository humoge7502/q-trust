# 10 — CI / CD & Vercel Recovery (Phase L)

## PR #185 CI status

Branch `fix/audit-improvements-2026-12-12`; PR OPEN / MERGEABLE.
Final tally on latest HEAD: **34 pass / 3 skipping / 0 fail** (the ABI-bindings gate
that failed at baseline is fixed by `7bef81d` + `3ad0d79` regenerations).
Env-gated skips: Basescan Contract Verification, Go-live Preflight, TLS/SSH Endpoint
Scan — these need owner-held credentials/endpoints and are expected skips, not failures.

## Vercel: BLOCKED on owner credential (prepared, not requested in chat)

No `VERCEL_TOKEN` was requested, fabricated, or inserted. To unblock previews/deploy:

1. Owner creates a Vercel API token (Vercel dashboard → Settings → Tokens; scope to the
   Q-Trust project only, minimal expiry).
2. Owner adds it as the GitHub Actions secret **`VERCEL_TOKEN`** in repo Settings →
   Secrets → Actions (minimum scope; never pasted into chat, code, or this report).
3. The existing `vercel@latest` deploy step then functions as designed.

Exact secret name: `VERCEL_TOKEN`. Workflow: the Vercel deploy steps referencing
`secrets.VERCEL_TOKEN` (unpinned `vercel@latest` noted as a §17 residual — recommend
pinning the CLI version when the token lands).

## Merge readiness

- PR #185 merge: **owner authority only** (agent must not merge). Conditions: CI fully
  green (no fails; env-gated skips acceptable), then squash/merge per repo convention.
- PR #186 (ops/roadmap) already merged into the branch by the owner mid-mission;
  integrated cleanly by rebase (no conflicts in Mission-2 files).
- PR #128 (relay-without-operator-key): CONFLICTING — owner rebase required.
- PR #170 (dompurify high fix): red CI — debug before merge consideration.

## Deployment claims discipline

No production deployment was performed or claimed. `deploy-contracts.ps1` heritage,
compose presets, and demo-estate services were inspected only where needed for audit;
production secret changes remain owner-controlled (§1 of the mission).
