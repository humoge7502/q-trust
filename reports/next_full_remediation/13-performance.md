# 13 — Performance (Phase N)

Discipline: measure first; no optimization claimed without reproducible evidence.

## Baselines measured (local, warm, 2026-12-12)

| Surface | Measurement |
|---|---|
| 12 frontend routes (prod build) | HTTP 200, 1.5–11.6 ms each (loopback) |
| Backend `/health` | <1 ms (×3 runs) |
| Backend `POST /v1/risk/score` (empty findings) | ~2 ms |
| Production build | rc=0; 21 static pages in ~0.3 s generation |
| JS chunks per route | 311–420 KB raw (pre-gzip), from build output |

## Decisions taken on performance grounds

- **Nonce CSP scoped to dynamic routes** instead of forcing all-dynamic rendering —
  avoided a guaranteed static-optimization/CDN regression. Cost: one proxy header pass
  per request (below measurement noise at this scale).
- **No other optimization was performed.** Hotspot candidates (planner objective solver,
  GNN inference, contract gas) were not profiled in this mission because no user-visible
  latency problem was demonstrated; Mission-1 planner caps (200 assets / 5000 edges /
  5 s beam deadline) already bound worst-case CPU.

## Recommended next measurements (owner/dev backlog)

1. Planner objective latency at 50/100/200 assets (embedded path) vs 5 s deadline.
2. Contract-call gas snapshot for the top write paths (forge gas reports).
3. Frontend LCP/INP on a throttled profile before any bundle work; current chunk sizes
   are acceptable for a dashboard-class app but unprofiled on real networks.
