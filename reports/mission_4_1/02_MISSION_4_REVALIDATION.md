# Mission 4.1 — Mission 4 Revalidation & Discrepancy Register (Phase 1)

Method: source-first re-read of the Mission 4 diff against its reports;
F1–F4 rechecked in tree; fresh suites re-run (see §01).

## F1–F4 recheck (all confirmed present and correct)

| # | Fix | Evidence this session |
| --- | --- | --- |
| F1 | ComplianceAttestation in ABI generator set | `scripts/generate_abis.py:36-39`; `ComplianceAttestationAbi` present in `abis.ts`; regeneration idempotent (M4) |
| F2 | REVOKED_UNCHECKED positively asserted | `certification.test.ts:437` asserts exact state on a validly-signed rootless regulated bundle |
| F3 | commitSha bytes32 semantics honest | `ComplianceAttestation.sol:95` DISPLAY ONLY comment; digest is authoritative |
| F4 | Demo-compose footprint honest | `docker-compose.demo.yml:11-13` + `DEMO_RUNBOOK.md:24-26` state base services still start |

## Discrepancies found (new register)

| ID | Sev | Finding | Disposition |
| --- | --- | --- | --- |
| D-41-1 | P2→fixed | Verifier: empty `trustedIssuers` → WARNING + continue to VALID (unpinned issuer could pass) | **Fixed 4.1**: empty list → INCOMPLETE refusal; test added |
| D-41-2 | P3→fixed | Verifier: future-dated attestation not checked | **Fixed 4.1**: optional `attestationTime` in chain view; >now+300s → INVALID; tests added |
| D-41-3 | doc | 4.1 brief filenames (04_COMMIT_BOUND_MANIFEST.md…) don't match actual package (04_MANIFEST_SCHEMA.md…) | Noted; 4.1 deliverables use brief's names |
| D-41-4 | P3 | Verifier CLI `--trusted-issuer` absent → now INCOMPLETE by design; CLI help/docs must say pinning is required | Documented in §06 package README (this mission) |
| D-41-5 | info | Trivy DB download failure root-cause unconfirmed (network vs registry) | Phase 5 investigation + research agent |
| D-41-6 | info | Docker daemon down → demo profile container-run unproven | Phase 6: config-validate + blocker unless daemon starts |

## Revalidation notes (no other material defects found)

- Manifest canonicalization/digest/id logic matches §04 claims; assessment_id
  excludes created_at (verified by test).
- Certification Phase-6 semantics match §09 (default-on root, 90d, lifecycle).
- SARIF merger identity preservation matches §10 (verified by tests + live run M4).
- EAS encoder field order matches RegisterSchemas.s.sol bound schema (byte-compared in eas-verifier tests round-trip; live proof pending owner key).
- Scorecard §17 arithmetic: 11+12+16+12+7+7+7+4 = 76 ✓.
