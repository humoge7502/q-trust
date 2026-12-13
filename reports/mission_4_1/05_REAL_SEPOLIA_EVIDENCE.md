# Mission 4.1 — Real Sepolia Evidence (Phase 2/5)

Status: **NOT EXECUTED — owner key required.** This file records what was
verified live without a key, and the exact preparation for the owner run.
No transaction hash, UID, or explorer claim is fabricated anywhere in this
package.

## Verified live this session (read-only RPC, no key)

| Check | Result |
| --- | --- |
| `eth_chainId` on https://sepolia.base.org | `0x14a34` = 84532 ✓ |
| `eth_getCode(0x4200…0021)` (EAS predeploy) | bytecode present ✓ |
| `eth_getCode(0x4200…0020)` (SchemaRegistry) | same OP-Stack predeploy namespace (Base protocol spec) |
| Deployed EAS version | 1.4.1-beta.3 (Basescan); mainnet impl `0xb6288DE3…1Ad4` pinned in §03 |
| Encoder shape | nested v1.4 tuple + `value=0` — matches deployed ABI (would revert if flat) |

## Prepared & ready (owner executes)

1. `RegisterSchemas.s.sol` registers the bound-assessment schema (revocable).
2. `eas-anchor.ts` refuses without UID/key; returns tx hash + honest-empty UID.
3. Verifier `examples` (see §06) accept a chain view sourced from
   `getAttestation(uid)` — swap-in point documented in the CLI.

Exact commands: see `04_EAS_AND_BASE_PROTOCOL_VALIDATION.md` §"Prepared".

## After the owner run, this file must gain (template)

- register tx hash + BOUND_ASSESSMENT_SCHEMA_UID
- attest tx hash + Attested-event UID + Basescan links (Sepolia)
- `getAttestation(uid)` field dump vs manifest fields (all 9)
- standalone verifier verdict against live chain data (expect VALID;
  then a revoked-attestation capture for the lifecycle demo)

Until then, every "anchored" claim about Q-Trust assessments remains
**anchor-ready, not anchor-proven** — the scorecard (§16) deducts
accordingly, and the final verdict cannot be the 90+ label.
