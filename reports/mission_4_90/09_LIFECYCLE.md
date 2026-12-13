# Q-Trust — Revocation / Expiration / Supersession Lifecycle (Mission 4, Phase 6)

## The defect

The `default` certification policy shipped with
`require_revocation_root: false` and `max_validity_days: 365`. Under the
default policy the service would happily sign a 1-year bundle whose
revocation status was merely *asserted* — the caveat text admitted it
("revocation status is asserted, not proven") but the signature still
issued. A display-only caveat on a signed claim is not a control.

## What changed (`backend/src/services/certification.ts`)

1. **Default policy fails closed now:**
   - `require_revocation_root: true` (all three policies require proof).
   - `max_validity_days: 90` (was 365; matches the audit freshness window).
   - Description updated to say what the policy actually demands.
2. **Issuance refuses on unprovable revocation:** in addition to the
   missing-root refusal, an *unchecked* revocation read
   (`checked: false`) is now a refusal — "revocation status could not be
   checked — refusing to issue without proof". This covers RPC failures
   returning `{checked:false, root:null}` — previously (default policy)
   those issued with a caveat.
3. **Explicit lifecycle state in verification:**
   `BundleVerification.lifecycle_state` ∈
   `ACTIVE | EXPIRED | NOT_YET_VALID | INVALID | REVOKED_UNCHECKED`.
   Precedence: crypto/structure failure → INVALID; window failures →
   EXPIRED/NOT_YET_VALID; policy-requires-root but snapshot carries none
   → REVOKED_UNCHECKED **and `valid` forced false** with an explicit
   reason; else ACTIVE.
4. **Frontend displays it in words**, not just a boolean:
   `certification-verifier.client.tsx` renders a "Lifecycle state" row
   (e.g. "Revocation unproven — this bundle's policy requires a revocation
   root but the snapshot carries none. Revocation status was NOT
   verified."), styled danger unless ACTIVE.

## Contract-side lifecycle (R-1, `ComplianceAttestation`)

- `AssessmentStatus` enum: Unknown / Active / Expired / Revoked / Superseded.
- `getAssessmentStatus(id)` derives it from stored state + `validUntil` +
  supersession scan — same vocabulary as the standalone verifier (§06).
- `bindAssessmentManifest` enforces: owner-only, bind-once
  (`ManifestAlreadyBound`), non-zero commit SHA and digest, supersedes
  must exist / same org / not already superseded
  (`SupersedesMismatch`, `SupersedesOrgMismatch`).
- Forge tests: 7 new lifecycle tests (bind, double-bind revert, non-owner
  revert, zero-SHA revert, supersession marks prior, double-supersession
  revert, expired+revoked status) — suite 232/232.

## Tests changed (no silent weakening)

- `certification-policy.test.ts`: policy pins updated to the new values
  (this is the honest-contract update the test file itself demands —
  "every flag is pinned twice: once as data, once as behaviour");
  registry-copy test inverted to match (`true` now); validity LIMITS
  `[90, 180, 90]`; revocation behavior test rewritten: missing root
  refuses under **all three** policies, and a new test asserts the
  unchecked-read refusal (including root-present-but-unchecked).
- `certification.test.ts`: the CONDITIONAL-bundle test no longer relies
  on the rootless caveat (it now exercises the missing-audit caveat, and
  a NEW test asserts rootless issuance refuses under default); the
  assets-gate fixture now carries a valid root so it isolates the assets
  refusal exactly (assertions unchanged in intent); lifecycle assertions
  added (ACTIVE / EXPIRED / NOT_YET_VALID; tampered-root snapshot never
  reports ACTIVE).
- Result: certification suites 186/186; full backend 466p/2s.

## Known boundary (stated honestly)

The frozen golden fixture `sdk/tests/fixtures/certification_bundle.json`
still carries the old policy block (`require_revocation_root: false`,
365d) — it is a signed historical vector verified byte-for-byte across
languages, so it is deliberately untouched. Phase 6 governs **newly
issued** bundles. A verifier receiving that historical bundle gets the
correct crypto verdicts; the REVOKED_UNCHECKED guard keys off the
*bundle's own embedded policy*, which for that fixture does not require
a root (and its snapshot does carry one anyway).
