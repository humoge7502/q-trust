# Mission 4.1 — EAS & Base Protocol Validation (Phase 2)

## Live chain facts (verified this session, no key required)

- Base Sepolia RPC `https://sepolia.base.org` → `eth_chainId` = `0x14a34` (84532) ✓
- `eth_getCode(0x4200000000000000000000000000000000000021)` → EAS predeploy bytecode present ✓
- Deployed protocol v1.4.1-beta.3 (Basescan); our encoder's nested tuple matches (see §03).

## Schema validation (offline, complete)

Bound-assessment schema string (RegisterSchemas.s.sol, 4th schema, revocable=true):
`string repository,string commitSha,string engineId,string engineVersion,bytes32 manifestDigest,bytes32 evidenceDigest,bytes32 assessmentId,bytes32 supersedes,uint64 validUntil`

Cross-checked field-by-field against `eas-anchor.ts` encode/decode:
order identical; `supersedes` zero-bytes32 when null; `validUntil` uint64;
encode→decode round-trip asserted in `eas-verifier.test.ts` (17 tests).
Schema UID (once registered) = keccak256(abi.encodePacked(schemaString,
resolver=0x000…0, revocable=true)) per SchemaRegistry v1.4.0 — the verifier's
`expectedSchemaUid` must be exactly this value; `QTRUST_EAS_SCHEMA_UID` is the
single source, and the anchor throws `EasNotConfiguredError` without it.

## What remains owner-gated (exact runbook — nothing executed)

`QTRUST_DEPLOYER_PRIVATE_KEY` is UNSET in this environment. The live sequence,
ready to run the moment the owner authorizes (testnet first):

```bash
export QTRUST_DEPLOYER_PRIVATE_KEY=…        # owner env only, never chat
export QTRUST_BASE_SEPOLIA_RPC=https://sepolia.base.org
forge script contracts/script/RegisterSchemas.s.sol \
  --rpc-url "$QTRUST_BASE_SEPOLIA_RPC" --broadcast \
  --private-key "$QTRUST_DEPLOYER_PRIVATE_KEY"
# → capture BOUND_ASSESSMENT_SCHEMA_UID from the script log
# → set QTRUST_EAS_SCHEMA_UID=<uid>, QTRUST_EAS_SIGNER_KEY=<same key>
node backend/dist/scripts/verify-assessment.js \
  --manifest <manifest.json> --attestation <attestation.json> \
  --schema-uid "$QTRUST_EAS_SCHEMA_UID" --chain-id 84532 \
  --trusted-issuer <deployer-address>
```

Expected live proof once run: register tx + attest tx hashes, Attested event
UID, `getAttestation(uid)` fields matching the manifest (repository, commitSha,
manifestDigest as 0x-hex, attester == deployer), Basescan lookup. Until then
the honest status is: **schema + encoder validated offline; live registration
NOT EXECUTED (owner key required)** — deliverable §05 records this verbatim
rather than claiming testnet evidence that does not exist.

## Risks recorded

1. Predeploy is upgradeable (Base ProxyAdmin) — pin impl `0xb6288DE3…1Ad4`
   (mainnet); capture Sepolia impl at registration and re-verify after forks.
2. Recipient `0x0` may be filtered by some indexers/explorers — our verifier
   reads chain state via RPC directly and is unaffected; Basescan attestation
   lookup by UID still works.
3. Resolver=zero means no on-chain schema enforcement of field types —
   integrity rests on digest recomputation (verifier), by design.
