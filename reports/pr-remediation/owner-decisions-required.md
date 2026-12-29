# Owner Decisions Required

Checkpoint: 2026-12-29. No PR was merged, closed, force-pushed, deleted or approved by this remediation agent.

## Authorization gates (non-delegable)

| ID | Decision | Why owner action is required | Current status |
|---|---|---|---|
| O-01 | Merge each fixed PR to `main` in dependency order | AGENTS.md reserves merge authority to the repository owner; reviewer re-review and required checks must also be green | Pending for all fixed PRs, including #340, #343, #345, #346, #354, #358, #360, #368, #369, #371 and prior-fixed PRs |
| O-02 | Force-push or branch deletion | Explicitly forbidden without owner authorization | Not requested/performed |
| O-03 | Duplicate/overlap disposition for PRs #348, #359, #361, #380 identified in the earlier handoff | Owner must choose canonical PR(s), authorize any close/merge and decide whether duplicate implementations are salvageable | These numbers are no longer in the current open-PR inventory; owner/agents should confirm their final disposition. No closure was performed by this agent |
| O-04 | Conflict and merge-order decision for currently conflicting open PRs (#363, #369, #386 and any other DIRTY/CONFLICTING PRs) | Semantic merge resolution must preserve both security controls; owner should choose which overlapping PR is canonical | #369 has a pushed fix but conflicting with newer main; #363/#386 remain pending; verify live state before merging |
| O-05 | Docs overlap between #388 `docs/remediation-report` and `docs/pr-remediation-reports` | Avoid two divergent trackers; owner should select canonical documentation | This branch adds the required report set; #388 is pending/uninspected |
| O-06 | Production secrets and deployment changes | Pepper values, Redis/PG credentials, JWT/KMS keys and production environment are owner-managed; never paste secrets in chat or git | Required initial pepper cutover values remain an operator action |
| O-07 | Branch protection / required checks | Repository files cannot activate GitHub branch protection or rulesets | **Verified active 2026-12-29 via GitHub API**: `main` protection requires 1 approving review (code owners required), strict status checks (33 required contexts), conversation resolution, enforce_admins=true, force pushes disabled, deletions disabled; active `main-protection` ruleset (id 30411220) also present. Owner should review the required-check list as workflows change |
| O-08 | Dependency advisory update / #390 | Dependency bumps and production release approval are owner actions | Pending review/CI |
| O-09 | Database migration/rollout approval | Adding/altering production schema (e.g. indexer_state columns, family revocation table) carries rollout/backup implications | Implemented where applicable; production rollout not performed |
| O-10 | Dependency automation | Repository security settings are owner-managed; no agent should silently change them | Later on 2026-12-29, GitHub API shows Dependabot security updates **enabled** (`status=enabled`). PR #405 (`chore/dependabot-coverage`) adds `.github/dependabot.yml` for first-party Actions/npm/pip/Docker manifests, a coverage test wired into `repository-layout`, and governance docs; its checks had no failures/pending. Pending owner review/merge. Dependency advisory #390 is separate |

## Release / deployment decision checklist

1. Review each branch diff and reviewer thread; do not treat local test success as CI approval.
2. Merge order: shared-file PRs first (#346/#368 peppers, #358 RPC pool, #354/#371 webhooks, #360 auth families, then dependent PRs). Re-fetch main and rerun the affected full suite after each merge.
3. Supply production secrets (`QTRUST_TENANT_KEY_PEPPER`, `QTRUST_SCAN_TARGET_PEPPER`, optional `QTRUST_TENANT_KEY_PEPPER_PREVIOUS`, existing JWT/KMS/billing secrets) through the secret manager.
4. Run the documented migration/schema changes and verify the new tables/columns in a disposable database first.
5. Confirm monitoring for security-event drops, outbox dead letters, indexer readiness fallbacks and RPC chain verification failures.
6. Never deploy production from an unreviewed PR or with plaintext `.env` committed.
