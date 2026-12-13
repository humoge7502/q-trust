# 07 — EAS & Contracts (Mission 4.2)

**Date:** 2026-12-13
**Method:** fresh-context contract audit + lead live-RPC verification.
No transactions sent. No upgrades executed. Owner keys untouched (unset).

## EAS wire encoding — RESOLVED (the 4.1 open question)

The contract audit flagged that `eas-anchor.ts` encodes the nested
`attest((bytes32,(address,uint64,bool,bytes32,bytes,uint256)))` while its
header claimed "v1.2.x" predeploys. Resolved **empirically** against the
live Base Sepolia predeploy (read-only):

- Proxy `0x4200…0021`, EIP-1967 impl slot →
  `0xc919d2c8d3a7b617fea7604b68d862027bd02e64` (17,582 bytes bytecode).
- Impl bytecode dispatcher contains **`0xf17325e7`** exactly once — the
  nested-selector our encoder produces (computed via `cast sig`).
- Legacy flat selectors `0xcea69276` / `0x7c56ecda` and the auditor's
  guessed `0x54bf18f9`: **0 occurrences**.
- Control: known-good `getAttestation(bytes32)` selector `0xa3112a64`
  present once; `getAttestation(0x00…00)` returns a zeroed struct
  (contract is live and answering).
- Bare/encoded `eth_call` probes revert on all selectors (state-changing
  function with zero-value context — inconclusive by design; the bytecode
  evidence is definitive).

**Conclusion:** our encoding matches the deployed predeploy. A mismatch
would revert in `writeContract` anyway (never silent corruption). Header
in `eas-anchor.ts` corrected with this evidence + re-verification steps
for future predeploy upgrades. **Status: Externally verified.**

Schema byte-compare (audit-confirmed): `RegisterSchemas.s.sol` ==
`eas-anchor.ts` BOUND_ASSESSMENT_SCHEMA, 175 bytes, `cmp` clean.

## Contract defects found and fixed (`ComplianceAttestation.sol`)

| # | Defect (severity) | Fix | Test |
|---|---|---|---|
| C-1 | Self-supersession: `bind(X, supersedes=X)` stored, then X forever reported Superseded (P2) | `SelfSupersession` revert | `test_SelfSupersessionReverts` |
| C-2 | Revoked attestation could be bound → "bound" coexisting with Revoked (P2) | `AttestationRevoked` revert | `test_BindRevokedAttestationReverts` |
| C-3 | Revoked predecessor could be superseded (P2) | `SupersedesRevoked` revert | `test_SupersedeRevokedReverts` |
| C-4 | `SupersedesMismatch` args both equal (useless diagnostics) (P3) | `(supersededId, existingSuccessorId)` | expectation updated |
| C-5 | Status views diverge (`isComplianceValid` ignores supersession) (P3) | Documented authoritative view | NatSpec only |

Still open by design: O(n) supersession scans over `_attestationsByOrg`
(bounded by operator-controlled attestations per org; documented in code).
A storage-map redesign is future work, not a 4.2 change — binds are rare
and owner-initiated.

## Invariant suite — the headline 4.2 engineering finding

The 4.1 invariant suite **never successfully bound anything**: attestation
IDs (from org/framework/score/totalRules/timestamp) collided because the
handler varied only `evidenceHash` (outside the preimage) and `score` by
`seed % 20` at constant timestamps. Every "successes ≤ attempts" invariant
was trivially true at zero. Supersession was never fuzzed (always
`bytes32(0)`).

4.2 fixes: full-range score/totalRules per seed; 1-in-4 non-zero
supersedes fuzzing; call-count-gated anti-vacuity invariant; named-enum
superseded-status invariant. Debugging notes (foundry checks invariants
after every call; `afterInvariant` fires in failure replay too) are in
the test comments. **Result: 236/236 forge tests, ~33k calls/action with
genuine binds.** This is exactly the class of defect Mission 4.2 exists
to catch — reported prominently rather than smoothed over.

## Confirmed clean (unchanged)

- Storage append-only (slot 9 `ManifestBinding`); no field inserted above
  existing slots.
- Bind access control: existence, owner-only, bind-once, non-zero
  commit/digest, bounded strings.
- Cross-org + double-supersession guards (logic correct; see C-4 for the
  diagnostics fix).
- UUPS governance: `_disableInitializers`, admin = timelock, G-2 allowlist
  + `proxiableUUID` probe (unchanged this mission).

## Owner-gated (never executed here)

- Live EAS schema registration + attestation on Base Sepolia
  (`QTRUST_DEPLOYER_PRIVATE_KEY` unset; runbook in `docs/DEMO_RUNBOOK.md`).
- Timelock UUPS upgrade to deploy the C-1…C-4 guards on-chain.
- Mainnet decisions (chain, budget, audit) — §19.

## Verification

`forge test`: **236 passed, 0 failed** (21 suites). Gas medians from 4.1
unchanged in approach (bind still one SSTORE set + bounded scan).
