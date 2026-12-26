# ADR 0007 — Monorepo ownership and stable integration roots

**Status:** Proposed (Phase 4, owner review required)

## Context

Q-Trust has independently deployed applications, hosted-compute services,
published Python libraries and research pipelines. Grouping these by
responsibility is desirable, but physical roots are also integration
contracts: Vercel project root settings can live outside Git, Render and
Docker refer to build contexts, public Git installs use subdirectory paths,
and research paths are recorded by DVC and prior evidence.

## Decision

Define the owner boundaries in
[`scripts/component-boundaries.json`](https://github.com/humoge7502/q-trust/blob/main/scripts/component-boundaries.json).
A component has exactly one owning root, a reviewed path policy, and
tracked entry points. The root layout manifest remains authoritative for
other repository-wide files.

| Boundary | Current component roots | Path contract |
| --- | --- | --- |
| Applications | `frontend/`, `backend/` | Vercel roots, Render/Docker build and CI cache paths |
| Hosted services | `services/ml-inference/`, `scanner-service/`, `planner-service/`, `planner/` | Compose, Vercel, Render, model parity and Python imports |
| Published libraries | `sdk/`, `inspector/`, `qtrust_common/` (shared import root) | PyPI and Git installs, package/import identities, vendored consumers |
| Research | `qtrust/`, `qtrust_ai/`, `qtrust_data/`, `qtrust_bench/` | DVC, model/data lineage, imports and reproducible benchmarks |
| Integrations | `contracts/`, `cbom-action/` | Foundry submodules and published action paths |
| Infrastructure | `deploy/`, `ops/` | Operator commands, Compose mounts |

Keep new hosted compute components under `services/` with an explicit
manifest entry. Use the owning subsystem for tests, dependencies, and build
configuration. Shared automation remains in `scripts/` for Phase 5.

### Implemented move

The repository-defined Compose inference service is moved
`ml-inference/ → services/ml-inference/`. Its Dockerfile, application,
requirements and test source remain byte-identical. Compose still uses
the **same** service DNS name `ml-inference`, image, port, model and strict
auth settings; only the repository-relative context changes. The existing
CI test job, dependency manifest discovery and CODEOWNERS paths are updated.
The backend root build does not consume this service's source, so the new
service directory is excluded from the backend root context; its own
nested build context remains available.

Historical audit/checkpoint documents that cite the previous source path
are retained as historical evidence; new instructions use the new path.

### Why other roots are pinned

Do not introduce aliases or symlinks merely to make the repository tree
look smaller. Git subdirectory URLs, Windows clones and hosted build
contexts must continue to resolve real entry points. In particular, a
physical `apps/` or `packages/` migration requires the owner to confirm
external root-directory settings and the public installation contract.
The logical design is established here without assuming those settings
can be edited from Git.

## Validation and merge gates

- Run the existing layout and artifact inventory checks and
  `python scripts/check_component_boundaries.py`. The latter verifies
  tracked entry points, unique component roots, the managed services group
  and selected configuration lines in the Git index. It is a structural
  tripwire, not a semantic YAML validator or proof of deployment.
- Run the inference contract tests using the same light dependencies as
  the existing CI job; they do not download models.
- Before merging, validate a Compose build and smoke test in a clean
  environment using approved test settings. Never weaken strict model
  revision or authentication to make the build pass.
- For any remaining physical root relocation, update external project
  roots with the owner, package entry points, imports, CI paths/caches,
  Docker COPY and context paths, Render/Vercel configs, dependency
  automation, published URLs and reproducibility manifests together.
  Prove packaging and deployment parity before merge.

## Consequences

The first service now has a canonical grouped source path and new
services cannot appear in that group without review. Existing public
entry points and security boundaries remain stable. Full physical
relocation of externally rooted applications and packages is outside this
safe change until the stated prerequisites are satisfied. Roll back the
inference move by reverting the PR as one unit; no data or runtime
identity migration is needed.
