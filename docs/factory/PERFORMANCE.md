# Performance Baseline — Factory SaaS Endpoints (Stage 9)

**Date:** 2026-12-21 (benchmark generated `2026-12-21T19:31:22.604Z`) ·
**Runtime:** Node v26.15.1, win32 · **Artifact:**
`docs/factory/benchmark-results.json`

## 1. Method

Script: `backend/scripts/bench-saas.ts`

```
cd backend
npx tsx scripts/bench-saas.ts --out ../docs/factory/benchmark-results.json
```

- Warm Fastify `app.inject()` (in-process HTTP simulation) over 40 iterations
  per scenario after 5 warmup calls; `performance.now()` around each inject.
- `QTRUST_CODEBERT_URL` empty — remote transformer inference is **disabled**.
  `/v1/ai/recommendations` and `/v1/ai/migrate/assist` measure the deterministic
  path only.
- `NODE_ENV=test`, `QTRUST_SERVERLESS=1`, `QTRUST_RATE_LIMIT_MAX=0`. Routes
  declare their own `config.rateLimit`, which overrides the global disable flag
  in `@fastify/rate-limit`; to measure handler latency rather than the limiter,
  the benchmark passes a distinct synthetic `remoteAddress` per request.
  Rate-limit behaviour itself is verified by backend route tests, not here.
- `GET /health` and the scan/engine/AI endpoints ran anonymously in this local
  test configuration; JWT list and onboarding exercised the enterprise path.

**These numbers are a local regression baseline only.** They exclude network,
TLS, reverse proxy, Redis, Postgres, and ML inference. They are not a production
SLA and were not measured under concurrency.

## 2. Results

| Scenario | Iterations | Status | p50 (ms) | p95 (ms) | max (ms) |
|---|---:|---:|---:|---:|---:|
| `GET /health` | 40 | 200 | 0.26 | 0.63 | 0.69 |
| `POST /v1/scan/dependencies` (3 manifests: npm, pip, go) | 40 | 200 | 1.31 | 1.68 | 1.89 |
| `POST /v1/engine/readiness` (50 assets) | 40 | 200 | 0.81 | 1.14 | 2.47 |
| `POST /v1/ai/recommendations` (20 assets) | 40 | 200 | 0.51 | 0.77 | 0.92 |
| `POST /v1/ai/migrate/assist` (deterministic) | 40 | 200 | 0.40 | 0.52 | 0.57 |
| `POST /v1/billing/onboard` (scrypt password hashing) | 11 | 201 | 50.98 | 52.91 | 52.91 |
| `GET /v1/enterprise/projects` (JWT, in-memory store) | 40 | 200 | 0.25 | 0.46 | 0.50 |

Observations:
- Deterministic SaaS handlers are sub-2 ms p95 in-process; dependency manifest
  parsing (3 manifests) is the slowest deterministic path at 1.68 ms p95 for the
  small fixture.
- Onboarding dominates because of deliberate scrypt password hashing (~51 ms
  p50). That cost is a security feature, not a regression; size worker
  concurrency for signup bursts accordingly.
- The in-memory JWT list path (0.25 ms p50) is not representative of a Postgres-
  backed store; a DB round trip will add network + query time (blocking gap
  F-06).

## 3. Historical stack benchmark (context, different environment)

`docs/PERFORMANCE.md` records a 2026-08-24 k6 run against a fully wired Linux
host (Node 20 `tsx`, Postgres 16, Redis 7, anvil Base Sepolia fork): 147.8
req/s sustained at 100 VUs, p50 1.84 ms, p95 11.27 ms, 0% failure. That run
covers the verification/on-chain read model and predates the enterprise SaaS
routes; do not compare it directly to the in-process numbers above.

## 4. Test-suite timing

- Backend full vitest: 50 files, 94.99s wall; transform 38.79s, import 640.10s
  cumulative across workers, tests 147.94s cumulative. A 30s per-test timeout
  flake was previously observed in `dependency-discovery.test.ts` under parallel
  load; the latest full run passed. Consider reducing worker concurrency or
  splitting heavy import suites in CI if the flake recurs.
- Frontend full vitest: 46 files, 65.53s wall (transform 119.39s, setup 106.73s,
  environment 54.48s cumulative).
- Enterprise a11y Playwright spec (2 tests, dev server cold start included):
  42.9s on port 3020.

## 5. Known bottlenecks and next measurements

1. **Persistence (blocking):** default local runtime state is in-memory Maps.
   When Postgres persistence is enabled, `TenantStore.flush()` runs on every
   `onSend`, serializes the full state to JSON, hashes it, and writes the
   singleton snapshot when changed. This is O(state size) per response and
   single-writer; measure snapshot size/serialization cost and replace with
   repository-backed CRUD + RLS before scaling. Also add p50/p95 for JWT CRUD,
   audit append, and cross-tenant denial paths with a real database.
2. **ML inference:** `/v1/ai/codebert/classify` and `/v1/ai/dependencies/analyze`
   call out to `ml-inference`. Measure ONNX CPU/GPU latency, batching, and the
   backend-to-ml timeout budget once a container with `loaded:true` exists.
3. **Scanner/planner:** repository tarball fetch + multi-engine analysis was not
   benchmarked here; keep existing `ops/loadtest` coverage for those routes.
4. **Auth:** scrypt cost should be tuned against a target signup rate and CPU
   budget; login/onboard rate limits (5–10/min per IP+path) cap burst shape.
5. **Concurrency:** current numbers are sequential single-process inject; run a
   concurrent k6/autocannon pass against a staging container before any SLA claim.
