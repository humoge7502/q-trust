# Git Workflow

This document is the developer-facing workflow for `humoge7502/q-trust`.
It describes the actual protected `main` branch, CI checks, review rules,
merge policy, and release process in this repository.

## 1. Clone the repository

```bash
git clone https://github.com/humoge7502/q-trust.git
cd q-trust
git remote -v
```

External contributors should fork the repository, add `upstream`, and work
from their fork. Maintainers with write access should branch directly in the
repository when collaborating.

```bash
# Fork workflow (external contributors)
git clone https://github.com/<your-username>/q-trust.git
cd q-trust
git remote add upstream https://github.com/humoge7502/q-trust.git
git fetch upstream
git checkout main
git merge --ff-only upstream/main
```

## 2. Create a feature branch

Never develop directly on `main`. Branch from the latest `main`:

```bash
git fetch origin
git checkout main
git pull --ff-only origin main
git checkout -b feature/<short-slug>
```

Use one of these prefixes:

| Prefix | Use |
| --- | --- |
| `feature/` | New capability |
| `fix/` | Bug fix |
| `hotfix/` | Urgent production fix |
| `security/` | Security hardening or remediation |
| `docs/` | Documentation-only change |
| `refactor/` | Behavior-preserving restructuring |
| `test/` | Test coverage or test infrastructure |
| `chore/` | Tooling, dependencies, or maintenance |

`develop` is not used by this repository. `main` is the single integration
and production-ready branch; feature work reaches it through pull requests.

## 3. Make changes

- Keep the change focused and avoid unrelated edits.
- Read [`AGENTS.md`](https://github.com/humoge7502/q-trust/blob/main/AGENTS.md)
  before changing architecture, contracts, security-sensitive code, or test
  baselines.
- Do not commit `.env`, private keys, API tokens, or generated local state.
- Update `docs/`, `docs-v2/`, `README.md`, or API documentation when behavior,
  endpoints, environment variables, or contract events change.
- Add or update tests for behavior changes. Do not remove tests to make CI pass.
- For contract changes, keep UUPS storage layout compatible unless the change
  is explicitly a migration and the storage snapshot is intentionally updated.

## 4. Commit

Use Conventional Commits:

```text
type(scope): description
```

Supported types are `feat`, `fix`, `docs`, `style`, `refactor`, `perf`,
`test`, `build`, `ci`, `chore`, and `revert`. Examples:

```text
feat(crypto): add post-quantum algorithm detection
fix(auth): validate token expiration
test(migration): add dependency scanning tests
docs(api): update migration engine documentation
chore(deps): update vulnerable dependency
```

Stage and inspect before committing:

```bash
git status --short
git diff --check
git add <files>
git diff --cached --check
git commit -m "feat(scope): concise description"
```

Run the relevant tests locally before pushing. See
[CONTRIBUTING.md](https://github.com/humoge7502/q-trust/blob/main/CONTRIBUTING.md)
for subsystem commands.

## 5. Push

```bash
git push -u origin feature/<short-slug>
```

Never force-push a protected branch. Do not rewrite shared branches without
owner coordination. Pull requests use the repository PR template and must
describe testing evidence, security impact, breaking changes, documentation
impact, and migration notes.

## 6. Create a pull request

Open a PR against `main` and fill in
[`.github/PULL_REQUEST_TEMPLATE.md`](https://github.com/humoge7502/q-trust/blob/main/.github/PULL_REQUEST_TEMPLATE.md).

Every PR should include:

- A meaningful Conventional Commits title.
- What changed and why.
- Linked issues using `Closes #N` or `Refs #N` where applicable.
- The subsystem checklist and exact test evidence.
- Security impact and any secret-handling implications.
- Breaking changes and migration notes, or `None`.
- Screenshots for meaningful UI changes.
- Documentation updates where required.

Draft PRs are welcome for early feedback. Mark a PR ready for review only
after the checks are green and the template is complete.

## 7. CI checks

CI runs automatically for pull requests targeting `main` and for pushes to
`main`. The authoritative checks are the GitHub Actions workflows in
`.github/workflows/` and the required checks configured on `main` in GitHub
branch protection/rulesets.

Core gates include:

- `Solidity Tests`
- `Python SDK Tests`
- `Property-Based Tests (Hypothesis)`
- `Inspector Tests`
- `Backend Build & Test`
- `Frontend Build`
- `Frontend E2E (Playwright)`
- `Docs Build (VitePress)`
- `Hosted Scanner Tests`
- `Planner Tests (GNN + RL)`
- `AI Intelligence Layer Tests`
- `Metric Consistency Gate`
- `Python Lint (ruff — pinned rule contract)`
- `SDK Type Check (mypy — strict)`
- `ABI Bindings Match Forge Artifacts`
- `Slither Solidity Analysis`
- `Semgrep SAST`
- `CodeQL Analysis (javascript-typescript)`
- `CodeQL Analysis (python)`
- `Python Dependency Audit (inspector)`
- `Python Dependency Audit (sdk)`
- `Dependency Review`
- `Secret Scanning (gitleaks)`
- `Reject Known Dev Keys Outside Tests`
- `Verify .pt Checkpoint Manifest`
- `Post-Quantum Cryptography Scan (csharp)`
- `Post-Quantum Cryptography Scan (go)`
- `Post-Quantum Cryptography Scan (java)`
- `Post-Quantum Cryptography Scan (javascript)`
- `Post-Quantum Cryptography Scan (python)`
- `Post-Quantum Cryptography Scan (rust)`
- `Generate PQC Report`
- `Conventional PR Title`
- `Validate GitHub Workflows`

That list is the full set of required contexts enforced on `main`, currently
37. It is not illustrative — dropping one from this document does not drop it
from the policy, and a PR that fails any of them cannot merge. The live
authority is always GitHub's own configuration; use
[`docs/GITHUB_GOVERNANCE.md`](GITHUB_GOVERNANCE.md) for how the required set is
mirrored across classic branch protection and the `main-protection` ruleset,
and for the check that keeps the two in step.

Some workflows are intentionally conditional or scheduled:

- `Basescan Contract Verification` runs on `main` pushes only.
- `Go-live Preflight (No Placeholders)` runs on release tags.
- `TLS/SSH Endpoint Scan` runs when its target configuration is present.
- `Invariant Fuzz (nightly)` and `Mutation Gate` run on schedules and
  workflow dispatch; mutation testing also runs for certification-related PRs.

If a check fails, inspect the failing job log and fix the underlying issue.
Do not disable a gate, remove a test, or bypass branch protection to make a
PR pass. Re-run a workflow only when the failure is clearly infrastructure or
a transient external dependency.

## 8. Review and approval

`main` requires a pull request, at least one approval, code-owner review,
conversation resolution, and all required status checks. Reviewers should use
[`.github/REVIEW_CHECKLIST.md`](https://github.com/humoge7502/q-trust/blob/main/.github/REVIEW_CHECKLIST.md).

For a solo-maintained change, the repository owner still opens a PR and lets
required checks pass before merging. A second human reviewer is requested
whenever a collaborator is available; the owner must not create a second
identity or bypass the protection merely to manufacture an approval.

Reviewers should focus on correctness, security, tests, measured claims, and
migration safety. Resolve every review conversation before merging.

## 9. Merge

Use a squash merge for a focused feature branch unless a different history
is explicitly required. The PR title becomes the merge commit subject and
should remain Conventional Commits compliant.

Before merging, confirm:

```bash
gh pr view <number> --json reviewDecision,mergeStateStatus,statusCheckRollup
```

The PR must be mergeable, have the required approval, have no unresolved
conversations, and have all required checks green. Do not merge with failing
required checks. Do not use administrator bypass for routine changes.

## 10. Release

Releases are tag-driven and controlled:

1. Merge approved changes to `main`.
2. Update `CHANGELOG.md` and package versions where applicable.
3. Create a semantic version tag from `main`, for example `v2.3.0`.
4. Push the tag.
5. Review the tag-triggered workflows:
   - `release.yml` is intended to build, attest, and publish the GitHub
     Release, but its root-level `python -m build` step currently has no
     root `pyproject.toml`/`setup.py` to build from and stops before
     publication; build the packages from `sdk/` and `inspector/` instead
     (see `docs/GITHUB_GOVERNANCE.md`, Release governance).
   - `publish-pypi.yml` publishes `qtrust-sdk` and `qtrust-inspector`. A
     release created by `release.yml` does not trigger it (it is created
     with `GITHUB_TOKEN`, whose events do not start other workflows), so
     dispatch it manually from the release tag.
   - `publish-docker.yml` publishes backend and planner images to GHCR on
     version tags, after pre-publish verification.
6. Complete the relevant checks in
   [`RELEASE_CHECKLIST.md`](https://github.com/humoge7502/q-trust/blob/main/RELEASE_CHECKLIST.md).

Production deployments are not automatic on a feature-branch push. The
`vercel-promote.yml` workflow is manually dispatched and deploys `main` only;
the `pypi` environment is the controlled publishing environment. See
[`docs/GITHUB_GOVERNANCE.md`](GITHUB_GOVERNANCE.md) for the full governance
architecture and manual owner actions.

## Quick command reference

```bash
# Start work
git fetch origin && git checkout main && git pull --ff-only origin main
git checkout -b feature/my-change

# Commit and push
git add <files>
git commit -m "feat(scope): describe the change"
git push -u origin feature/my-change

# Open and inspect the PR
gh pr create --base main --fill
gh pr checks --watch
gh pr view --json reviewDecision,mergeStateStatus,statusCheckRollup

# Merge after approval and green checks
gh pr merge --squash --delete-branch
```
