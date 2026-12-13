# Q-Trust — Standalone Verifier (Mission 4, R-2/R-9)

## What it is

`backend/src/services/assessment-verifier.ts` — a pure function
(`verifyAssessment`) plus CLI (`backend/src/scripts/verify-assessment.ts`,
compiled to `dist/scripts/verify-assessment.js`). It trusts **nothing** from
the Q-Trust backend: the caller supplies the manifest JSON and the chain
attestation view (fetched independently from EAS/chain, or from a file for
offline use), and the verifier recomputes every digest.

## Verdict taxonomy

| Verdict | Meaning |
| --- | --- |
| `VALID` | All fields match, issuer trusted, in validity window, not revoked/superseded |
| `INVALID` | Wrong network/schema/issuer, or attestation fields != manifest fields |
| `EXPIRED` | Past expiration (schema expirationTime, else decoded validUntil) |
| `REVOKED` | Revoked on-chain |
| `SUPERSEDED` | A newer bound assessment supersedes this one |
| `INCOMPLETE` | Manifest structurally invalid or attestation data undecodable |
| `UNSUPPORTED` | Unknown manifest schema_version |
| `UNVERIFIABLE` | Chain view unavailable (RPC/explorer failure) — **never a pass** |

## CLI contract

```
node dist/scripts/verify-assessment.js \
  --manifest <manifest.json> --attestation <attestation.json> \
  --schema-uid <expected uid> --chain-id <expected chain id> \
  [--trusted-issuer <addr,addr>] [--rpc-url <url>] [--actual-chain-id <id>]
```

Exit codes: `0` VALID · `1` INVALID-family · `2` INCOMPLETE/UNSUPPORTED ·
`3` UNVERIFIABLE.

## Evidence captured this session (fixtures in `evidence/`)

| Case | Verdict | Exit | Why |
| --- | --- | --- | --- |
| Torn manifest (`findings_count` edited post-issue) | `INCOMPLETE` | 2 | "assessment_id does not match identity fields (tampered or stale)" |
| Missing attestation file | `UNVERIFIABLE` | 3 | Infrastructure failure is reported, never upgraded |
| Tampered manifest (unit test) | `INCOMPLETE` | — | assessment_id recompute mismatch |
| Wrong-manifest attestation (unit test) | `INVALID` | — | field mismatches listed by name |
| Untrusted issuer / wrong network / wrong schema (unit) | `INVALID` | — | identity checks before freshness |
| Revoked / expired / superseded (unit) | `REVOKED` / `EXPIRED` / `SUPERSEDED` | — | lifecycle states reachable and distinct |
| schema_version 99 (unit) | `UNSUPPORTED` | — | forward-compat honesty |
| Null chain view (unit) | `UNVERIFIABLE` | — | fail-closed |

All 13 cases are asserted in `backend/tests/eas-verifier.test.ts` (13/13
pass in the full regression). The CLI smoke runs above used the generated
sample manifest (`evidence/qt-manifest-sample.json`, torn copy in
`evidence/qt-manifest-torn.json`).

## Bundle verifier lifecycle (Phase 6 companion)

`verifyCertificationBundle` (`certification.ts`) now additionally returns
`lifecycle_state`: `ACTIVE | EXPIRED | NOT_YET_VALID | INVALID |
REVOKED_UNCHECKED`. A bundle whose policy requires revocation proof but
whose snapshot carries no revocation root verifies as **not valid** with
state `REVOKED_UNCHECKED` — revocation is never quietly assumed. The
frontend verifier page displays this state in words (see §09).
