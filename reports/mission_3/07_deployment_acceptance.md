# Mission 3 — 07 Deployment Acceptance (Phase 8)

## Docker / image builds — BLOCKED (daemon down)

`docker info` fails this session (client 29.9.3 present, daemon
unavailable). No image was built locally; nothing is claimed built.
Static state (read this session):

- `backend/Dockerfile`, `planner/Dockerfile` exist.
- CI `publish-docker.yml` triggers on `v*` tags only (backend+planner
  to GHCR) — no PR-time image build, no frontend image in CI.
- A local `docker build backend/` attempt is recorded in
  `evidence/docker-step8.txt` (Mission 2) with the same daemon-down
  result; re-verified still down in Mission 3.

**Verdict: BLOCKED** — owner/CI-machine action to start daemon or tag
a release. Not a code defect found this phase.

## Live deployment — BLOCKED (owner-paused)

Unauthenticated external checks this session:

| URL | Result |
|---|---|
| `https://q-trust.vercel.app/` | **503**, `x-vercel-error: DEPLOYMENT_PAUSED`, body "The deployment is currently unavailable" |
| `https://q-trust.vercel.app/api/health` | 503 (same paused deployment) |
| `https://q-trust.vercel.app/scanner` | 503 (same) |
| Control `https://www.google.com` | 200 (egress healthy; 503 is deployment-specific, not interception) |

No token was requested or used (owner-only per mission rules). The
pause state is an owner-side Vercel setting; unpausing/redeploying is
owner action O-1 (`11_owner_actions.md`). Route-level, version-identity,
and API acceptance checks therefore **cannot be exercised** and are
recorded BLOCKED, not passed.

## CI (PR #187, checked this mission)

30 SUCCESS / 3 SKIPPED (env-gated: Basescan, TLS/SSH scan, Go-live
preflight) / 2 in-progress at last tally, 0 FAILURE — including
**Metric Consistency Gate SUCCESS** after the prose fix. Mission-3
branch CI runs on push of this branch (owner reviews the PR).

## What "deployment acceptance" would require (once unpaused)

1. `GET /` 200 + `/scanner`, `/passport`, `/ledger`, `/pqc-lab`,
   `/v/<seed-id>`, `/certify` render; CSP headers per tier (Mission 2
   evidence pattern).
2. `GET /api/health` (backend behind proxy) 200 with version/build id
   matching the merged commit.
3. Snippet scan via UI shows "Pattern engine · no ML model loaded".
4. HF Space manual inference (Phase 4 owner check).

## Verdicts

| Surface | Verdict |
|---|---|
| Local Docker image build/smoke | BLOCKED (daemon down) |
| Vercel live site/API | BLOCKED (DEPLOYMENT_PAUSED, owner action) |
| CI publish-docker path | NOT VERIFIED (tag-gated; no run exercised) |
| PR #187 CI | PARTIALLY VERIFIED (30✓/3 skip-env/0 fail at tally; 2 checks were in flight) |
