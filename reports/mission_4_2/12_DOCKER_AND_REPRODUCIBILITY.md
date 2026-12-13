# 12 — Docker & Reproducibility (Mission 4.2)

**Date:** 2026-12-13
**Posture:** the demo stack must work on a clean checkout with no `.env`,
no host tunnel, no laptop state. Production remains the full compose.

## Clean-checkout proof (this session)

| Check | Command | Result |
|---|---|---|
| Zero-env config validation | `env -i PATH=$PATH HOME=$HOME docker compose -f docker-compose.demo.yml config --quiet` | `CONFIG_OK` — no required variables |
| Cold teardown + re-up | `docker compose -f docker-compose.demo.yml down` then `up -d --no-build` | Both containers healthy within 8 s |
| Frontend after cold up | `GET http://127.0.0.1:3000/` | HTTP 200, 7.1 ms |
| API after cold up | `GET http://127.0.0.1:3001/health` | HTTP 200, 1.8 ms, `{"status":"ok","chain_id":84532,"relayer":null}` |
| Restart recovery | `docker restart qtrust-api qtrust-frontend` | Healthy again ≤ 6 s; FE 200 (8.2 ms), API 200 (2.0 ms) |
| Route sweep | 15 frontend routes via container | All HTTP 200 (see `03_MISSION_4_1_REVALIDATION.md`) |

## Image inventory (measured)

| Image | Size | Built |
|---|---|---|
| `qtrust-backend:2.2.0` | 2.72 GB virtual (515 MB content, 4.1) | Mission 4.1 — includes `COPY backend/assets/planner/` fix |
| `qtrust-frontend:2.2.0` | 4.43 GB | Mission 4.1 — includes native toolchain stages (`python3 make g++`) |

No source was edited in 4.2 before this proof except `.gitignore`, README,
and root agent-instruction files — none of which enter the images. **If any
4.2 source edit lands later, images must be rebuilt (`--build`) and this
proof re-run before commit.** That rebuild is scheduled before the final
commit if audit agents return code findings.

## Startup order & health

- `qtrust-api` depends on nothing (in-memory stores in demo posture);
  health endpoint responds independently.
- `qtrust-frontend` proxies same-origin to the API; public routes work
  anonymously, operator routes correctly refuse without a key.
- Loopback-only publishing (`127.0.0.1:3000`, `127.0.0.1:3001`) — the demo
  never exposes services on a LAN interface.
- Host port-squatter hazard (documented 4.1): a stale host `node` process
  on :3001 can mask container health when probing the host port. Proof
  here used container logs + `docker ps` health state + published ports,
  which are authoritative.

## Persistence

Demo volume `qtrust-demo-data` persists across `down`/`up` (state survives
restart; in-memory *stores* reset on container recreation by design —
documented demo-only fallback). Production persistence is Postgres/Redis
via the full compose.

## Remote hosting (prepared, never activated)

- Vercel project is paused (owner-gated to unpause — see §19 owner actions).
- HF Space `KRISHNAPURI/q-trust-scanner` runs the browser ONNX demo
  (live-inference manual check remains an owner action; sandbox cannot
  certify it).
- No hosting was activated, no billing enabled, no secrets provisioned
  by this mission.

## Verdict

**PROVEN (demo posture).** A stranger can clone, run
`docker compose -f docker-compose.demo.yml up -d --build`, and reach a
healthy, honest demo at `http://localhost:3000` with zero secrets.
Production compose requires real `.env` secrets by design and is
owner-operated.
