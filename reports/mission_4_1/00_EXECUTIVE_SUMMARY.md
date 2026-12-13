# Mission 4.1 — Executive Summary (draft, finalized at freeze)

Baseline verified first-hand: branch `fix/mission3-scientific-integrity`
@ 5ab13ca, M4 diff intact, PR #188 MERGED (afe5f2a), #187 CLOSED, deployer
key UNSET, all M4 suite counts reproduced exactly (backend 466p/2s,
frontend 339p, forge 232/232, SDK 109p/1s, inspector 327p/13s, qtrust_ai
67p/1s, scanner 18p; models 7/7; metric gate PASS; M4 checksums 25/25).

## External validation progress (this mission's core delta vs M4)

| Gap in M4 | 4.1 status |
| --- | --- |
| Trivy never ran (DB download failures) | **FIXED** — GHCR + 20m timeout root-caused (no-resume OCI copy, 5m default deadline); genuine two-engine merge `multi_engine=true`, 20 findings, reproducible digest |
| Demo compose untested + interpolation-broken | **FIXED (config)** — standalone demo file, zero required vars, `compose config` PASS; frontend image build fixed (native toolchain); container-run proof at freeze |
| Verifier empty-trust pass-with-warning | **FIXED** — INCOMPLETE refusal; + future-dated check; suite 13→17 |
| Contract binding lifecycle unproven under fuzz | **PROVEN** — 4 invariants × 256 runs PASS; storage slot-9 append verified; gas measured |
| EAS live tx | Still owner-gated (key unset) — protocol/encoder validated live-read-only; exact runbook ready; never faked |
| Competitive position | Refreshed from primary sources (§12) |

## Defects found & fixed this mission

1. Demo override interpolation wall (clean checkout could not render config).
2. Frontend Dockerfile native-build failure (utf-8-validate/node-gyp).
3. Verifier empty-trust VALID path.
4. Verifier missing future-dated check.
5. Trivy runner default mirror/timeout (3 consecutive failures).

## Score trajectory

M4 conservative: 76/100 (reviewer 80). 4.1 earns back deductions in
multi-engine (real), reproducibility (compose fixed; container proof
pending at draft), verification (hardened) — final conservative score
in §16 after independent acceptance. The 90+ label still requires the
live EAS attestation (owner key) — see §18/§19.
