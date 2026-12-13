# DeFy'27 Audit — 07 Web3 Architecture Review

Source: Agent 2 protocol research (official EAS/Sign sources fetched
2026-12-12) + lead verification of repo-side claims.

## What exists today (verified, cite-checked)

Q-Trust is **not** "Web2 scanner + token sticker". It has 11 UUPS
registries (incl. `EvidenceRegistry`, `ComplianceAttestation`,
`TrustAnchorRegistry`, `RevocationAnchor`, `QTrustGovernance`
7-day timelock), EIP-712 gasless signing with on-chain nonces,
hash-chained evidence ledger, Ed25519 certification bundles, and —
critically — `contracts/script/RegisterSchemas.s.sol` already
registers 3 EAS schemas (compliance/milestone `revocable:true`) on
the Base predeploy `0x4200…0020` (lead-read, lines 20-51).

Element check vs the proposed commit-bound architecture:

| Element | Exists? | Evidence / gap |
|---|---|---|
| Repo + commit SHA as scan input | Ref yes, **SHA no** | `repo-scan.ts` accepts ref; result carries ref string, not resolved SHA (A3/A2 agree) |
| Scanner/engine/config/model identity | **Missing** | grep `scanner_version|engine_version` = 0 hits (lead-verified) |
| Evidence bundle hash | Yes | hash chain + `evidenceRoot`/`riskSummaryHash` |
| Assessment ID + timestamp + validity | Yes | `ComplianceAttestation` deterministic ID, `validUntil` |
| Revocation | Yes (on-chain) | `revoke*` paths; bundles: opt-in policy check |
| Supersession pointer | **Missing** | grep `supersedes` = 0 (lead-verified) |
| Public third-party verification | **Missing** | only own `verify.ts`/pages; no EAS explorer/indexer surface wired |

## Protocol decision (evidence-based)

- **EAS: adopt as public mirror.** Predeploys on Base + Base Sepolia,
  free, revocable schemas, TS SDK v2.10.0 (npm-verified), easscan as
  the independent verification surface judges can open without
  trusting Q-Trust. Est. 2–4h in-hackathon.
- **Sign Protocol: reject for this event.** Official docs/DNS
  unreachable 2026-12-12; org renamed; SDK last published 2025-05.
  Betting a 24h demo on unverifiable infra violates feasibility
  judging. (Both A2 and A5 independently failed to reach it —
  convergent evidence.)
- **In-house contracts: keep as system of record.** Already built,
  audited-by-tests, timelock-guarded; add the bound manifest +
  `supersedes` (Option B-lite, append-only storage per M-4 pattern).

**Recommended architecture (A + B-lite):** source of truth stays
`EvidenceRegistry`/`ComplianceAttestation`; each assessment also
mirrors one EAS attestation (extended schema: repo, commitSha,
engineVersion, configHash, modelId, evidenceRoot, assessmentId,
supersedes) — easscan becomes the "don't trust us, check here" page.

## Architecture diagram (actual, verified paths)

```
[Browser UI] --proxy(operator/public)--> [Fastify API] --> [Postgres evidence chain]
     |                                        |  \--> [Python inspector / scanner svc]
     |                                        |  \--> [codeload tarball fetch (pinned host)]
     |                                        \----> [Relayer: EIP-712 verify -> nonce -> tx]
     |                                                      |
[HF Space: browser ONNX]                            [11 UUPS registries + Timelock (Base Sepolia)]
                                                            |
                              [Public verify: /v pages (own svc)] --(to add)--> [EAS mirror + easscan]
```

## Lifecycle gaps to close in roadmap

New assessment → supersede (pointer) → stale-by-`validUntil` →
revoke (on-chain exists; add UI + bundle-check default-on) →
dispute (declare out-of-scope for hack; design note only). Freshness
must be computed from `validUntil`/anchored timestamp, never from
collected-at UI claims. Never put findings/source on-chain — roots
and hashes only (already the design; keep it).
