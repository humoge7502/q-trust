# Q-Trust — Mission 4 Architecture & Data Flow

## System map (as built)

```
┌──────────────────────────── Judge / user browser ────────────────────────────┐
│  Next.js frontend (same-origin default-deny proxy)                           │
│  /scanner  /certify  /passport  /v/[id]  /dashboard  hero VerifyBox          │
│  Wallet = OPTIONAL. All public flows work with no wallet connected.          │
└──────┬───────────────────────────────────────────────────────────────▲──────┘
       │ /api/* (proxy: public-read | public-compute | operator)      │ public verification
┌──────▼──────────────── Fastify backend (backend/src) ─────────────────┐  (reads chain/RPC,
│  routes: scanner, certify, passport, verify, evidence,               │   never the backend)
│          planner-proxy, gpu, webhooks, admin                         │
│  services: repo-scan, assessment-manifest, eas-anchor,               │
│            assessment-verifier, certification, snippet-scan,          │
│            evidence-store, vc, passport                              │
│  auth: requireApiKey (fail-closed in production, dev-open only       │
│        with no keys outside production)                              │
└──┬──────────────┬───────────────┬──────────────────┬─────────────────┘
   │ Python       │ GitHub API    │ viem reads       │ EAS attest
   │ inspector    │ (commits API) │ (Base Sepolia)   │ (owner key only)
┌──▼─────────────┐│ resolution    │                  │
│ inspector/     ││               │                  │
│ crypto-inspector│               ▼                  ▼
│ CBOM + SARIF   │   ┌──────────────────────────────────────────────┐
└────────────────┘   │ Contracts (Base Sepolia, UUPS + timelock)     │
                     │ 9 registries + QTrustGovernance +             │
                     │ RevocationAnchor (11 total)                   │
                     │ + ComplianceAttestation.bindAssessmentManifest│
                     │ EAS predeploys 0x4200…0020/0021               │
                     └──────────────────────────────────────────────┘
```

## The Mission 4 lifecycle (end to end)

```
1. Repository input        owner/repo[@ref]  (ref may be a branch/tag/SHA)
2. Immutable resolution    GET api.github.com/repos/{o}/{r}/commits/{ref}
                           → full 40-hex SHA; FAIL CLOSED on any failure;
                           a full-SHA ref must resolve to itself
3. Fetch BY SHA            codeload tarball for the SHA (never by mutable ref)
4. Multi-engine analysis   semgrep (pinned rulepack) + trivy (SARIF) +
                           qtrust-inspector AST — each run keeps its own
                           driver name/version/rule ids (sarif-multi-engine.ts)
5. Deterministic evidence  findings projection digest + evidence digest
                           (archive SHA-256) — hashes only, no source on-chain
6. Bound manifest          canonical sorted-key JSON; assessment_id =
                           sha256(identity tuple excl. created_at);
                           manifestDigest = sha256(canonical manifest)
7. Public anchor           EAS bound-assessment attestation (registries stay
                           system of record) + optional registry binding
                           bindAssessmentManifest(attestationId, repo,
                           commitSha bytes32, manifestDigest, engineId,
                           engineVersion, supersedes)
8. Independent verification standalone verifier (no backend trust):
                           VALID/INVALID/EXPIRED/REVOKED/SUPERSEDED/
                           INCOMPLETE/UNSUPPORTED/UNVERIFIABLE
9. Revocation/supersession chain truth: revoked flag, expirationTime,
                           supersededAssessmentIds; contract
                           getAssessmentStatus mirrors the same vocabulary
10. Trust passport         frontend surfaces lifecycle_state explicitly
                           (ACTIVE/EXPIRED/NOT_YET_VALID/INVALID/
                           REVOKED_UNCHECKED) — never a bare boolean
```

## Trust boundaries (where the mission hardened them)

- **Scanner boundary (T-1):** archive size is no longer trusted. The budget
  pre-checks declared sizes, then charges **bytes actually written** during
  extraction and deletes partial files on violation (`scan_core.py`).
- **Identity boundary (T-2):** an assessment is bound to the resolved commit
  SHA, never to a branch name that can move (`repo-scan.ts`).
- **ML boundary (R-3):** the deterministic hash fallback is labeled
  `ml-fallback-hash` and can never decisive-flag; `method="ml"` requires a
  real transformer forward pass (`code_detector.py`).
- **Verification boundary:** offline bundle verification stays offline;
  adding revocation-proof requirements (Phase 6) makes issuance fail closed
  instead of signing asserted-only claims (`certification.ts`).
- **Engine-identity boundary:** merged evidence preserves each tool's driver
  identity verbatim; `multi_engine` is computed from engines that actually
  ran, never from engines that were requested (`sarif-multi-engine.ts`).

## Component inventory (Mission 4 additions in **bold**)

| Component | File | Role |
| --- | --- | --- |
| **Manifest service** | `backend/src/services/assessment-manifest.ts` | Canonical manifest, digest, assessment_id, validation |
| **Repo scan (SHA-bound)** | `backend/src/services/repo-scan.ts` | Resolve → fetch by SHA → scan → manifest |
| **EAS anchor** | `backend/src/services/eas-anchor.ts` | Encode bound data; fail-closed attest |
| **Standalone verifier** | `backend/src/services/assessment-verifier.ts` + `src/scripts/verify-assessment.ts` | 8-verdict taxonomy, CLI exit codes |
| **SARIF merger** | `backend/src/services/sarif-multi-engine.ts` + `src/scripts/multi-engine-scan.ts` | Identity-preserving merge |
| **Semgrep rulepack** | `backend/rules/qtrust-crypto.yaml` | Pinned local rules (no registry dependency) |
| **Contract binding** | `contracts/src/ComplianceAttestation.sol` | `bindAssessmentManifest`, `getAssessmentStatus`, supersession |
| **EAS schema script** | `contracts/script/RegisterSchemas.s.sol` | Registers bound-assessment schema (revocable) |
| Certification (hardened) | `backend/src/services/certification.ts` | Default-on revocation root, lifecycle_state |
| ML detector (fixed) | `qtrust_ai/discovery/code_detector.py` | `ml_origin()`, honest fallback labels |
| Scanner core (hardened) | `scanner-service/lib/scan_core.py` | Written-bytes budget |
| Demo profile | `docker-compose.demo.yml`, `docs/DEMO_RUNBOOK.md` | Laptop-independent demo |
