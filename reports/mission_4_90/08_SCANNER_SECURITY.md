# Q-Trust — Scanner Security (Mission 4, R-4 / Phase 5) + Threat Recheck

## The defect (T-1: declared-size budget)

`scanner-service/lib/scan_core.py` budgeted extraction by the sizes
**declared in archive headers** (`_Budget.add`). A crafted archive whose
headers understate member sizes could write far more than the budget
before any check fired — classic zip/tar bomb surface against the public
scanner.

## The fix

- `_Budget` split into two charges:
  - `add_declared(size)` — per-file and total **pre-checks** against the
    declared size (fail fast, unchanged semantics).
  - `charge_written(n)` — **binding** charge of bytes actually written,
    enforced inside the copy loop; exceeding `MAX_EXTRACTED_BYTES`
    (64 MiB default) aborts mid-extraction.
- On any extraction failure the partial target file is unlinked
  (`missing_ok=True`, `BaseException` guard) — no half-written residue.
- Caps: `MAX_ARCHIVE_BYTES` 3 MiB (env), `MAX_EXTRACTED_BYTES` 64 MiB
  (env), `MAX_FILES` 5000 (env), `MAX_FILE_BYTES` 8 MiB const,
  256 KiB copy chunks.

## Tests (`scanner-service/tests/test_extraction_limits.py`, 8 tests; suite 18p)

- Normal extraction still works.
- Total-written cap binds.
- Per-file cap binds **and** the partial file is gone afterwards.
- **Lying-size proof**: a stream that yields 8192 bytes against a declared
  0 raises, the partial file is deleted, and `budget.bytes > 2048` — i.e.
  the charge counted reality, not the header. (Note: CPython tarfile
  bounds `extractfile` reads by header size, so the over-delivery case is
  proven at the `_write_member` unit level plus the budget counters —
  the defense does not depend on the library doing it for us.)
- Path traversal member (`../evil.txt`) refused.
- Zip symlink members skipped (unix mode `0o120777`).
- File-count cap binds.
- Constants sane.

## Threat-model recheck (T-1…T-9, from the Mission 3 / DeFy'audit register)

| ID | Threat | Status after Mission 4 |
| --- | --- | --- |
| T-1 | Declared-size extraction budget | **FIXED** — written-bytes charging + cleanup + tests |
| T-2 | No commit SHA pinning on repo scan | **FIXED** — fail-closed SHA resolution, fetch-by-SHA, manifest binding |
| T-3 | Scanner compromise rewrites truth | Mitigated — assessments are commit-bound & independently verifiable (§06); a compromised scanner cannot forge a VALID verdict against a real attestation |
| T-4 | Issuer key compromise, ≤365d bundles | **Hardened** — default policy max validity now 90d; revocation root required at issuance (Phase 6) |
| T-5 | Dev-open auth posture | Verified unchanged & bounded: fail-closed in production (`NODE_ENV=production`), dev-open only with zero keys outside production (`middleware/auth.ts`). Deployment discipline, not a code hole. |
| T-6 | Operator-key evidence append | Unchanged by this mission; proxy invariant (Missions 1–3) still holds and is test-pinned |
| T-7 | `.pt` pickle deserialization RCE | **Verified mitigated in existing code**: every `torch.load` in planner/inspector uses `weights_only=True` (grep-verified this session: benchmark.py, eval_harness.py, server.py ×2, train_gpu.py, export.py), plus SHA-256 manifest enforcement (`QTRUST_ENFORCE_MODEL_MANIFEST=1`, TM-PL-02) |
| T-8 | Sentry/error-channel exfiltration | Unchanged; generic client errors (M1/M2) limit leakage |
| T-9 | Rate-limit kill switch / CPU exhaustion | Unchanged (M1/M2 planner bounds); scanner extraction now also CPU/disk-bounded by T-1 fix |

## Residual risks (stated, not hidden)

1. **Trivy DB availability**: on this network the 148 MiB vulnerability DB
   download fails; the multi-engine runner reports trivy unavailable
   (honest), but a production deployment should pre-bake or mirror the DB.
2. **GitHub resolution dependency**: repo scans now depend on
   `api.github.com` availability — deliberately fail-closed (a scan that
   worked on the wrong commit is worse than a scan that refuses).
3. **In-memory demo profile**: `docker-compose.demo.yml` trades durability
   for zero-config reproducibility. Production must use the full stack.
4. **Live anchoring pending** (§05/§18): until the owner runs the EAS
   registration + contract upgrade, the public-anchor step is code-complete
   but not chain-lived. Verdicts in §06 are exercised against fixtures and
   would need one live attestation to claim end-to-end chain proof.
