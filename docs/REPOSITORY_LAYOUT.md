# Repository layout and artifact policy

Q-Trust is a polyglot monorepo. A single repository does not require every
project concern to be placed at its root.

## Current ownership boundaries

| Concern | Current owning paths |
| --- | --- |
| Web application and API | `frontend/`, `backend/` |
| Hosted compute | `scanner-service/`, `planner-service/`, `services/ml-inference/` |
| Python libraries and planner | `sdk/`, `inspector/`, `planner/`, `qtrust_common/` |
| ML factory, detection and experiments | `qtrust/`, `qtrust_ai/`, `qtrust_data/`, `qtrust_bench/` |
| Smart contracts and integrations | `contracts/`, `cbom-action/`, root `action.yml` |
| Operational infrastructure | `deploy/`, `ops/`, root Compose and Render configurations |
| Public documentation | `docs/` (current production), `docs-v2/` (staged migration) |
| Research and reproducibility | `research/`, `paper/`, `benchmarks/` |
| Historical engineering evidence | `reports/`, including `reports/project-history/` |
| Demonstrations and growth | `showcase/`, `pilot/`, `growth/`, `brag-output/`, frozen `hackathon/` |
| Shared automation and verification | `scripts/`, `tests/`, `.github/` |

See [ADR 0007](https://github.com/humoge7502/q-trust/blob/main/docs/adr/0007-monorepo-boundaries.md) for the architecture boundary
policy, the relocated Compose service and the protected external entry points.

Prefer a subsystem's own tests and scripts for code that belongs to that
subsystem. Use root scripts only for cross-cutting automation and release checks.
Keep the existing package, deployment and published integration entry points
stable until their consumers can migrate together.

## Root entry policy

The root is for repository-wide entry points: the primary README, contribution
and security policies, supported project registers, agent instructions, tool
configuration, checksums and deployment manifests. New planning documents,
audit results, experiment notes and marketing content belong in their owning
directories, not alongside the root README.

Run from a checkout:

```sh
python scripts/check_repository_layout.py
python -m unittest discover -s tests -p test_repository_layout.py
```

The checker compares the tracked root files and directories in the Git index to
`scripts/repository-root-layout.txt`. It intentionally ignores untracked local
work and does not inspect file contents. New root entries require updating the
manifest with a justified, reviewed change. Remove obsolete entries when
relocating a root path. The separate Repository Layout workflow runs on PRs and
pushes to main; a repository administrator can make its check required after
review without changing or replacing existing security gates.

Phase 5 categorizes shared automation in the [script catalog](https://github.com/humoge7502/q-trust/blob/main/scripts/README.md),
relocates subsystem-specific implementations, and preserves existing CLI paths
with compatibility forwarding entry points.

## Artifacts and evidence

- Treat historical mission packages and frozen competition materials as
  immutable; use a new directory or add a new document for new evidence.
- Keep code, manifests, small deterministic fixtures and necessary packaged
  runtime assets in Git. Never remove a licensed or reproducibility-critical
  artifact simply because it is large.
- Use content-addressed or versioned artifact storage for future bulky media,
  model weights and benchmark corpora when practical. Record checksums, source,
  version, license and retrieval instructions; verify retrieval from a clean
  checkout in CI before deleting any existing copy.
- Do not commit build caches, credentials, ad hoc logs or temporary screenshots.
  Existing ignore and pre-commit policies still apply.
- Exclude non-runtime material from root Docker build contexts. Test both
  development and production build contexts before changing their boundaries.

See [Artifact management](ARTIFACT_MANAGEMENT.md) for the inventory, checksum
policy and canonical media paths.

## Staged consolidation

Phase 1 categorizes root-level reports and plans while leaving runtime package
paths and historical mission evidence intact. It also introduces the root
layout checker and excludes reports/staged docs from the root Docker context.

Phase 2 inventories large Git objects, removes two identical rendered media
copies, and checks future changes in CI. External storage migration remains
subject to the owner-approved retrieval and validation gates above.

Phase 3 generates the complete navigated reference from canonical Markdown in
`docs/` and creates a non-deploying compatibility candidate. The legacy site
remains intact at existing URLs. See `docs-v2/MIGRATION.md` for owner-approved
cutover, redirects and rollback before retiring MkDocs.

Further work requires separate, reviewable pull requests:

1. Establish app/service/library boundaries in an architectural decision
   record. For each migration update imports, lockfiles, CI paths and caches,
   Docker COPY/build contexts, Render/Vercel configs, deployed integration
   paths, scripts and published package entry points in one PR. Prove packaging,
   clean-clone reproducibility and deployment parity before merging.
2. Continue reviewing multi-component automation and versioned reproducibility
   commands before any further movement or retirement. The Phase 5 catalog
   and compatibility entry points preserve existing invocations.

The intended result is a leaner root with stable, independently testable
subsystems. Layout changes alone are not evidence of production readiness.
