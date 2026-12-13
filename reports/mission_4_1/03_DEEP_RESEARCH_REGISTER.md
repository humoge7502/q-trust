# Mission 4.1 — Deep Research Register (Phase 2 inputs)

Sources verified this session via research agents (official docs/repos only).

## EAS / Base (A1)

| Fact | Source | Establishes |
| --- | --- | --- |
| SchemaRegistry `0x4200…0020`, EAS `0x4200…0021` on Base + Sepolia | Base protocol spec (docs.base.org/specifications/base-protocol/execution/predeploys) | Addresses unchanged by Isthmus upgrade |
| Deployed EAS = v1.4.1-beta.3, EIP-1967 proxy → impl `0xb6288DE3…1Ad4` | Basescan predeploy page (compiler v0.8.19) | Nested `AttestationRequest{schema, data{recipient, expirationTime, revocable, refUID, data, value}}`; attest is payable |
| UID = keccak256(abi.encodePacked(schema, recipient, attester, time, expirationTime, revocable, refUID, data, bump)) | eas-contracts v1.4.0 EAS.sol | Capture UID from `attest()` return / `Attested` event |
| Read via `getAttestation(uid)`; revoked iff `revocationTime>0`; expired iff `expirationTime>0 && now>expirationTime` | IEAS/Common.sol v1.4.0 | No boolean valid getter — client-side evaluation (our verifier does this) |
| `register(schema, resolver, revocable)` permissionless; UID=keccak(encodePacked(schema,resolver,revocable)) | SchemaRegistry.sol v1.4.0 | Resolver address is part of UID — zero-resolver registration must match verifier expectation |
| Base Sepolia RPC `https://sepolia.base.org`, chainId 84532 | Base connect docs; **live-verified this session**: eth_getCode(0x4200…0021) returns bytecode, eth_chainId = 0x14a34 | Sepolia predeploy live |
| No EAS advisories 2025–2026; predeploy is upgradeable by Base governance (ProxyAdmin 0x…0018) | eas-contracts releases; Base docs | Governance risk: pin impl `0xb6288DE…` in release notes, re-verify after Base forks |

**Q-Trust compatibility check (this session):** `eas-anchor.ts` ATTEST_REQUEST_TYPES
already encodes the nested v1.4 shape `{schema, data:{recipient, expirationTime,
revocable, refUID, data, value:uint256}}` with `value: 0` — compatible with the
deployed 1.4.1-beta.3. A flat 5-tuple would have reverted live; ours does not.
Recipient `0x0` is contract-permitted but may hide attestations from indexers
that filter by recipient — our verifier reads chain state directly, unaffected.

**Does NOT establish:** that our schema is registered (needs owner key), or
Sepolia impl address pinning (mainnet impl recorded; Sepolia impl to be
captured at registration time in §05 runbook).

## Trivy (A2)

| Fact | Source | Establishes |
| --- | --- | --- |
| DB is OCI artifact; default order mirror.gcr.io then ghcr.io; tag = schema number (`:2`) | trivy.dev/docs/configuration/db | GHCR direct is an official path |
| `TRIVY_TIMEOUT` default 5m; no resume on failed copy; `TRIVY_DB_PARALLEL` does not exist; offline = `--download-db-only` + `--skip-db-update` | trivy source pkg/flag, pkg/db; troubleshooting page | Root cause of M4 failures: slow link + 5m deadline + no resume |
| SARIF driver name "Trivy", version from app; CRITICAL/HIGH→error, MEDIUM→warning | trivy pkg/report/sarif.go | Our severity mapping aligns |
| Apache-2.0, active (v0.77.0, 2026-12-01) | GitHub aquasecurity/trivy | Safe long-term engine choice |

**Applied:** runner now defaults `TRIVY_DB_REPOSITORY=ghcr.io/aquasecurity/trivy-db:2`,
`TRIVY_TIMEOUT=20m`, warm-up `--download-db-only`, then `--skip-db-update`.
Result: genuine two-engine merge `multi_engine=true` (20 findings) — see §08.

## Competitive research inputs

Carried from DeFy'audit A5 (primary sources, preserved package) +
to be refreshed in §12 (Scorecard/BadgeApp/Sonar/GitHub provenance/EAS).
No new competitor claims are made from snippets in this mission.
