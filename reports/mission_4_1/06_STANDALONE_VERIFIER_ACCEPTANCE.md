# Mission 4.1 — Standalone Verifier Acceptance (Phase 3)

## Independence posture (verified)

`verifyAssessment` is pure (no I/O, no backend imports): the caller injects
manifest + chain view + policy. The CLI reads only local fixture files (or,
when wired, an RPC-sourced view) — it never queries the Q-Trust backend for
the expected answer. Exit codes: 0 VALID · 1 INVALID-family · 2
INCOMPLETE/UNSUPPORTED · 3 UNVERIFIABLE.

## Hardening applied this mission (vs Mission 4)

1. **Empty trusted-issuer list now refuses** (INCOMPLETE) instead of
   warning-and-passing — an unpinned issuer can no longer reach VALID.
2. **Future-dated attestations rejected**: chain-view `attestationTime`
   beyond now+300s → INVALID (5-minute clock-skew allowance).
3. Adversarial suite extended 13 → **17 tests**, all passing:
   cross-repo reuse, cross-commit reuse, empty-trust, future-dated (+skew
   control), on top of tamper/wrong-issuer/wrong-network/wrong-schema/
   revoked/expired/superseded/null-chain/schema-99 cases.

Plus a 15-probe red-team execution against the compiled build (§11):
every substitution attack → INVALID, infra failures → typed refusals,
zero uncaught throws.

## Reproducible verifier package (this directory)

`evidence/verifier-examples/` — run from the repo root after
`npm --prefix backend run build`:

```bash
R=reports/mission_4_1/evidence/verifier-examples
node backend/dist/scripts/verify-assessment.js \
  --manifest $R/valid-manifest.json --attestation $R/valid-attestation.json \
  --schema-uid 0x2222…2222 --chain-id 84532 \
  --trusted-issuer 0x1111111111111111111111111111111111111111
# → {"verdict":"VALID", …} exit 0

# revoked pair:
node backend/dist/scripts/verify-assessment.js \
  --manifest $R/valid-manifest.json --attestation $R/revoked-attestation.json …
# → REVOKED · exit 1

# torn manifest (findings_count edited):
node backend/dist/scripts/verify-assessment.js \
  --manifest $R/invalid-manifest.json --attestation $R/valid-attestation.json …
# → INCOMPLETE "assessment_id does not match…" · exit 2

# missing inputs / infrastructure failure:
# → UNVERIFIABLE · exit 3   (never upgraded to a pass)
```

Chain-state source for real use: fetch `getAttestation(uid)` from any Base
Sepolia RPC (EAS predeploy `0x4200…0021`) and shape it as
`{schemaUid, attester, data, revoked: revocationTime>0, expirationTime,
attestationTime: time}` — `revocationTime`/`time` from the same struct.
Offline crypto validation needs only node + the two JSON files.

## Verdict matrix (all asserted by tests)

VALID · INVALID (network/schema/issuer/field-mismatch/future-dated) ·
EXPIRED · REVOKED · SUPERSEDED · INCOMPLETE (structure/decode/no-trust-pin) ·
UNSUPPORTED (schema_version) · UNVERIFIABLE (no chain view). The eight-verdict
taxonomy is preserved; unknowns fail closed.
