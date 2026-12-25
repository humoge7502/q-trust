# Performance Report

- **Date:** 2026-12-24
- **Branch:** `claude/qtrust-enterprise-operating-system`
- **Status:** `PARTIALLY COMPLETE` — scan throughput, PQC operation cost and suite
  durations were measured. Backend latency under load, memory ceiling, concurrent-tenant
  scaling and cold-cache behaviour were **not measured**.

Every figure below came from a command run in this session. Nothing is projected,
modelled, or carried over from another machine. Where a measurement could not be taken
it is named as not measured rather than estimated.

## 1. Measurement environment

| Item | Value | Source |
|---|---|---|
| OS | Windows 11 (`Windows-11-10.0.26300-SP0`) | `platform.platform()` |
| Architecture | AMD64 | `platform.machine()` |
| CPU | Intel64 Family 6 Model 186 Stepping 2, GenuineIntel | `platform.processor()` |
| Python | 3.12.10 (CPython, MSC v.1943 64-bit) | `sys.version` |
| Total system RAM | **unavailable** — `psutil` not installed, not substituted | probed |
| Node.js | ≥ 22.15.0 (declared `engines`) | `package.json` |
| Solidity | 0.8.24, `via_ir = true` | `foundry.toml` |

**These are desktop-workstation figures, not server figures.** They describe
single-threaded behaviour on one machine and must not be quoted as a capacity plan.

## 2. Discovery / scan throughput — MEASURED

Measured with `qtrust_inspector.source_scanner.scan_source_directory`: wall clock, warm
page cache, median of 3 runs, on a file written to a gitignored scratch path.

### 2.1 The measurement that counts (detection-positive)

Input: **1,211,390 bytes / 32,501 lines**, containing 2,500 occurrences each of
`hashlib.md5`, `hashlib.sha1`, `RSA.generate`, `key_size=2048` and `SECP256R1`
— 12,500 weak-crypto call sites.

| Metric | Value |
|---|---|
| Findings | **2**, identical across all 3 runs (deterministic) |
| Findings by algorithm | `{'Crypto': 1, 'RSA': 1}` |
| Wall median | **1,139.0 ms** (min 710.6, max 1,467.5) |
| Throughput (bytes) | **1,039 KiB/s** |
| Throughput (lines) | **28,536 lines/s** |
| Positive control | crypto tokens present → **2 findings** ✅ |
| Negative control | empty directory → **0 findings** ✅ |

Both controls passing is what makes the figure meaningful: the scanner is demonstrably
detecting, not merely traversing.

### 2.2 Read the finding count correctly

12,500 call sites produced **2** findings. That is not a recall failure being papered
over — the source scanner's output is **deduplicated per algorithm/category, not per
occurrence**. One `Crypto` entry and one `RSA` entry summarise the whole file.

This matters for anyone reading the throughput number: the cost is dominated by parsing
and scanning bytes, not by emitting findings. A file with 12,500 *distinct* algorithms
would produce a larger finding set and a different cost profile. Detection **recall** is
a correctness property measured elsewhere (see `TESTING_AND_BENCHMARK_REPORT.md`); this
section measures **speed only**.

### 2.3 A withdrawn measurement, kept for audit

An earlier run on inert generated text (1,064,889 bytes / 20,000 lines containing no
cryptographic call sites) produced a *faster* **3,157 KiB/s** at `[0, 0, 0]` findings.

**That figure is withdrawn and is not a Q-Trust performance claim.** With zero findings
on the benchmark and zero on an empty control, the two results are indistinguishable —
the benchmark was timing file I/O, not the product. It is recorded here so the
withdrawal is auditable rather than silently dropped.

### 2.4 Limits of this measurement

- Single file, single thread, warm page cache. No cold-cache figure.
- No profiling breakdown — no flamegraph was taken, so the split between regex and AST
  engines is unknown.

## 3. Post-quantum operation cost — MEASURED

From `hackathon/demo/run_pqc.py` stage ① against `pqcrypto 1.0.0` (PQClean wheels).
Single-threaded, application-layer primitives.

| Algorithm | Standard | Artifact | Sign/encaps | Verify | Roundtrip | Tamper | Wrong-key | FIPS sizes |
|---|---|---|---|---|---|---|---|---|
| RSA-2048 | PKCS#1 v1.5 / FIPS 186-5 | 256 B | 0.60 ms | 0.02 ms | ✅ | ✅ | ✅ | ✅ |
| ECDSA-P256 | FIPS 186-5 | 71 B | 0.03 ms | 0.07 ms | ✅ | ✅ | ✅ | — |
| ML-KEM-768 | FIPS 203 | 1,088 B | 0.19 ms | 0.24 ms | ✅ | ✅ | ✅ | ✅ |
| ML-DSA-65 | FIPS 204 | 3,309 B | 8.84 ms | 0.19 ms | ✅ | ✅ | ✅ | ✅ |
| SLH-DSA-SHA2-128s | FIPS 205 | 7,856 B | 309.17 ms | 0.31 ms | ✅ | ✅ | ✅ | ✅ |

**Signature cost ratio: RSA-2048 256 B → ML-DSA-65 3,309 B = 12.93×.**

This is the number that drives migration budgeting. A ~13× signature size propagates
into certificate chain size, TLS handshake bytes and on-chain calldata cost. SLH-DSA at
309 ms per signature is viable for firmware and root-of-trust signing and **not** viable
for per-request signing.

Scope caveat, carried from the tool's own output: these are application-layer
primitives. An ML-DSA signature does not make an Ethereum account, smart contract or
consensus layer quantum-resistant — that requires protocol-level change outside this
platform's control.

## 4. Suite durations — MEASURED

| Suite | Wall clock | Count | Runner |
|---|---|---|---|
| Backend | **539.12 s** | 685 passed, 2 skipped (687) / 65 files | `vitest` |
| Frontend | **~110 s** (default parallel) · **~178 s** at `--maxWorkers=2` | 376 passed / 48 files (re-measured after the licence-gate tests were added) | `vitest` |
| Contracts | **~158 s** | 249 passed / 22 suites | `forge test` |
| Python | **32.8 s** | 542 passed, 22 skipped (564) | `pytest` |

Backend is the long pole at ~9 minutes, dominated by import cost (847 s cumulative
across parallel workers) rather than assertions (653 s). The contracts long pole is the
1000-run × 100-depth invariant campaigns.

## 5. Enterprise API operation cost — MEASURED (functional)

In-process Fastify figures observed in the audit log during
`backend/tests/production-enterprise.test.ts` — **not** network round trips:

| Endpoint | Observed |
|---|---|
| `POST /v1/enterprise/projects/:id/assets` | 0 ms |
| `POST /v1/enterprise/projects/:id/simulate` | 5 ms |
| `GET /v1/enterprise/projects/:id/assets` | 0 ms |
| `GET /v1/enterprise/projects/:id/cbom` | 1 ms |
| `DELETE /v1/enterprise/projects/:id/assets/:assetId` | 0 ms |

Useful for relative shape only — the simulator is the only endpoint doing real work
(5 ms), everything else is store access.

## 6. NOT MEASURED — stated plainly

| Dimension | Status | What it would require |
|---|---|---|
| Backend HTTP latency under load (p50/p95/p99) | **NOT MEASURED** | k6/autocannon against a live process with a seeded tenant |
| Peak / steady-state RSS for any process | **NOT MEASURED** | `psutil` (absent here) or Win32 `GetProcessMemoryInfo`; the one-off figure did not justify adding a dependency to the project venv |
| Concurrent-tenant scaling | **NOT MEASURED** | multi-tenant load generator over Postgres + Redis |
| Cold-cache scan throughput | **NOT MEASURED** | dropping the OS file cache between runs |
| Contract gas per operation | **PARTIAL** | `forge` prints per-test gas (`[PASS] test_x() (gas: N)`); no aggregate gas budget report exists |
| GNN/planner inference latency | **NOT MEASURED this session** | torch/PyG not installed; the ONNX twin in backend assets was not benchmarked |
| Browser / Lighthouse frontend metrics | **NOT MEASURED** | no browser run performed |

## 7. Verdict

**`PARTIALLY COMPLETE`.**

Established: scan throughput with working detection controls, the post-quantum cost
multiplier (12.93×) verified against real FIPS 203/204/205 implementations, and suite
runtimes.

Not established: any throughput or latency figure under concurrency, any memory ceiling,
and any server-class hardware measurement. **No capacity or SLA claim can be made from
this report, and none is made.**
