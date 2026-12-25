# Project Factory Benchmark — Q-Trust (2026-12-21)

First serious factory benchmark run: existing repo mapped against factory stages, with live security scans.

## Snapshot
- Repo: C:\Users\shubh\Qtrust · branch: main · dirty files: 34 (uncommitted work in tree)
- Stack signals: frontend/package.json ✓ · .github/workflows ✓ · docker-compose ✓ · pytest.ini ✓ · pre-commit + .gitleaks.toml + .semgrepignore already present

## Live scan evidence (this run)
- **Gitleaks** (working tree, redacted): scanned 139.22 MB in 2.16s — **no leaks found**
- **Bandit** on `qtrust_common/` (core Python lib): completed, **no findings output** (quiet mode)

## Stage mapping (existing artifacts → factory stages)
| Factory stage | Existing evidence in repo | Status |
|---|---|---|
| Research | research/, paper/, DATASETS.md, EXPERIMENTS.md | PASS (present) |
| Market validation | BUSINESS_MODEL.md, growth/GROWTH_PLAN_2026-10-23.md, growth/ | PASS (present, dated) |
| Requirements | PRODUCT.md, DESIGN.md | PASS |
| Architecture | docs/, docs-v2/, contracts/, openapi.json | PASS |
| Design | frontend/, .hallmark/, DESIGN.md | PASS |
| Implementation | backend/, frontend/, qtrust_*/ services, docker-compose | IN PROGRESS (34 dirty files) |
| Testing | tests/, pytest.ini, benchmarks/ | PARTIAL — run full suite via factory Stage 7 |
| Security audit | SECURITY.md, .gitleaks.toml, cbom-action/, this benchmark's scans | PASS for secrets; Semgrep blocked locally by Windows App Control — run in CI |
| Performance | benchmarks/, docker-compose.gpu.yml | PARTIAL |
| Deployment | deploy/, ops/, render.yaml, RELEASE_CHECKLIST.md | PARTIAL — verify staging per factory Stage 10 |
| Documentation | README.md, mkdocs.yml, docs/ | PASS |
| Launch prep | DEFY27_SUBMISSION.md, showcase/, brag-output/ | PARTIAL |

## Factory gaps found by the benchmark
1. 34 uncommitted files on `main` — factory rule: work on a task branch (checkpoint commits per TDD stages).
2. Semgrep/Trivy/Helm executables blocked by Windows Application Control → move those scans to CI (template: ~/.ecc/templates/quality-gate/ci-quality.yml) or WSL once installed.
3. No `.ecc/project-state.md` existed — created by this benchmark as the factory state file going forward.
4. Visual QA baselines not wired — adopt `~/.ecc/templates/quality-gate/visual-qa.spec.ts` for frontend routes.

## Verdict
Foundation stages (research→docs) are strong and pre-date the factory; the factory now governs the remaining loop: commit hygiene → full test run → CI security gates → staging verification → launch prep. Next factory action on Q-Trust: Stage 7 full test + Stage 8 CI audit.
