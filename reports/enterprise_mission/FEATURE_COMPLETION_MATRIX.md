# Feature Completion Matrix

- **Date:** 2026-12-24
- **Status legend:** `COMPLETE` · `PARTIALLY COMPLETE` · `BLOCKED` · `NOT STARTED` · `REQUIRES EXTERNAL VALIDATION`

**Rule applied to every row:** a capability is `COMPLETE` only when it was *executed*
this session and its output observed. Code existing, tests existing, or a checklist being
ticked is not sufficient. Where a capability runs but a dependent claim is unverified, it
is downgraded to `PARTIALLY COMPLETE` and the gap is named.

## 1. Discovery and inventory

| Capability | Status | Evidence |
|---|---|---|
| Filesystem discovery (certs, keys, source) | `COMPLETE` | 20 assets found across 3 classes from a built estate |
| X.509 certificate parsing | `COMPLETE` | 8 certs read incl. issuer, subject, serial, validity window |
| Private key detection | `COMPLETE` | 8 keys; RSA-1024/2048, ECDSA-P256 |
| Source-code crypto usage scanning | `COMPLETE` | 4 `source_crypto_usage` assets |
| AST-based detection | `COMPLETE` | merged with regex results, de-duplicated |
| Manifest / dependency scanning | `COMPLETE` | `manifest_scanner` runs in the default pipeline |
| Binary scanning | `COMPLETE` | `binary_scanner` runs in the default pipeline |
| CycloneDX CBOM emission | `COMPLETE` | CycloneDX **1.7**, 20 `cryptographic-asset` components, all with `algorithmProperties` |
| SARIF output | `COMPLETE` | `--sarif` wired; multi-engine merge service present and tested |
| Network / host scanning | `PARTIALLY COMPLETE` | `scan_host`, CIDR and pcap paths exist; **no live network scan was performed** |
| Container / k8s policy | `PARTIALLY COMPLETE` | `k8s_policy` and `conformance` commands exist; not exercised this session |

## 2. Classification and risk

| Capability | Status | Evidence |
|---|---|---|
| Quantum vulnerability classification | `COMPLETE` | all 20 asymmetric assets classified `broken` |
| Priority scoring | `COMPLETE` | ranked 100 → 84 with comparable ordering |
| Replacement recommendation | `COMPLETE` | every asset mapped to a named target (ML-DSA-87) |
| Classical weakness detection | `COMPLETE` | RSA-1024 and SHA-1 surfaced alongside quantum risk |
| NIST SP 800-131A mapping | `COMPLETE` | **61.5%** (16/26 rules) |
| CNSA 2.0 mapping | `COMPLETE` | **0.0%** (0/60 rules) |
| HNDL (harvest-now-decrypt-later) scoring | `COMPLETE` | score contributes to risk level and action |

## 3. Planning and migration

| Capability | Status | Evidence |
|---|---|---|
| Phased migration roadmap | `COMPLETE` | 5 phases generated |
| Effort and cost estimation | `COMPLETE` | 28.0 engineer-days; $33,600 at $1,200/day |
| Deterministic what-if simulator | `COMPLETE` | untracked suite asserts determinism and non-mutation of live assets |
| Remediation generation | `PARTIALLY COMPLETE` | `remediation.generate_remediations` and `--auto-remediate` exist; **apply path not exercised end to end on a real repo** |
| Automated code rewriting | `NOT STARTED` | manual review required by design; no codemod shipped |
| Migration progress tracking | `PARTIALLY COMPLETE` | `migration-progress.test.ts` passes; no production data |

## 4. Evidence and attestation

| Capability | Status | Evidence |
|---|---|---|
| Hash-chained evidence ledger | `COMPLETE` | 21 leaves produced |
| Merkle commitment | `COMPLETE` | root `0x9fe479da43cee5d43bd8f62b7fd2bd81…` |
| Bundle signing (Ed25519) | `COMPLETE` | `did:key` issuer; signature verifies |
| Independent verification | `COMPLETE` | structure, digest, merkle, signature, window all PASS |
| Tamper detection | `COMPLETE` | one field changed → `bundle valid = False` |
| Bound assessment manifest | `COMPLETE` | manifest binding invariant suite executes (1000 runs / 100,000 calls, 0 reverts) |
| **Live on-chain anchoring** | `PARTIALLY COMPLETE` | 11 contracts, 249 tests pass; **no live RPC contacted, no transaction submitted** |
| Revocation / supersession | `COMPLETE` | contract-level verified by `RevocationAnchor` suite; verifier distinguishes REVOKED/SUPERSEDED |
| Trust passport | `COMPLETE` | 25.0/100 (Critical), signed, tamper-rejected |

## 5. Post-quantum primitives

| Capability | Status | Evidence |
|---|---|---|
| ML-KEM-768 (FIPS 203) | `COMPLETE` | 1,088 B; roundtrip, tamper, wrong-key, FIPS sizes |
| ML-DSA-65 (FIPS 204) | `COMPLETE` | 3,309 B; 12.93× RSA-2048 signature cost |
| SLH-DSA-SHA2-128s (FIPS 205) | `COMPLETE` | 7,856 B; 309.17 ms sign |
| Classical baseline comparison | `COMPLETE` | RSA-2048 256 B, ECDSA-P256 71 B |
| Backend-absent behaviour | `COMPLETE` | exits 2 with remediation — fail closed, no unmeasured claim |
| Hybrid / production KMS | `PARTIALLY COMPLETE` | `kms-provider.ts` and per-tenant buckets exist; no HSM-backed deployment |

## 6. Enterprise platform

| Capability | Status | Evidence |
|---|---|---|
| Multi-tenancy with org isolation | `COMPLETE` | cross-tenant access returns **404**, asserted in suite |
| 6-role RBAC | `COMPLETE` | `owner/admin/security_engineer/analyst/auditor/viewer`; asserted |
| Member lifecycle | `COMPLETE` | role change + revocation; last-owner guard on **both** paths |
| Owner-escalation prevention | `COMPLETE` | non-owner escalation rejected; asserted |
| Enterprise dashboard UI | `COMPLETE` | 2,207-line component; untracked test passes via frontend config |
| API keys (create/reveal-once/revoke) | `COMPLETE` | wired to `/v1/enterprise/api-keys`; asserted in frontend test |
| Session logout (access + refresh revoke) | `COMPLETE` | `POST /v1/enterprise/auth/logout` wired; asserted |
| Tenant-scoped CBOM export | `COMPLETE` | CycloneDX 1.6 endpoint from persisted assets; asserted |
| What-If simulator API | `COMPLETE` | `POST /projects/:projectId/simulate`; asserted |
| Asset search / filter / delete | `COMPLETE` | `DELETE /projects/:projectId/assets/:assetId`; asserted |
| KMS status / sign / verify / rotate | `PARTIALLY COMPLETE` | endpoints wired; no hardware-backed key store |
| Billing integration | `PARTIALLY COMPLETE` | `billing.ts` and provider tests pass; **no live payment processor** |

## 7. Compliance and reporting

| Capability | Status | Evidence |
|---|---|---|
| Multi-framework compliance mapping | `COMPLETE` | NIST SP 800-131A + CNSA 2.0 measured on the real estate |
| Executive report export | `PARTIALLY COMPLETE` | `GET /v1/billing/enterprise-report` wired; not exercised against live data |
| Certification bundle | `COMPLETE` | structure/vectors/policy/chain tests pass |
| Passport verification API | `COMPLETE` | verifier fail-closed across 8 verdicts |

## 8. Operations

| Capability | Status | Evidence |
|---|---|---|
| Health and readiness | `COMPLETE` | `health.test.ts`, `hosted-topology.test.ts` pass |
| Rate limiting | `COMPLETE` | `qt04-rate-limit.test.ts` passes |
| Redis shared state | `PARTIALLY COMPLETE` | code path exists; **falls back to process-local without `QTRUST_REDIS_URL`** and warns |
| Audit logging | `COMPLETE` | audit entries observed on every enterprise request |
| Relayer guard / RPC pool | `COMPLETE` | guard and pool diagnostics tests pass |
| Canary / prod monitoring | `PARTIALLY COMPLETE` | `prod-canary.yml` workflow exists; not executed against a live deployment |
| Backups / disaster recovery | `PARTIALLY COMPLETE` | `scripts/backup_postgres.sh` and `scripts/verify_backup_restore.sh` shipped; round trip executed against a seeded 18-table database with exact row-count parity, drift rejected at exit 1, `--allow-row-drift` accepted; `backup-drill` job runs it per PR. **Not scheduled**: no cron/systemd timer and no offsite copy, so RPO/RTO remain unproven in production |

## 9. Commercial

| Capability | Status | Evidence |
|---|---|---|
| Pricing model | `NOT STARTED` | `BUSINESS_MODEL.md` is a hypothesis; **no validation** |
| Customer pilots | `NOT STARTED` | `CUSTOMER_PILOT_PLAYBOOK.md` is a plan; **no customer has used it** |
| Security certifications (SOC 2, ISO 27001) | `NOT STARTED` | none held; none claimed |
| External security audit | `NOT STARTED` | none performed; `SECURITY.md` states so explicitly |
| Investor materials | `NOT STARTED` | index provided; content requires owner inputs |
| Trademark / IP | `REQUIRES EXTERNAL VALIDATION` | MIT licence; no trademark search performed |

## 10. Counts

| Status | Count |
|---|---|
| `COMPLETE` | 49 |
| `PARTIALLY COMPLETE` | 12 |
| `NOT STARTED` | 6 |
| `BLOCKED` | 0 |
| `REQUIRES EXTERNAL VALIDATION` | 1 |
| **Total rows** | **68** |

These are counted row by row from the tables above, not estimated. An earlier draft of
this document carried an estimated split (47/14/6) whose total happened to reconcile at
68 while the per-status counts were wrong; it was corrected by tallying the actual rows.

**The two `PARTIALLY COMPLETE` rows that matter most** are *live on-chain anchoring* and
*Redis shared state*. Both work in isolation and both have an unexercised dependency —
a live chain and a multi-instance deployment respectively. Neither is claimed as done.
