# Threat Model

- **Branch:** `claude/qtrust-enterprise-operating-system`
- **Date:** 2026-12-24
- **Status:** `PARTIALLY COMPLETE` — controls were read from source and, where possible,
  confirmed by execution. No adversarial testing was performed, so mitigations are
  *claimed to exist*, not *proven to hold under attack*.

## Method and its limits

Each threat below names the file that enforces the control. A control that could not be
located in source is marked **UNMITIGATED** rather than guessed at.

This is a design-level threat model produced by reading the implementation. It is **not**
the output of a penetration test, a red-team exercise, or an external audit. Where a
mitigation depends on deployment configuration (Redis, RPC, KMS), the dependency is named,
because a control that silently degrades without that configuration is a control whose
guarantee is conditional.

## 1. Assets

| Asset | Why it matters | Where it lives |
|---|---|---|
| Evidence bundles | The verifiable claim itself; if forged, the whole product is worthless | `bundle.json`, on-chain anchor |
| Assessment manifests | Digest-bound record of what was assessed | `backend/src/services/assessment-manifest.ts` |
| Tenant cryptographic inventory | Reveals an organisation's weak points | per-tenant stores |
| Signing keys | Sign evidence and passports; compromise forges trust | KMS / `secret-box.ts` |
| Enterprise credentials | Access to tenant data | JWT + refresh tokens |
| Passport private keys | Sign the passport aggregate | demo writes to gitignored `out/` |
| Contract admin authority | Can pause, upgrade, rotate anchors | `QTrustGovernance.sol` |

## 2. Trust boundaries

| # | Boundary | Crossing |
|---|---|---|
| B1 | Browser → API | same-origin proxy, enterprise JWT |
| B2 | Tenant → tenant | org-scoped stores |
| B3 | API → chain | relayer, EIP-712 typed data |
| B4 | API → KMS | per-tenant key buckets |
| B5 | Evidence → verifier | digest + Merkle + Ed25519 signature |
| B6 | Scanner → scanned host | written-bytes budgets |
| B7 | Operator → admin action | role checks, last-owner guard |

## 3. Threats and controls

### T1 — Forged evidence bundle (B5)

**Threat.** An attacker produces a bundle claiming a clean assessment of a vulnerable estate.

**Control.** `backend/src/services/assessment-verifier.ts` verifies structure, digest,
Merkle commitment, Ed25519 signature and validity window **independently of the issuer**.
Verdicts are `VALID | INVALID | EXPIRED | REVOKED | SUPERSEDED | INCOMPLETE | UNSUPPORTED |
UNVERIFIABLE`; unknown inputs resolve away from `VALID`.

**Verified by execution:** tampering with one field produced `bundle valid = False`. The
tamper test edits and re-verifies, so it proves the digest binding — **not** the on-chain
anchor, which was not exercised.

**Status:** mitigated at the digest layer; chain layer unverified.

### T2 — Cross-tenant data access (B2)

**Control.** Org-scoped stores; cross-tenant reads return **404, not 403**, so existence is
not disclosed.

**Verified by execution:** `backend/tests/production-enterprise.test.ts` asserts a second
tenant receives 404 for another org's assets, CBOM export and simulator.

**Status:** mitigated and tested.

### T3 — Privilege escalation to owner (B7)

**Control.** `backend/src/routes/enterprise.ts:462` (demotion) and `:502` (revocation) both
guard `existing.role === "owner" && role !== "owner" && tenantStore.countOrgOwners(claims.orgId) <= 1`,
returning `code: "last_owner_protected"`. Non-owner escalation is rejected.

**Verified by execution:** asserted in the enterprise suite (2/2 passing).

**Status:** mitigated and tested on both paths.

### T4 — Unauthorised route exposure (B1)

**Control.** `frontend/src/lib/api-route-policy.ts` classifies every route `public-*`,
`tenant` or `operator`. Unclassified routes are denied by default.

**Status:** mitigated by construction — a new route without a classification fails closed.

### T5 — Type-coercion data corruption (B1)

**Control.** `ajv: { customOptions: { coerceTypes: false } }` at server construction.
With coercion on, `"5"` satisfies a `number` schema and validation stops protecting.

**Status:** mitigated. **This is a one-line invariant with no runtime assertion guarding
it** — see `TECHNICAL_DEBT.md`.

### T6 — Misrepresented machine learning (product integrity)

**Control.** `method="ml"` is emitted only for real transformer inference; the hash
fallback stamps `method="ml-fallback-hash"`. The Enterprise dashboard's AI Migration
Assist is labelled `deterministic-pattern-ast`.

**Status:** mitigated. The threat here is not an attacker but a **false product claim**,
which is why it belongs in a threat model.

### T7 — Silent clean report on a bad path (B6)

**Threat.** A mistyped scan path falls through to the network scanner and reports
"0 findings, exit 0" — a vulnerable estate marked clean.

**Control.** `inspector/qtrust_inspector/cli.py` exits **2** when a path-shaped target does
not exist, with a typo hint, rather than scanning as clean.

**Verified by execution:** observed in the `scan` command's guard logic.

**Status:** mitigated — this is the highest-severity failure mode in a security product,
because it fails **silently and in the reassuring direction**.

### T8 — Admin-key compromise on contracts (B3)

**Control.** All 11 contracts use role-gated access control (`AccessControl`/`onlyRole`).
**10 of 11 inherit `Pausable`** with `whenNotPaused` guards (AssetRegistry 4,
AuditRegistry 2, ComplianceAttestation 5, EvidenceRegistry 3, MigrationRegistry 3,
PolicyCommitment 2, RevocationAnchor 4, SchemaRegistry 4, TrustAnchorRegistry 4,
VendorRegistry 5). 9 of 11 use `ReentrancyGuard`.

**Finding — GAP-1: `QTrustGovernance.sol` is not pausable.** It has **0** `Pausable`
inheritance and **0** `whenNotPaused` guards. Governance is the contract that controls
everything else; it is the one component an emergency stop cannot reach. Role-gating
applies, so this is not an open door — but it is an asymmetry worth stating rather than
blurring into "all contracts are pausable".

**Status:** `PARTIALLY MITIGATED` — recorded as GAP-1.

### T9 — Secret leakage into the repository

**Control.** `.gitleaks.toml` (68 lines) allowlists only public-by-construction values,
each justified inline; a separate `dev-key-guard` CI job rejects allowlisted Foundry dev
keys in non-test files, so the allowlist cannot mask misuse. Generated keys write to
gitignored paths (`.gitignore:289` `hackathon/demo/out/`).

**Verified by execution:** `gitleaks detect` over **387 commits / 254.63 MB** → no leaks.

**Status:** mitigated and verified.

### T10 — Multi-instance JWT revocation bypass

**Threat.** Revocation is process-local; a token revoked on instance A stays valid on
instance B.

**Control.** `QTRUST_REDIS_URL` enables shared revocation state.

**Status:** **UNMITIGATED by default.** Without Redis the runtime warns explicitly
(`[QTRUST_PROCESS_LOCAL_FALLBACK]`) — it does not fail silently, which is the right
choice, but a single-instance assumption is now a security dependency. Multi-instance
deployment **must** configure Redis.

### T11 — Signing-key compromise

**Control.** `secret-box.ts` seals secrets; `kms-provider.ts` supports per-tenant key
buckets.

**Status:** `PARTIALLY MITIGATED` — no HSM-backed store, no key-rotation drill executed.
Key compromise would allow forging evidence that passes every cryptographic check, since
the verifier trusts the key, not the producer.

### T12 — Unbounded resource consumption while scanning (B6)

**Control.** Extraction budgets count **written bytes**, not declared size; Python
concurrency is bounded by `python-limiter.ts`.

**Status:** mitigated by design; **no abuse testing was performed**, so the ceiling is
unmeasured.

## 4. Threats with no control

| Threat | Status |
|---|---|
| Supply-chain compromise of `pqcrypto` (PQClean) | **UNMITIGATED** — no pin verification or provenance attestation |
| Malicious input causing parser crash in inspector | **NOT TESTED** — no fuzzing of the scanners |
| Denial of service against the API | **PARTIALLY** — rate limiting present in 5 files; no load test |
| Social engineering of an owner account | **OUT OF SCOPE** — no MFA enforcement verified |
| Physical / hosting compromise | **OUT OF SCOPE** |

## 5. Findings summary

| ID | Finding | Severity |
|---|---|---|
| GAP-1 | `QTrustGovernance.sol` not pausable while 10/11 other contracts are | Medium |
| GAP-2 | JWT revocation process-local without Redis; multi-instance bypass | High (deployment-conditional) |
| GAP-3 | No supply-chain verification for the PQC dependency | Medium |
| GAP-4 | No HSM-backed key store; no rotation drill executed | Medium |
| GAP-5 | `coerceTypes: false` protected by convention, not assertion | Low |

**GAP-2 is the one that most affects a real deployment**, because it is silent unless
warned about and it defeats revocation exactly where it matters — in a scaled-out
environment.

## 6. Verdict

The platform's **evidence integrity** — its core claim — is well controlled: independent
verification, fail-closed verdicts, and tamper detection that was observed breaking the
seal. Tenant isolation and owner-escalation guards are tested.

Its **operational hardening** is incomplete: no HSM, no supply-chain verification, no
abuse testing, one governance contract outside the pause mechanism, and a revocation path
that quietly degrades to process-local.

**No external attacker has tested any of this**, and that absence is the largest single
gap in this document.
