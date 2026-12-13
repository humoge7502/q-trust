# Mission 4.1 — Performance Baseline & Optimization (Phase 7)

Method: measured, this session, this machine (Apple Silicon, Node 22 host /
container builds). No numbers are carried from other machines. Promotion
rule applied: optimize only where a measurable hotspot exists.

## Baselines (medians of repeated runs)

| Path | Measurement | Result |
| --- | --- | --- |
| `manifestDigest()` (canonicalize + sha256) | median of 21 | **0.005 ms** |
| `mergeEngineEvidence` (18-finding SARIF doc) | median of 11 | **0.05 ms** |
| Tar extraction 5 MiB / 100 files (stdlib) | median of 5 | **17.7 ms** (~280 MiB/s, I/O-bound) |
| Backend test-suite wall (466 tests) | full run | ~2 s |
| Frontend test-suite wall (339 tests) | full run | ~5.5 s |

## Analysis

- **Crypto hot path is not a bottleneck.** Canonical JSON + SHA-256 over a
  ~1 KB manifest costs microseconds; the verifier's per-assessment cost is
  dominated by the caller's RPC read, not local computation. No caching
  introduced (caching verification results would violate the freshness
  contract — explicitly not done).
- **SARIF merge is O(n log n)** on findings (sort by engine/rule/file/line)
  with a linear normalization pass; 0.05 ms at 18 findings leaves huge
  headroom before any optimization matters.
- **Extraction is I/O-bound** at stdlib tarfile speed; the Mission 4
  written-bytes charging adds a bounds check per 256 KiB chunk —
  negligible against disk time. Scanner subprocess engines (semgrep/trivy)
  dominate wall time by orders of magnitude; they are timeout-bounded
  (240s/300s) in the runner.
- **No N+1 or unbounded-concurrency defect found** in the touched paths:
  repo-scan performs exactly 2 network calls (resolve + archive fetch);
  evidence reads are paged with clamped limits (certification evidence_limit
  ∈ [1,500]).

## Optimizations applied this mission (correctness-first, measured where claimed)

| Change | Type | Evidence |
| --- | --- | --- |
| Trivy runner: GHCR mirror + 20m timeout + skip-db-update | Reliability (was: 3 failures) | DB 147.61 MiB downloaded; two-engine merge digest reproducible (`ffffc12c…`) |
| Frontend Dockerfile: native toolchain in build stages only | Build correctness | `npm ci` green past node-gyp stage (was: exit 1 at utf-8-validate) |
| Standalone demo compose (no required-var interpolation) | Deployability | `docker compose config` OK with zero `.env` (was: 10 interpolation errors) |

## Deliberately NOT optimized (no evidence of need)

- Manifest/verifier caching (freshness contract forbids stale verdicts).
- Extraction parallelism (I/O-bound; CPU is not the constraint).
- Frontend bundle work (build passes; no measured UX regression attributed
  to bundle size this mission — flagged as future work, not claimed).

## Resource limits (documented, enforced)

Archive 3 MiB · extracted 64 MiB · files 5000 · per-file 8 MiB ·
engine subprocess timeouts 240s/300s · GitHub resolve timeout 15s ·
evidence page ≤500 · RPC reads are single-shot per verification.
