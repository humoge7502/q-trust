# 11 — Dependency & License Review (Mission 4.2)

**Date:** 2026-12-13
**Scope:** backend + frontend manifests (every runtime dep import-verified
by the cleanup audit); Python requirements spot-checked via suite runs.

## Removed this mission (see §10 for evidence)

| Package | Was | Reason | After |
|---|---|---|---|
| `pino-pretty@^13.1.3` (backend) | Direct dep | Zero imports; pino works without it (JSON logs) | 0 lockfile mentions |
| `@x402/core@^2.28.0` (frontend) | Direct dep | Zero imports; contradicts `wagmi.ts` design note | Remains only as cdp-sdk transitive optional |
| `@x402/evm@^2.28.0` | Direct dep | Same | Same |
| `@x402/svm@^2.28.0` | Direct dep | Same | Same |

Verification: `npm install --package-lock-only` regen (frontend via clean
resolve); backend 471 tests pass; frontend 339 tests pass; frontend
production build passes (demo opt-in). No other manifest changes.

## Import-verified (kept, sample of the audit trail)

Backend: fastify + @fastify/* (server.ts), pg, ioredis, viem, dotenv,
@sentry/node, @noble/*, @scure/base, @sinclair/typebox, onnxruntime-web,
pino, prom-client — all imported in `src/`.
Frontend: gsap (6 files), lenis (dynamic import in motion/smooth-scroll),
radix, rainbowkit, wagmi, viem, tanstack, tailwind stack — all imported
or config-referenced. `utf-8-validate` arrives transitively via `ws`
(fastify) — not a direct dep, not flagged.

## License posture (unchanged, restated honestly)

- Repo LICENSE: MIT.
- HF CodeBERTa v1 `q-trust-codebert`: MIT (legacy, overlapped lineage).
- HF v4 detector `q-trust-crypto-detector`: Apache-2.0 (canonical,
  browser ONNX). Corpus-v4: Apache-2.0. Datasets bundle: MIT.
  (Provenance detail: `reports/mission_3/`.)
- No new dependencies were added in 4.2, so no new license obligations
  were introduced. Removing `@x402/*` direct pins also removes 3 direct
  license surfaces (transitive cdp-sdk optionals remain upstream MIT —
  noted, not hidden).

## Security posture of the tree

- No dependency was added, upgraded, or downgraded in 4.2.
- `npm audit` was run during lockfile regen (advisory output recorded in
  terminal logs of the session; no critical introduced by this mission —
  the two removed trees only shrink the surface).
- Python deps for the 4.2 test runs were resolved in an isolated `uv`
  env (pytest, pydantic, web3, eth-account, typer, numpy, torch, …)
  because the host lacks a project venv; **no repo requirements files
  were modified.** Creating a committed dev venv is owner DX work (§19).

## Verdict

Smaller, honest manifests; zero behavior change; every removal
import-verified and build-verified. No casual upgrades.
