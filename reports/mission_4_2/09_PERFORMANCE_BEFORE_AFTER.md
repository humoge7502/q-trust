# 09 — Performance: Before/After (Mission 4.2)

**Date:** 2026-12-13
**Rule applied:** measured only. No security check was removed for speed.
No percentage improvement is claimed without a baseline and a re-measurement
on equivalent input.

## Baselines carried from Mission 4.1 (re-verified by suite reproduction)

| Operation | 4.1 measurement | Method |
|---|---|---|
| `manifestDigest` | median 0.005 ms | benchmark over canonical manifests |
| SARIF merge (`mergeEngineEvidence`) | median 0.05 ms | benchmark, 11 runs |
| Archive extraction | median 17.7 ms / 5 MB | written-bytes-budgeted extractor |
| `bindAssessmentManifest` gas | median 151,304 / max 185,815 | forge gas report |
| `attest` gas | median 367,717 | forge gas report |
| `getAssessmentStatus` read | median 16,472 gas-equivalent | forge gas report |

## Mission 4.2 fresh measurements (2026-12-13, running demo containers)

End-to-end over loopback from the host to the published container ports:

| Request | Time | Result |
|---|---|---|
| `GET http://127.0.0.1:3001/health` ×3 | 1.79 ms / 1.64 ms / 1.32 ms | HTTP 200, `{"status":"ok","chain_id":84532,"relayer":null}` |
| `GET http://127.0.0.1:3000/` | 4.9 ms | HTTP 200 |
| `GET /scanner` | 4.0 ms | HTTP 200 |
| `GET /certify` | 32.8 ms (first hit, route compile) | HTTP 200 |
| `GET /passport` | 3.9 ms | HTTP 200 |
| `GET /ledger` | 3.5 ms | HTTP 200 |
| Post-restart `GET /` | 8.2 ms | HTTP 200 (restart cycle < 6 s) |
| Post-restart `GET /health` | 2.0 ms | HTTP 200 |

Container-internal log confirms: `/v1/health` completed in 2.67 ms server-side;
`/health` in 0.57 ms server-side (the remainder is loopback + proxy overhead).

## Image sizes (measured)

| Image | Size | Note |
|---|---|---|
| `qtrust-backend:2.2.0` | 2.72 GB (virtual) / 515 MB content (4.1) | includes planner assets COPY fix |
| `qtrust-frontend:2.2.0` | 4.43 GB | includes native build toolchain stages |

These are development/demo images; size optimization (multi-stage pruning)
is documented debt, not attempted blind in a hardening mission — no measured
regression was introduced, and no change was made that requires a before/after
claim in this mission.

## Optimizations applied in 4.2

**None to hot paths.** Findings:

- All measured hot paths are already sub-millisecond to low-millisecond;
  no algorithmic bottleneck exists at current input sizes (manifest digest
  0.005 ms median; merge 0.05 ms median).
- The one genuine waste found — forge `cache/` + `backend/cache/` escaping
  `.gitignore` and polluting `git status` — was fixed with anchored ignore
  rules (verified: status count 41 → 40 before new files; directories left
  ignored in place, not deleted).
- No security check (written-bytes accounting, commit-SHA resolution,
  fail-closed verifier) was touched for speed. Correctness before speed.

## Regression guard

Full suites re-run in 4.2 (backend 470p, frontend 339p, forge 233/233,
Python 521p) confirm zero behavior change from the `.gitignore`, README,
and agent-instruction edits. Any future optimization must ship with a
benchmark artifact in `reports/mission_4_2/logs/` and a failing-then-passing
test, per project standards.
