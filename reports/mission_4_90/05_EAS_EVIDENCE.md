# Q-Trust — EAS Anchoring Evidence (Mission 4, R-2)

## Design

- The existing Q-Trust registries remain the system of record. EAS is a
  **public mirror**: the bound-assessment schema is registered on the EAS
  predeploy (`0x4200000000000000000000000000000000000020` SchemaRegistry,
  `0x4200000000000000000000000000000000000021` EAS) so anyone can read the
  same commitment from public infrastructure without Q-Trust servers.
- Schema (registered by `contracts/script/RegisterSchemas.s.sol`, 4th schema,
  `revocable: true`):
  `string repository,string commitSha,string engineId,string engineVersion,bytes32 manifestDigest,bytes32 evidenceDigest,bytes32 assessmentId,bytes32 supersedes,uint64 validUntil`
- The TypeScript encoder (`backend/src/services/eas-anchor.ts`) byte-matches
  that field order; `decodeBoundAssessmentData` round-trips it (tested).

## Fail-closed behavior (tested, `backend/tests/eas-verifier.test.ts`)

- Missing `QTRUST_EAS_SCHEMA_UID` → `EasNotConfiguredError` thrown **before**
  any transaction attempt. No silent no-op, no fake success.
- Missing signer key → throws. The service never signs with a invented key.
- The returned `attestationUid` is honestly empty at submission time: an EAS
  UID is derived at inclusion, so the anchor returns the tx hash and the
  verifier resolves the UID from chain data afterwards. Nothing is
  fabricated.

## Live transaction status — NOT EXECUTED (owner action)

No live EAS registration or attestation was performed in this mission:
`QTRUST_DEPLOYER_PRIVATE_KEY` is not set in this environment, and Mission 4
forbids irreversible production transactions without owner authorization.

Exact owner commands (Base Sepolia testnet unless the owner chooses mainnet):

```bash
# 1. register the bound-assessment schema (existing script, extended)
export QTRUST_DEPLOYER_PRIVATE_KEY=…   # owner supplies via env, never chat
forge script contracts/script/RegisterSchemas.s.sol \
  --rpc-url https://sepolia.base.org --broadcast \
  --private-key "$QTRUST_DEPLOYER_PRIVATE_KEY"
# → note BOUND_ASSESSMENT_SCHEMA_UID from the log

# 2. anchor a manifest (backend, once QTRUST_EAS_SCHEMA_UID is set)
QTRUST_EAS_SCHEMA_UID=0x… node -e "…"   # eas-anchor.anchorAssessmentToEas(...)
```

Until step 1 runs, any claim of a live EAS attestation would be false, and
this package does not make one. The code path is exercised offline by
13 adversarial tests (encode/decode round-trip, tamper → mismatches,
revoked/expired/superseded verdicts, null-chain → UNVERIFIABLE) and the
standalone CLI (see §06).

## Contract-side binding (parallel mirror)

`ComplianceAttestation.bindAssessmentManifest` commits the same fields
(repository, commitSha as bytes32, manifestDigest, engineId/Version,
supersedes) into the registry, with guards: owner-only, bind-once,
non-zero SHA/digest, supersedes must exist, same org, and not already
superseded. `getAssessmentStatus` returns
Unknown/Active/Expired/Revoked/Superseded — the same vocabulary the
standalone verifier uses. Deploying this extension requires the UUPS
upgrade path under the 7-day timelock (owner action, §18).
