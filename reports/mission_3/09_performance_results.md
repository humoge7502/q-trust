# Mission 3 — 08→09 Performance Results (Phase 9)

Canonical file name per mission spec: `09_performance_results.md`
(this document). Numbers below were measured this session; the probe
was a throwaway vitest (deleted from the suite; source pattern in git
history of this mission's evidence generation) so the permanent suite
stays deterministic.

## Environment

| Item | Value |
|---|---|
| Machine | Apple M5 Pro, 18 cores |
| OS | macOS 26.3 |
| Runtime | Node v23.9.0, vitest 4.1.12 |
| Method | `performance.now()` medians over 9 warm runs; cold = first call in process; HTTP = Fastify `inject` (in-process, no sockets) |

## Snippet scan (regex engine, `scanCodeSnippet` direct)

| Lines | Bytes | Cold ms | Warm median ms | Warm min ms |
|---|---|---|---|---|
| 10 | 207 | 1.59 | 0.01 | 0.01 |
| 200 | 4,544 | 0.14 | 0.08 | 0.06 |
| 1,000 | 23,920 | 0.36 | 0.24 | 0.21 |
| 4,000 | 105,509 | 0.89 | 0.91 | 0.88 |

Raw: `evidence/perf-snippet-scan.txt`. Scaling is linear in input size
(single pass, 14 regexes/line) — no quadratic blowup at the 64 KiB cap
(schema also caps at 65,536 chars; byte cap enforced in-handler).

## HTTP end-to-end (inject, 500-line payload, warm)

Median **0.53 ms**, min 0.31 ms per request (9 runs). Includes schema
validation + response serialization with the new closed detector
schema. No network, no TLS — excludes deployment latency by design.

## Explicitly not measured (NOT VERIFIED)

- Browser ONNX inference latency/memory (Space live not exercisable —
  Phase 4). The export report's sample parity (torch vs ONNX fp32/int8)
  is the only ONNX performance-adjacent evidence on record.
- Model load time anywhere (no production path loads a checkpoint —
  Phase 1 truth).
- Concurrent throughput / saturation (rate limits exist: snippet
  30/min/key; global limiter — behavior verified in Mission 2 tests).
- Any cross-machine claim: README's "147.8 req/s @ 100 VUs (anvil,
  24-core/A100)" is a different workload/hardware and is **not**
  reproduced or endorsed here.

## UX/provenance visibility

Scanner UI now labels snippet results "Pattern engine · no ML model
loaded" (Phase 1). No new performance claim is made in UI copy.
