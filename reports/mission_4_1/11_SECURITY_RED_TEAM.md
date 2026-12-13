# Mission 4.1 — Security Red Team (Phase 8)

Fresh adversarial probes this session (not a repeat of M4 §14 text — new
executions against the compiled verifier and the real extractor).

## Verifier attack probes (15/15 rejected correctly, zero throws)

Executed against `dist/services/assessment-verifier.js` with attacker-built
manifests/attestations:

| Probe | Result |
| --- | --- |
| Baseline honest pair | VALID (control) |
| Repository substitution (attacker manifest + honest attestation) | INVALID |
| Commit substitution | INVALID |
| Evidence-digest substitution | INVALID |
| Attestation revoked flag | REVOKED |
| Expired (chain expirationTime in past) | EXPIRED |
| Wrong schema UID | INVALID |
| Wrong chain (actual 1 vs expected 84532) | INVALID |
| Attacker issuer | INVALID |
| Empty trusted-issuer policy (new 4.1 guard) | INCOMPLETE |
| Future-dated attestation (new 4.1 guard) | INVALID |
| Garbage attestation data (0xdeadbeef) | INCOMPLETE |
| Null / string manifest | INCOMPLETE (no crash) |
| Lying engine-version attestation | INVALID |

No probe reached VALID except the honest control. Malformed inputs fail
closed with typed verdicts; nothing throws out of the verifier.

## Scanner extraction probes (real `_extract_tar`, gzip)

| Attack | Outcome |
| --- | --- |
| Absolute-path member `/tmp/abs-evil.txt` | Skipped; file NOT created outside dest |
| Traversal member `a/../../b.txt` | Neutralized (only `ok.txt` extracted) |
| FIFO member | Skipped (only regular file extracted) |
| Lying declared size / over-delivery | Rejected by written-bytes budget + partial cleanup (M4 tests, re-run green: 8/8) |
| Whole extraction-limit suite | 8 passed |

## Contract-side (Phase 4 invariants, this session)

256-run × calls fuzz over attest/bind/revoke: bind-once holds, digest
immutable after bind, revoked never returns Active, status always in-enum,
stranger binds revert (ghost poison-marker never tripped). Storage layout
verified append-only (slot 9). Gas: bind median ~151k, status read ~16k —
no optimization needed (documented trade-off: readability over packing).

## Findings disposition

| ID | Severity | Finding | Status |
| --- | --- | --- | --- |
| RT-1 | — | No verifier bypass found in 15 probes | Closed (evidence above) |
| RT-2 | — | No extraction escape found | Closed |
| RT-3 | P3 (fixed in 4.1) | Empty trust policy previously warned-and-passed | Fixed → INCOMPLETE + test |
| RT-4 | P3 (fixed in 4.1) | Future-dated attestation accepted | Fixed → INVALID + tests |

## Residual risks (unchanged, stated)

- Live anchoring pending owner key (§05) — verifier tested against fixtures
  and encoder vectors, not yet a live attestation.
- GitHub resolution depends on api.github.com availability (fail-closed by design).
- Trivy DB freshness: scans use the `:2` schema DB as downloaded; `--skip-db-update`
  in the runner relies on the warm-up download being recent — operators should
  re-warm periodically (documented in runner).
- Demo compose runs keyless in-memory by design — never for production.
