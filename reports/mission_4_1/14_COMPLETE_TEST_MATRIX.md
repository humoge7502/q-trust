# Mission 4.1 — Complete Test Matrix (Phase 11)

All runs fresh this session against the working tree (post-hardening).
Commands use the repo's actual tooling; counts are exact outputs.

| Suite | Command essence | Result |
| --- | --- | --- |
| Backend vitest | `npm test` (backend/) | 466 passed, 2 skipped (468) — incl. eas-verifier **17** (13 M4 + 4 new 4.1) |
| Frontend vitest | `npm --prefix frontend test` | 339 passed (46 files) |
| Forge | `forge test --root contracts` | **233/233** (232 M4 + 1 invariant suite: 4 invariants × 256 runs) |
| Python combined | pytest sdk+inspector+qtrust_ai+scanner-service | **521 passed, 15 skipped**, rc=0 |
| Backend build | `npm run build` | rc=0 |
| Frontend prod build | demo opt-in pair | PASS (M4 session; source unchanged since except verifier copy) |
| Metric gate | `verify_metric_consistency.py` | PASS |
| Model checksums | `shasum -c models.sha256` (root) | 7/7 OK |
| Verifier red-team probes | compiled dist, 15 attacks | 15/15 correct verdicts, 0 throws (§11) |
| Scanner extraction attacks | real `_extract_tar` gzip probes | abs/traversal/FIFO contained (§11) |
| Two-engine live merge | semgrep+trivy on fixture | `multi_engine=true`, 20 findings, digest reproducible (§08) |
| Verifier CLI package | 5 fixture cases via CLI | VALID/REVOKED/INCOMPLETE/UNVERIFIABLE as designed (§06) |
| Docker config | `compose -f demo config` (no .env) | PASS |
| Docker image builds | frontend PASS; backend in progress at draft | see §09 addendum |

## Failure-mode matrix (spot-verified this session)

| Failure | Behavior |
| --- | --- |
| GitHub ref unresolvable | 404 fail-closed, zero archive fetch (M4 tests) |
| RPC/EAS unavailable | Verifier UNVERIFIABLE/Incomplete — never VALID (§06 CLI) |
| Revocation check unavailable at issuance | REFUSED (Phase 6) |
| One engine fails | Listed in `engines_unavailable`; label stays honest (§08) |
| All engines fail | `multi_engine=false`, findings=0, unavailable listed |
| Trivy DB unreachable | GHCR+20m path; if still down → unavailable entry, not fake results |
| Docker service down | Demo unavailable honestly; host fallback is dev-only |

## Not run / blocked (stated)

- Live Sepolia attestation: owner key (§05).
- Container-run health/browser pass: pending backend image (see §09).
- Planner live run: CPU-env limits from M4 (suite-level only).
- Load/performance beyond §10 baselines: measured hot paths; no load test claimed.
