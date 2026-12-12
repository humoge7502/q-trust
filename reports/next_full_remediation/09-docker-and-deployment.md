# 09 — Docker & Deployment (Phase K) — BLOCKED, documented (not faked)

## Local verification: BLOCKED

Docker daemon is **down** on this machine (`docker info` fails). No image was built,
run, or health-checked locally in Mission 2. This is reported as a blocker, not papered
over with static-analysis claims.

## CI posture

- `.github/workflows/publish-docker.yml` builds **backend + planner only, on `v*` tags** —
  no PR-time image build exists.
- **Frontend Dockerfile has no CI build at all** (not in the publish matrix).

## Static audit (all three Dockerfiles)

| Image | Base | Install | User | Healthcheck |
|---|---|---|---|---|
| backend | `node:20-bookworm-slim` | `npm ci` (lock) multi-stage | `qtrust` ✓ | ✓ |
| frontend | `node:22-alpine` | `npm ci` multi-stage | `qtrust` ✓ | ✓ |
| planner | `python:3.14-slim` (floating tag) | `pip -r requirements.lock` | `planner` ✓ | ✓ |

All base images are floating tags (no digests); Dependabot docker bumps are configured.
Node skew across product: CI 20/22, images 20/22, PR #98 proposes node:25 (backend).

## Recommendation (owner action, either path)

1. Start Docker locally and build/run all three images (clean-env startup, health,
   graceful shutdown), **or**
2. Approve a PR-time **build-only** (no push) Docker job for all three images in CI.

Until one happens, image correctness rests on Dockerfile inspection + tag-time builds.
Evidence: `evidence/docker-step8.txt`.
