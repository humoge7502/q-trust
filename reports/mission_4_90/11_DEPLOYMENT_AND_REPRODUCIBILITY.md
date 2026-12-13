# Q-Trust — Deployment & Reproducibility (Mission 4, Phase 8)

## The problem (R-8: laptop-dependent demo)

Before this mission, the only working deployment topology required the
developer's laptop to stay on: Docker indexer + Python scanner + ML bridge
+ planner were exposed through Cloudflare quick tunnels, and the hosted
Vercel API proxied to them (`deploy/STATUS.md` "Known limitations"). A
judge opening the site with the laptop off met proxy errors. That is the
opposite of laptop-independent.

## What shipped

### 1. Demo profile — `docker-compose.demo.yml`

Layered over the production compose file:

```bash
docker compose -f docker-compose.yml -f docker-compose.demo.yml up -d --build
```

- Backend runs with **in-memory stores** (`QTRUST_PG_URL=` /
  `QTRUST_REDIS_URL=` empty → documented local-dev fallback). Postgres,
  Redis, planner, and the observability stack are not on the required
  path; planner-backed routes report unavailable instead of faking.
- Frontend proxy holds **no server admin key** — operator routes stay
  closed; public read/compute routes work through the default-deny proxy.
- Zero secrets needed (`cp .env.example .env` suffices; every demo value
  has a safe default). Frontend build args default contract addresses to
  zero, so chain panels say "not configured" honestly.

Honest limits (also in the runbook): in-memory state clears on restart
(demo-correct, production-wrong); the backend image bundles CPU torch for
the inspector, so cold builds are large/slow — a build-time cost only.

### 2. Runbook — `docs/DEMO_RUNBOOK.md`

Clean-checkout commands (Docker and no-Docker paths), health checks, the
6-minute wallet-free judge story, a failure-behavior table ("what you
will actually see"), and an explicit list of what is NOT in the demo
(owner-gated live anchoring).

### 3. Standalone reproducibility artifacts

- **Verifier CLI** (§06): `dist/scripts/verify-assessment.js` — runs with
  node alone + fixture files; exit-coded verdicts.
- **Multi-engine runner** (§10): pinned rulepack, timeouts, honest
  unavailable reporting.
- **Determinism:** manifest `assessment_id` excludes `created_at`
  (re-assessment reproduces); bundle ids are content-derived (pre-existing
  property, preserved); merged-findings digest is order-insensitive.
- **Checksum gates (run this session):** `models.sha256` 7/7 OK from repo
  root · metric-consistency gate PASS · ABI regeneration idempotent.
- **Docs truth:** `deploy/STATUS.md` gained a dated supersession banner
  (2026-12-12) pointing here, and its stale auth description was corrected
  inline to state the proxy authorization invariant. Historical content
  preserved verbatim otherwise.

## Verification performed

- Compose files read end-to-end; demo overrides checked against the
  backend's documented in-memory fallback semantics.
- Frontend production build PASS (with the documented demo WalletConnect
  opt-in pair — the build *intentionally* refuses otherwise; that refusal
  is by design in `wagmi.ts`, not a defect).
- Backend build rc=0; full suites green (§15).
- **Not run:** an actual `docker compose up` of the demo profile — the
  Docker daemon was not available in this environment (checked in earlier
  phases). The profile is therefore **code-reviewed, not container-run**;
  §16 records this limitation and §18 lists the one-command owner check.

## Production path (unchanged, owner-gated)

Full compose stack (Postgres/Redis/planner/observability) with real keys
via `.env`; Vercel unpause; live EAS registration + attestation; UUPS
contract upgrade under timelock. None of these were executed or faked in
this mission.
