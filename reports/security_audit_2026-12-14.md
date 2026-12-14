# Q-Trust Security Audit — 2026-12-14

Full-repository security audit and remediation pass. Every number below was
measured against the live GitHub repository (`humoge7502/q-trust`, default
branch `main` at `368c7f1`) and this checkout; nothing is estimated.

## 1. Scope and method

| Surface | How it was checked |
|---|---|
| Dependency advisories | GitHub Dependabot alerts API (open), `npm audit` in `frontend/`, `backend/`, `docs-v2/`, `deploy/demo-estate/package.json` review |
| Static analysis (SAST/SCA/IaC) | GitHub code scanning alerts (CodeQL, Semgrep, Slither, Scorecard, Q-Trust self-scan) |
| Secrets | GitHub secret scanning alerts; local `gitleaks 8.28.0 detect --no-git --config .gitleaks.toml` |
| CI/CD supply chain | Manual review of all 16 workflows: top-level vs job-level `permissions:`, action SHA pinning, `pull_request_target` usage, mutable tool installs |
| Repository settings | GitHub API: secret scanning, push protection, Dependabot security updates, private vulnerability reporting |
| Code gates | Backend vitest (`--testTimeout=120000`), frontend production build, docs-v2 VitePress build, `scripts/verify_metric_consistency.py` |

## 2. Findings at audit start

- **Dependabot:** 12 open alerts (1 high, 9 medium, 2 low) across 4 packages:
  - `dompurify` (docs-v2, lockfile): 1 high `GHSA-hrxw-jjj6-2g2j`, 1 medium `GHSA-qm7q-q8h9-jg8q` — fixed in 3.5.0.
  - `css-what` (frontend, transitive via `@rainbow-me/rainbowkit → @vanilla-extract/css`): 3 medium — fixed in 8.1.0.
  - `minimatch` (backend, transitive via `@stryker-mutator/core`): 2 medium — fixed in 11.0.8 / 11.0.1.
  - `node-forge` (deploy/demo-estate, synthetic demo manifest): 3 medium + 2 low — fixed in 1.4.4.
- **Code scanning:** 99 open alerts.
  - Scorecard `TokenPermissionsID` ×5 (top-level write in `security.yml`, `pqc-scan.yml`, `publish-docker.yml`, `release-drafter.yml`; job-level in `release.yml`).
  - Scorecard `PinnedDependenciesID` ×37 (unhashed `pip install`, Docker base-image tags, `vercel@latest`).
  - Scorecard `BinaryArtifactsID` ×25 (committed model checkpoints and the third-party CryptoAPI-Bench jar corpus).
  - Self-scan `QC-CRYPTO-005` ×26 / `QC-CRYPTO-001` ×2 (intentionally vulnerable fixtures, benchmarks, demo estate).
  - Scorecard `VulnerabilitiesID`, `FuzzingID`, `CodeReviewID`, `CIIBestPracticesID` ×1 each.
- **Secret scanning:** 0 open alerts; push protection already enabled.
- **Repo settings:** private vulnerability reporting was **disabled**.
- **Workflow permissions:** 4 workflows granted write scopes at the top level; `pqc-scan.yml` also held an unused `pull-requests: write`.
- **Mutable tool install:** `vercel-promote.yml` ran `npx --yes vercel@latest` with `VERCEL_TOKEN` in the environment.

## 3. Remediation applied

### 3.1 Dependency advisories (all 12 addressed)

| Package | Change | Result |
|---|---|---|
| `dompurify` | `docs-v2/package.json` override `^3.5.0`; lockfile 3.4.17 → **3.5.1** | `npm audit`: 0 vulnerabilities; `npm run docs:build` passes |
| `css-what` | `frontend/package.json` override `^8.1.0`; lockfile 6.2.2 → **8.1.0** | `npm audit`: 0 vulnerabilities; full `next build` (compile + TypeScript + prerender of 21 routes) passes |
| `minimatch` | `backend/package.json` override `^11.0.12`; both copies deduped to **11.0.13** | `npm audit`: 0 vulnerabilities; backend suite passes |
| `node-forge` | `deploy/demo-estate/package.json` 1.4.1 → **1.4.4** | manifest-only fixture; no lockfile or code references |

### 3.2 Workflow least privilege

Top-level `permissions:` is now `contents: read` in every affected workflow;
write scopes are granted only to the jobs that need them:

- `security.yml`: `security-events: write` moved to `slither` and `codeql` jobs.
- `pqc-scan.yml`: `security-events: write` moved to `pqc-scan` and `network-scan`; unused `pull-requests: write` removed.
- `publish-docker.yml`: `packages: write` moved to the `publish` job.
- `release-drafter.yml`: `contents: write` + `pull-requests: write` moved to `update_release_draft`.
- `docs.yml`: `pages: write` + `id-token: write` moved to the `deploy` job (was also top-level, though not flagged).
- `vercel-promote.yml`: `npx --yes vercel@latest` → `npx --yes vercel@69.1.0`.

### 3.3 Repository settings

- **Private vulnerability reporting: enabled** (public repo; researchers can report privately via GitHub Security Advisories).
- Secret scanning, push protection, Dependabot alerts and Dependabot security updates were already enabled and remain so.
- Attempted to enable `secret_scanning_non_provider_patterns` and `secret_scanning_validity_checks`; the API accepted the request but the settings remained `disabled` (feature/plan gating on this repository). Left as an operator follow-up in the GitHub UI.

## 4. Verification evidence

| Check | Result |
|---|---|
| `npm audit` — frontend (incl. dev) | **0 vulnerabilities** |
| `npm audit` — backend | **0 vulnerabilities** |
| `npm audit` — docs-v2 | **0 vulnerabilities** |
| Backend tests (`vitest run --testTimeout=120000`) | **37 files, 454 passed, 2 skipped** |
| Frontend production build (placeholder WalletConnect ID) | **pass** — compiled, TypeScript clean, 21 routes prerendered |
| docs-v2 build (`vitepress build`) | **pass** |
| Metric consistency gate (`scripts/verify_metric_consistency.py`) | **PASS** |
| `gitleaks detect --no-git --config .gitleaks.toml` | 23 hits, all pre-existing or generated: untracked `frontend/.next/` build output (17) and committed demo PKI fixtures / demo bundle under `hackathon/demo/` (6). **0 hits in files changed by this pass.** |
| Workflow YAML syntax | validated by parsing all 16 workflow files; actionlint runs in CI (`actionlint.yml`) |

## 5. Residual / accepted risks

| Item | Disposition | Rationale |
|---|---|---|
| `release.yml` job-level `contents: write` (Scorecard TokenPermissions) | Accepted | Creating a GitHub Release requires `contents: write`; the permission is already scoped to the single `release` job and the workflow only runs on `v*.*.*` tags. |
| Scorecard `PinnedDependenciesID` — `pip install` not hash-pinned (20 workflow commands) | Accepted for now | Most are local editable installs (`pip install -e ./inspector`) which cannot be hash-pinned; hashing single tools (pip-audit, build, twine) requires a full transitive requirements lock with hashes. CI installs from pinned `actions/setup-python` + PyPI; `pip-audit` gates runtime deps. |
| Scorecard `PinnedDependenciesID` — Docker base images by tag, not digest (9) | Accepted for now | Digests are architecture-specific and churn on every upstream rebuild; Dependabot's `docker` ecosystem entries track these Dockerfiles weekly. `vercel` CLI is now version-pinned (not hash-pinned; npx does not support tarball hashes directly). |
| Scorecard `BinaryArtifactsID` ×25 | Accepted | Committed `.pt` checkpoints are integrity-verified by `scripts/verify_models.sh` in CI (`model-integrity` job); the remaining hits are the third-party `benchmarks/external/CryptoAPI-Bench` corpus used as the scanner's measured baseline. |
| Self-scan `QC-CRYPTO-005` ×26 / `QC-CRYPTO-001` ×2 | Accepted (true positives by design) | Findings are in `inspector/benchmarks`, `benchmarks/external`, `deploy/demo-estate`, and `hackathon/demo` — intentionally vulnerable test fixtures and the synthetic demo estate the scanner is evaluated on. |
| Scorecard `VulnerabilitiesID` (7 existing vulns) | Expected to clear | Derived from OSV against the lockfiles fixed in §3.1; re-evaluated on the next weekly Scorecard run. |
| Scorecard `FuzzingID`, `CodeReviewID`, `CIIBestPracticesID` | Process items | Invariant/fuzz tests exist in `contracts/` (`invariant-fuzz.yml`, `halmos.yml`) but are not wired to an OSS-Fuzz integration; CodeReviewID reflects missing required approving reviews in branch protection; CII badge is an opt-in external registration. |
| `secret_scanning_non_provider_patterns`, `secret_scanning_validity_checks` | Operator follow-up | API PATCH was accepted but did not change state; enable in Settings → Code security if the plan allows. |
| `deploy/demo-estate/package.json` has no lockfile and a placeholder `"tls": "0.0.1"` dependency | Accepted | Synthetic scanner fixture, never installed or executed. |

## 6. Operator-owned follow-ups (cannot be done from this machine)

1. **Rotate leaked credentials:** the Hugging Face token previously exposed in repo history, and the PyPI API token pasted into chat on 2026-12-14 (update the `PYPI_API_TOKEN` repo secret after rotation).
2. **DeFy'27 submission:** team registration + per-member check-in at `checkin.daocommunity.in` (sponsor sign-ups: BharatLiquid, Heap Heap Hurray, Adaption), then Round 1 submission on Unstop before **24 Dec 2026, 23:59 IST** (target 22 Dec).
3. **Vercel redeploy** so `/ledger`, `/passport`, `/pqc-lab` go live (workflow `vercel-promote.yml`, needs a valid `VERCEL_TOKEN`).
4. **Adaption sign-up + fine-tune** and a design-partner LOI for Round 2.
5. **Review open Dependabot PRs** (#192–#201) and community PR #191; the four advisories fixed here should auto-close their Dependabot alerts once merged to `main`.
