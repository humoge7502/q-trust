# Q-Trust Engineering Quality Gates

Status: working policy proposed by the PR remediation effort (2026-12-29). Repository files cannot activate GitHub branch protection; the repository owner must verify/set branch protection, rulesets and required checks in GitHub settings.

## 1. Branch and change policy

- No direct commits to `main` or other protected branches.
- All changes go through a feature branch and a pull request targeting `main`.
- No force-pushing to protected branches; no branch deletion without owner authorization.
- Never merge, close or approve on the owner's behalf without explicit authorization.
- Preserve sibling worktrees and uncommitted work; fetch before integrating.
- Keep unrelated changes out of a PR.

## 2. Pull request requirements

Every PR must state:

1. problem and linked issue/ticket;
2. root cause and scope;
3. implementation summary and affected architecture/invariants;
4. exact tests and verification commands (including skipped/gated database tests);
5. security considerations (authn/authz, tenant isolation, secrets, SSRF, injection, resource budgets);
6. breaking changes and API/OpenAPI/docs updates;
7. deployment/config/migration considerations;
8. actual evidence (local output and CI links) — never fabricated.

## 3. Required code-quality gates

For backend changes:

```bash
npm --prefix backend run typecheck
npm --prefix backend run lint
npm --prefix backend run build
npm --prefix backend test -- tests/<affected focused tests>
npm --prefix backend test
```

For frontend, Python, contracts, scanner/ML changes, run the corresponding documented suite (`npm --prefix frontend test`, `python -m pytest ...`, `forge test --root contracts`, etc.) when relevant. Do not weaken assertions, lower coverage thresholds, skip failing tests, disable checks or use `continue-on-error` to hide failures.

## 4. Security review gates

Before merge, confirm:

- no secrets/API keys/private keys in code, logs or tests (use composed fixtures and `.env.example` only);
- validation at every trust boundary and fail-closed behavior on infrastructure failures;
- authentication/authorization/tenant scoping and RLS/role scoping preserved;
- bounded work for untrusted input (bytes, entries, timestamps, concurrency, queues) and no unbounded `SCAN`/fan-out without fencing;
- no prototype pollution path (secure JSON parsing), no SSRF bypass, no path traversal;
- revocation/rotation uses authoritative shared state where cross-replica correctness is claimed;
- security scans and gitleaks allowlists are value-scoped and document why each exception exists.

## 5. Testing requirements

- Add a regression test for every behavioral fix; include negative, boundary, race/retry and infrastructure-failure cases where relevant.
- Integration tests requiring Postgres/Redis must be gated by an explicit test URL and run against disposable infrastructure when claimed as passing; report skips separately.
- Verify migrations and schema upgrades (`CREATE/ALTER ... IF NOT EXISTS`) against a disposable database, including old-row compatibility.
- Run full affected suite after merging current main; resolve conflicts semantically while preserving both security controls.

## 6. Deployment and operations gates

- Provision `QTRUST_TENANT_KEY_PEPPER` and `QTRUST_SCAN_TARGET_PEPPER` (>=16 chars) outside explicit local dev; on initial rollout use the previous effective value for label/key continuity. Current tenant key lookup accepts only the current pepper (falling back to the JWT secret when unset), so do not silently replace it: rotate only through a verified dual-read-and-rehash migration or require affected tenants to reissue keys. Scan target labels are one-way HMACs and cannot be rehashed; changing the scan pepper requires an explicit label-segmentation/migration plan.
- Keep production secrets in a secret manager; never commit `.env`.
- For schema/data changes: backup, migration/rehearsal, rollback plan and owner approval; verify indexer readiness/failover and Redis/PG outage behavior.
- Monitor drop/error telemetry (security-event drops, outbox dead letters, indexer fallback, RPC chain verification failures) and alert before relying on durable sinks.
- Production deployment requires owner approval; local tests are not production verification.

## 7. Repository settings the owner must verify

- Protect `main` (and release branches) against force pushes/deletion.
- Require PR review (CODEOWNERS where applicable), CI checks, conversation resolution and up-to-date branch where supported.
- Confirm required workflow names match actual `.github/workflows/*` jobs; never remove required checks to make a PR appear green.
- Configure least-privilege workflow permissions and scan secrets/dependencies continuously.

## 8. Remediation workflow

1. Inventory all open PRs and review threads with `gh`.
2. Classify requests (mandatory security/correctness, reliability, quality, tests, docs, disputed).
3. Reproduce/understand root cause; implement smallest secure fix on the PR's existing source branch.
4. Add regression tests; run focused, full relevant suites, typecheck/lint/build/build-relevant checks.
5. Fetch and merge current `main`; resolve overlap conflicts preserving both controls; rerun.
6. Commit descriptively, verify remote head/ancestry, fast-forward push (no force push).
7. Record verification and remaining blockers in the canonical [#333 remediation tracker](https://github.com/humoge7502/q-trust/pull/333) (`reports/remediation/MASTER_REMEDIATION_TRACKER.md`), not duplicate PR-local reports; request re-review only when checks are green.
8. Escalate owner decisions for merges, closures, production changes and branch protection.
