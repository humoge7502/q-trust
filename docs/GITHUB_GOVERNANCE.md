# GitHub Governance

This document records the repository governance model implemented for
`humoge7502/q-trust`. It is intentionally specific to this repository's
branches, workflows, release paths, and current GitHub access level.

## Governance architecture

```text
feature/fix/security/docs branch
        │
        ▼
Pull request to main
  ├─ Conventional title check
  ├─ PR template and linked issue
  ├─ Required CI/security checks
  ├─ Code-owner review (where available)
  └─ Conversation resolution
        │
        ▼
Protected main
  ├─ No direct pushes
  ├─ No force pushes or deletion
  ├─ Linear history recommended
  ├─ Required status checks
  └─ Admin enforcement
        │
        ▼
Controlled release
  ├─ Semantic version tag
  ├─ CHANGELOG.md + release notes
  ├─ GitHub Release and build provenance
  ├─ PyPI controlled environment
  └─ GHCR images after pre-publish verification
```

### Branch model

- `main` is the only long-lived production-ready branch. It is protected by
  the native GitHub branch protection currently configured on the repository.
- Feature, fix, hotfix, security, docs, refactor, test, and chore work uses
  the prefixes documented in [`GIT_WORKFLOW.md`](GIT_WORKFLOW.md).
- A separate `develop` branch is intentionally not required. The repository
  is a pre-release, solo-maintained monorepo; a second integration branch
  would duplicate `main` CI and add release drift without a current need.

### Pull request policy

Every PR targets `main` and should:

- Use a Conventional Commits title. The `PR Title` workflow validates this.
- Fill in [`.github/PULL_REQUEST_TEMPLATE.md`](https://github.com/humoge7502/q-trust/blob/main/.github/PULL_REQUEST_TEMPLATE.md).
- Link relevant issues with `Closes #N` or `Refs #N`.
- Include actual test evidence and security/breaking-change notes.
- Include screenshots for meaningful UI changes and migration notes when
  behavior or data compatibility changes.
- Update documentation where user-visible behavior changes.

### Required checks

The required status-check names are the native GitHub branch-protection
configuration, not a separate hand-maintained list. The authoritative check
names are visible at:

```bash
gh api repos/humoge7502/q-trust/branches/main/protection \
  --jq '.required_status_checks.contexts'
```

The workflows that provide those checks are:

| Workflow | Primary purpose |
| --- | --- |
| `.github/workflows/ci.yml` | Contracts, SDK, inspector, backend, frontend, docs-v2 (VitePress), scanner-service, planner, lint, type checks, E2E, ABI drift |
| `.github/workflows/security.yml` | Slither, Semgrep, CodeQL, pip audits, gitleaks, dev-key guard, model manifest |
| `.github/workflows/pqc-scan.yml` | PQC source and endpoint scans |
| `.github/workflows/actionlint.yml` | Workflow syntax validation |
| `.github/workflows/dependency-review.yml` | Pull-request dependency and license review |
| `.github/workflows/pr-title.yml` | Conventional PR title validation |
| `.github/workflows/scorecard.yml` | OpenSSF Scorecard and SARIF upload |
| `.github/workflows/invariant-fuzz.yml` | Scheduled deep Foundry invariant fuzzing |
| `.github/workflows/halmos.yml` | Symbolic verification for contracts |
| `.github/workflows/mutation.yml` | Certification mutation testing |
| `.github/workflows/docs.yml` | Documentation build and GitHub Pages deployment |
| `.github/workflows/release.yml` | Tag-triggered GitHub Release with attestation |
| `.github/workflows/publish-pypi.yml` | Controlled PyPI publishing |
| `.github/workflows/publish-docker.yml` | GHCR image publishing after verification |
| `.github/workflows/prod-canary.yml` | Manual production canary |
| `.github/workflows/vercel-promote.yml` | Manual promotion of `main` to Vercel production |
| `.github/workflows/release-drafter.yml` | Maintains the draft GitHub Release from merged PR labels |
| `.github/workflows/crypto-gate-selftest.yml` | Manual (dispatch-only) advisory selftest of the composite crypto-gate action |
| `.github/workflows/protection-parity.yml` | Weekly + on-change check that classic branch protection and the `main-protection` ruleset still agree |

All 37 required contexts are backed by a check-run that reports. The original 28
were verified against the check-run list for `main` HEAD. Nine were added later,
each only after it existed and had already reported `success` on a pull request:

- `Docs Build (VitePress)` and `Hosted Scanner Tests` close the two packages
  that previously had no gate at all. Neither reports on `main` until the first
  push after its introducing PR merges, which is why the pull-request evidence
  was the bar for requiring them.
- `Conventional PR Title`, `Dependency Review`, and `Metric Consistency Gate`
  were running and passing on every pull request without ever being required.
  A gate that cannot block a merge is documentation, not a control.
- `Post-Quantum Cryptography Scan (csharp|go|java|python)`. The matrix was
  previously half-promoted — `javascript` and `rust` gated merges while their
  four siblings from the same job did not, so a PQC regression in any
  unpromoted language could merge green.

All 37 carry an explicit `app_id` binding (integration `15368`, the GitHub
Actions app), so the check-run that satisfies each context is the one this
repository's workflows produce; a same-named check-run from any other app cannot
satisfy it. `CodeQL` and `qtrust-inspector` are deliberately **not** required:
they are code-scanning app results, not workflow jobs, so their names are
produced outside this repository and a rename would deadlock every pull request
with no repo-side fix. `CodeQL Analysis (python)` and
`CodeQL Analysis (javascript-typescript)` are required and already gate the
analysis itself.

### Guardrail redundancy, and how it is kept honest

`main` is enforced by **two independent mechanisms at once**: classic branch
protection and the `main-protection` ruleset (id `30411220`). Either one alone
can block a merge, which is the point — neither is a single point of failure.

That redundancy has its own failure mode. The two configurations do not know
about each other, so editing one and forgetting the other leaves the weaker
policy silently in force: a required check removed from the ruleset still gates
through classic protection, while one added only to classic never gates at all
once it is later removed there. Neither GitHub nor any other check in this
repository would notice.

`.github/workflows/protection-parity.yml` runs
[`scripts/check_protection_parity.py`](https://github.com/humoge7502/q-trust/blob/main/scripts/check_protection_parity.py)
weekly, on pushes to `main` that touch the workflow or the comparator, and
on pull requests touching either file. Pull-request runs execute only the
offline selftest: the live comparison is skipped on pull requests (and on
any non-`main` ref) even when a token is configured, so a PR run is never a
live protection audit.
It compares the two configurations field by field — required contexts and their
`app_id` bindings, strict mode, review count, stale-review dismissal,
code-owner review, last-push approval, thread resolution, linear history,
force-push and deletion policy, and admin bypass — and fails on any difference,
naming each one.

The comparator runs its own **offline selftest first**, which feeds it a
matching pair (must report zero findings) and a deliberately drifted pair (must
report the dropped check and the added bypass actor). A comparator that always
reports parity is indistinguishable from a healthy repository, so the selftest
is what makes its verdict meaningful.

**This check cannot authenticate with `GITHUB_TOKEN`.** GitHub Actions has no
`administration` permission scope, so `/branches/{branch}/protection` and
`/rulesets` reject the workflow token regardless of what `permissions:` asks
for. It needs a PAT or GitHub App token with repository **Administration:
read**, stored as the `PROTECTION_PARITY_TOKEN` secret. Until that secret
exists, the workflow runs the selftest and then **reports parity as
UNVERIFIED** — it does not claim the two configurations agree.

`Guardrails Agree (classic + ruleset)` is deliberately **not** in the required
list and must not be added while the secret is absent. Without the secret a
push to `main` exits `0` (it reports *not verified* rather than failing),
while scheduled and manually dispatched runs exit `1`, because an audit run
that silently passes verifies nothing. Requiring it today would add a
context that passes on pushes without verifying anything. That
is the one kind of gate worse than no gate: it reads as enforcement in the
branch-protection UI while enforcing nothing. Promote it only after a run with
a live token has reported parity; see Manual owner action 7.

Two naming details matter when adding new required checks:

- Matrix jobs use a bare `jobs.<id>.name`, and GitHub appends the matrix value,
  producing names such as `CodeQL Analysis (python)`,
  `Post-Quantum Cryptography Scan (rust)`, and
  `Python Dependency Audit (inspector)`. Requiring the bare name would never
  match.
- Trigger-conditional jobs (`Basescan Contract Verification` on `main` pushes,
  `Go-live Preflight (No Placeholders)` on release tags, `TLS/SSH Endpoint
  Scan`) emit a check-run that reports as *skipped* when their condition is
  not met. A skipped check-run is still reported and does not block the merge,
  whereas a workflow that never triggers produces no check-run at all and
  leaves the required check pending forever.

Before adding a required context, confirm the exact name appears for a commit
on the target branch:

```bash
gh api "repos/humoge7502/q-trust/commits/$(gh api repos/humoge7502/q-trust/commits/main --jq .sha)/check-runs?per_page=100" \
  --jq '.check_runs[].name' | sort -u
```

## Security governance

The following GitHub-native protections are configured on this repository:

- Secret scanning: enabled.
- Secret scanning push protection: enabled.
- Dependabot security updates: enabled (automated security fixes on). They run
  on a separate Dependabot pipeline: this configuration's
  `open-pull-requests-limit`, weekly schedule, 7-day cooldown, and
  `applies-to: version-updates` groups do not cap or delay them, and GitHub
  applies its own fixed open-PR limit to security updates.
- Dependabot version updates: enabled via `.github/dependabot.yml`; one entry
  per ecosystem (GitHub Actions, npm, pip, Docker, Docker Compose) lists every
  first-party directory in `directories` (or `directory` for the single Docker
  Compose root), collapses same-ecosystem locations into one update job, and
  groups minor/patch updates by dependency name across directories
  (`group-by: dependency-name`), with majors left individual. Each entry is
  capped at `open-pull-requests-limit: 1` with a 7-day cooldown, so at most 5
  version-update PRs are open repo-wide; weekly schedules are staggered
  Monday-Thursday (Docker and Docker Compose share Thursday at distinct times).
  `tests/test_dependabot_coverage.py` fails if a first-party manifest loses
  coverage or these limits, grouping, stagger, cooldown, and version-update-only
  group rules drift. Covered directories: npm (`backend`, `frontend`, `docs-v2`,
  `deploy/demo-estate`), pip (`deploy/demo-estate`, `inspector`, `planner`,
  `planner-service`, `scanner-service`, `sdk`, `services/ml-inference`), Docker
  (`backend`, `frontend`, `planner`, `services/ml-inference`), Docker Compose
  (`/`), and GitHub Actions (`/` for the root action and workflows, plus
  `/.github`, `/.github/actions/qtrust-scan` and `/cbom-action` for the nested
  composite actions). Foundry (`contracts/foundry.lock`) is not a Dependabot
  ecosystem, `benchmarks/external/**` is vendored benchmark fixture data, and
  `brag-output/**/package.json` declares no dependencies.
- Private vulnerability reporting: enabled; see
  [`SECURITY.md`](https://github.com/humoge7502/q-trust/blob/main/SECURITY.md).
- Workflow token default: read-only (`default_workflow_permissions: read`).
- Fork pull-request approval policy: `first_time_contributors` — workflows
  triggered by a first-time contributor require maintainer approval before
  they run. Separately, `can_approve_pull_request_reviews` is false, so the
  workflow token cannot approve pull requests.
- GitHub Actions are SHA-pinned in workflows; trailing version comments
  document the pinned release and are updated with the action refs.
- Pull-request dependency review runs in `.github/workflows/dependency-review.yml`.

- Actions SHA-pinning policy: **enforced** (`sha_pinning_required=true`,
  verified by read-back). Enabling it blocked nothing: an audit of every
  `uses:` ref in the workflow directory found 29 distinct full-commit-SHA refs
  plus one local `./` action, and zero tag or branch refs.
- `pypi` environment: has a `required_reviewers` protection rule naming the
  repository owner. `prevent_self_review` is deliberately `false` — with a
  single maintainer, requiring a second reviewer would deadlock every publish.
  The rule records intent and blocks a role-less token; it does not add a
  second human.
- Signed commits: not required (`required_signatures.enabled=false`) because
  current commits and contributors do not consistently sign commits. At the
  time of writing, `git log -1 --format='%G?'` reports `N` (no signature) on
  every commit of this branch; requiring signatures today would block every PR.
  Do not pin a commit SHA here as evidence — it goes stale at the next commit.
  Re-check with the command above rather than trusting a recorded hash.
- The `github-pages` environment allows custom branch policies; keep
  `main` as the deployment source.

Two settings are **not writable through the REST API** and need the Settings
UI. Both were probed with correctly-formed nested JSON and both returned
`HTTP 200` while the authoritative read-back was unchanged:

- Secret scanning validity checks: disabled. `secret_scanning_validity_checks`
  does not appear in the `security_and_analysis` object of GitHub's own
  OpenAPI response schema, so the field is accepted and silently discarded.
- Secret scanning non-provider patterns: disabled. This field *is* in the
  schema, and the PATCH echoes back the requested value, but the value never
  persists. A control PATCH against an already-enabled field
  (`push_protection`) echoed `enabled` correctly, which rules out a dead
  request path — the write is accepted and ignored.

Report both as **unconfigured**, never as configured. They are owner actions in
Settings → Code security, not repository code.

One piece of residue is also UI-only: `.github/workflows/tmp-vercel-token-probe.yml`
exists in no branch, but GitHub retains an orphaned workflow object for it (id
`450453494`). It is now `disabled_manually`; the object cannot be deleted
through the API (`DELETE` returns 404) and only the Actions UI can remove it.

## Release governance

Releases use semantic versioning and are tag-driven:

1. Update `CHANGELOG.md` under a dated version section.
2. Update `sdk/pyproject.toml` and `inspector/pyproject.toml` versions when
   those packages are part of the release.
3. Create and push a `vX.Y.Z` tag from `main`.
4. `release.yml` is intended to extract the matching `CHANGELOG.md` section,
   build the source distribution/wheel, create provenance attestations, and
   publish the GitHub Release. **Known blocker:** its build step runs
   `python -m build` at the repository root, which has no `pyproject.toml` or
   `setup.py`, so it currently stops before attestation or publication. The
   working alternative is to build each package from its own directory
   (`sdk/` and `inspector/` both carry a `pyproject.toml`), as
   `publish-pypi.yml` does.
5. Publishing a GitHub Release does **not** start `publish-pypi.yml` when the
   release is created by `release.yml`: that workflow supplies no token
   replacement, so the release is created with `GITHUB_TOKEN`, and events
   created with `GITHUB_TOKEN` do not trigger other workflows. Start PyPI
   publishing explicitly instead: Actions → **Publish to PyPI** → Run
   workflow, selecting the release tag as the ref. Docker images are
   published by `publish-docker.yml` only after its pre-publish verification
   job passes.

No feature-branch push deploys to production. `vercel-promote.yml` and
`prod-canary.yml` are manual workflows, and production promotion is restricted
to `main`.

## AI-agent governance

The repository-level instructions for AI coding agents live in
[`AGENTS.md`](https://github.com/humoge7502/q-trust/blob/main/AGENTS.md), with
[`CLAUDE.md`](https://github.com/humoge7502/q-trust/blob/main/CLAUDE.md) and
[`GEMINI.md`](https://github.com/humoge7502/q-trust/blob/main/GEMINI.md) as
pointers. Agents must:

- Never commit directly to `main`, force-push, or bypass branch protections.
- Never disable CI checks, remove tests, or weaken security gates to make a
  PR pass.
- Never expose secrets or read `.env` contents.
- Run applicable tests before proposing changes and review their own diff.
- Keep changes focused and avoid unrelated modifications.
- Never claim tests or deployments passed unless they were actually run.
- Never deploy to production or merge without satisfying repository policy.

Agents should work on isolated feature branches and submit changes through
pull requests.

These seven rules are mirrored in [`AGENTS.md`](https://github.com/humoge7502/q-trust/blob/main/AGENTS.md) under
**Safety rules (non-negotiable)**, which is the canonical copy that agents
actually load. This list and that section must be updated together — the
rules here are a summary for reviewers, not a second source of truth. If the
two ever disagree, `AGENTS.md` wins and this list is the thing that is wrong.

## Manual owner actions

Some settings are repository-owner or GitHub-plan actions and cannot be
changed by a workflow or by repository code. At minimum, confirm:

1. Review the `main-protection` ruleset (Settings → Rules → Rulesets, id
   `30411220`). It exists and is active; it is not an action item. Two of its
   parameters are policy choices rather than facts and are safe to change:
   `allowed_merge_methods` currently permits `merge`, `squash`, and `rebase`,
   and `require_last_push_approval` is false. Classic protection expressed no
   opinion on either.
2. `pypi` environment: a required-reviewer rule already exists (Settings →
   Environments → pypi). Review it, but there is nothing to add — see the note
   in Security governance for why `prevent_self_review` must stay `false`.
3. Whether the GitHub plan supports required signed commits and whether the
   contributor set can sign reliably before enabling them.
4. Enable secret scanning validity checks and non-provider patterns in
   Settings → Code security. The REST API accepts both and discards them, so
   the UI is the only path.
5. Confirm branch protection's required checks are limited to jobs that
   reliably run on pull requests, and adjust any conditional checks before
   requiring them.
6. Delete the orphaned `TMP Vercel Token Probe` workflow object (id
   `450453494`) from the Actions UI if the listing should stay clean. It is
   already disabled and runs nothing.
7. Add the `PROTECTION_PARITY_TOKEN` secret (Settings → Secrets and variables →
   Actions) with a token carrying repository **Administration: read**. Until
   it exists, `Protection Parity` runs its selftest and reports guardrail
   parity as **UNVERIFIED** — it cannot confirm the two configurations agree.
   `GITHUB_TOKEN` cannot substitute: Actions has no `administration` scope.
   Two distinctions matter once it exists: without the secret, push runs
   exit `0` with an UNVERIFIED report while scheduled/dispatched runs exit
   `1` — treat that scheduled failure as the expected "not configured"
   signal, not as a comparator finding. And move the credential out of
   repository secrets into a GitHub Environment whose deployment branch
   policy allows only `main`, so same-repository PR workflows can never
   read it; until then the workflow restricts the live step to the `main`
   ref and keeps the token out of every other step.
