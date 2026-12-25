# Post-Quantum Standards Compliance Assessment (independent)

**Snapshot:** 2026-12-21. Scope: `backend/src/services/crypto-identifier.ts`,
`pqc-readiness.ts`, `dependency-discovery.ts`, plus the inspector's stated
compliance coverage. Grounded in NIST FIPS 203/204/205, NIST IR 8547 (initial
public draft), CNSA 2.0, NIST SP 800-131A, and current TLS hybrid work
(X25519MLKEM768 / RFC 10024 per the repo's own competitive research).

Legend: **verified** = checked in code; **defect** = wrong output;
**recommend** = improvement.

---

## 1. Standards the product must map correctly

| Standard | What it actually governs | Correct product handling |
|---|---|---|
| **FIPS 203** | ML-KEM parameter sets 512 / 768 / 1024 | Security category, not "key size" in bits; KEM/key-establishment primitive |
| **FIPS 204** | ML-DSA 44 / 65 / 87 | Signature primitive; category 2/3/5 |
| **FIPS 205** | SLH-DSA parameter sets (`-SHA2-128s/128f`, `192s/192f`, `256s/256f`, `-SHAKE-*`) | Signature; must recognise the specific parameter set |
| **CNSA 2.0** | ML-KEM-1024, ML-DSA-87, **SLH-DSA-SHA2-256s / SHKE-256s**, AES-256, SHA-384/512, ML-DSA per-use-case timelines | Suite-level requirement, not a per-algorithm boolean alone |
| **NIST IR 8547** | Transition: deprecate 2030, disallow 2035 for RSA/ECC/DH/EdDSA; PQC standards are the target | Depends on primitive + use case |
| **NIST SP 800-131A** | Classical algorithm/key-length transition (pre-PQC) | Does **not** itself specify PQC algorithms |
| **HNDL / Mosca** | Confidentiality risk `X+Y>Z` | Applies to KEM/KEX/encryption, **not** signature-only |
| **Signature deadline** | Forgery risk begins ~at CRQC `Z` | Separate clock from HNDL |
| **DORA / NIS2 / FedRAMP / CMMC** | Governance/controls; **no PQC readiness threshold** | Map to controls; do not emit "compliant" from a numeric score |

Sources: NIST FIPS 203/204/205 (Aug 2024), NIST IR 8547 ipd (Nov 2024), NSA
CNSA 2.0 (2022, updated), NIST SP 800-131A Rev.2.

---

## 2. Verified correct behaviour (keep)

- ML-KEM-1024/768/512, ML-DSA-87/65/44, SLH-DSA present with FIPS references and
  **CNSA flags correct for the common sets** (1024/87 true; 768/65/44 false).
- Classical breakage: MD5/MD4, SHA-1, DES/3DES, RC4/RC2/Blowfish,
  RSA<2048 downgrade, AES-ECB downgrade → `broken-classical`. Correct in spirit.
- AES-256-GCM `grover-safe` + CNSA true; AES-128 `grover-weakened` + CNSA false;
  ChaCha20-Poly1305 `grover-safe` + CNSA false; SHA-384/512 CNSA true; SHA-256
  CNSA false. Consistent with CNSA 2.0 symmetric/hash requirements.
- Grover framing ("halves effective margin") is stated correctly.

---

## 3. Defects (with root cause and required fix)

**D1 — ECDH/KEX misclassified as ECDSA (signature).** *(verified)*
`TAXONOMY` is first-match-wins; the ECDSA regex `…p-?256|p-?384|p-?521…` is before
the ECDH entry, so `ECDHE-P256`, `ECDH P-256`, `TLS_ECDHE_ECDSA…` resolve to the
**signature** entry. This is a standards-relevant error: HNDL priority is a KEX
property. *Fix:* match explicit family names first, put KEX rules ahead of
signature rules, and key on token boundaries not substring.

**D2 — Major real-world labels unresolved → `unknown`.** *(verified)*
`secp256r1`, `prime256v1`, `secp384r1`, `secp521r1`, `brainpoolP256r1/384r1` match
nothing. These are the NIST P-curve names used by OpenSSL/JCA/Go and dominate
real CBOMs. *Fix:* add aliases; cover `TLS_AES_256_GCM_SHA384` suite strings.

**D3 — Key-size parse false positive on RSA.** *(verified)*
`extractKeySize` grabs the first number anywhere: `RSA-OAEP-256` / `RSA-PSS-SHA256`
yields `256` → triggers the `<2048` "broken classical" downgrade on a strong key.
*Fix:* only treat a number as a key size when adjacent to the algorithm token or
supplied explicitly; ignore hash-size suffixes (`-256`, `-384`, `-SHA256`).

**D4 — Unknown algorithm counts as NIST IR 8547 compliant.** *(verified)*
`pqc-readiness.ts`: `if (!identified.quantumVulnerable) nist8547Pass += 1`. Unknown
has `quantumVulnerable=false` → counted as passing. *Fix:* unknown ⇒ fail/at-risk
for every framework; only `pqc-standard`/`grover-safe` pass IR 8547.

**D5 — SLH-DSA parameter sets / CNSA.** *(verified)*
Generic SLH-DSA only; CNSA 2.0 names specific sets (`SLH-DSA-SHA2-256s`,
`SLH-DSA-SHAKE-256s`). Product claims CNSA 2.0 coverage but cannot recognise the
CNSA-approved set. *Fix:* model parameter sets and mark only the `-256s` sets CNSA.

**D6 — `keySizeBits` semantics for lattice schemes.** *(verified)*
ML-KEM/ML-DSA rows store security-category bits (128/192/256) in a field labelled
`keySizeBits`. That conflates "security strength" with "encoded key size" and can
mislead a CBOM consumer. *Fix:* separate `securityCategory ∈ {1..5}` from
`publicKeyBytes`/`signatureBytes` where meaningful.

**D7 — ML-KEM-768 recommendedTarget for CNSA.** *(minor)*
"Retain ML-KEM-768 (or upgrade…)" is fine, but CNSA 2.0 does not accept 768 for
NSS; ensure the CNSA column is false (it is) and the narrative never implies
CNSA acceptance.

**D8 — NIST SP 800-131A applied to PQC.** *(minor)*
PQC rows set `nist800131aCompliant: true`, but SP 800-131A is the classical
transition document; FIPS 203–205 are separate. *Fix:* rename the field to
`classicalTransitionCompliant` or add an explicit `pqcStandard` status.

---

## 4. Readiness / risk model defects

**D9 — Mosca applied to signatures.** *(verified)* HNDL is a confidentiality
property. Applying `moscaBreach` (and the HNDL urgency derived from it) to
ECDSA/EdDSA/ML-DSA overweights signature risk and mixes two clocks. *Fix:* add
`riskClass: "confidentiality" | "integrity"`; apply Mosca only to confidentiality.

**D10 — Invented regulatory verdict.** *(verified)* `EU_DORA "compliant"` from
`readinessScore>=70`. DORA sets no such threshold. *Fix:* return
`mappingStatus: "gap-analysis"` with `note: "not a compliance determination"`,
and drop numeric "compliant" for governance frameworks.

**D11 — Empty estate is "100 / compliant".** *(verified)* `totalAssets===0`
⇒ readiness 100 and every `mkStatus` returns `"compliant"`. *Fix:* return
`"no_data"`/`N/A` and readiness `null`, never a passing grade.

**D12 — Undocumented heuristics.** *(verified)* Risk constants
(92/82/70/68/35/10/5) and `migrationYears = effortDays/220` have no citation.
*Fix:* expose the scoring formula, label it a heuristic, and keep it stable
versioned (`readiness-model/v1`) so comparisons are reproducible.

**D13 — CNSA treated as per-asset boolean.** *(design)* CNSA 2.0 is a suite and
timeline requirement. Per-algorithm flags are acceptable as building blocks but
the *estate* verdict must require an approved suite per NSS use case. *Fix:*
make the CNSA column "algorithm in CNSA 2.0 approved set" and compute the estate
verdict separately.

---

## 5. Dependency-discovery compliance gaps

- Curated catalog flags packages (`quantum-safe`/`hybrid-capable`/`quantum-vulnerable`).
  Reasonable as a heuristic; **not** a CBOM-grade algorithm inventory of what the
  package actually implements. Keep the `engine_id` and `inference.ran:false`
  provenance (correct and honest).
- **Coverage gaps to check next:** `cryptography` catalog lists RSA/ECDSA/AES —
  correct but does not distinguish `cryptography.hazmat.primitives.asymmetric`
  usage; package-level status can over-report a project that only uses AES-GCM.
  Acceptable if labelled "package capability, not call-site usage" (add that
  string to the CBOM properties).
- **Missing ecosystems vs enterprise reality:** no JBoss/`gradle.lockfile`
  transitive resolution beyond Maven; no pip hash-verified lock nuance; no
  Go `go.sum` full-graph; document limits explicitly (already partly done).

---

## 6. Acceptance tests OpenCode must add (PQC correctness)

1. Golden table (≥40 labels) asserting `{canonicalName, primitive,
   quantumCategory, cnsa2Compliant, nist800131aCompliant}` for at least:
   `ECDHE-P256`, `ECDH P-256`, `secp256r1`, `prime256v1`, `secp384r1`,
   `RSA-OAEP-256`, `RSA-2048-PSS`, `RSA-1024`, `Ed25519`, `Ed448`, `X25519`,
   `X448`, `ML-KEM-512/768/1024`, `ML-DSA-44/65/87`,
   `SLH-DSA-SHA2-256s`, `SLH-DSA-SHA2-128f`, `SHA-1`, `SHA-256`, `SHA-384`,
   `SHA3-256`, `AES-128-GCM`, `AES-256-GCM`, `AES-256-ECB`, `DES`, `3DES`,
   `RC4`, `ChaCha20-Poly1305`, `HMAC-SHA256`, `argon2id`, `JWT`, `TLS1.3`.
2. Unknown-algorithm test: `identifyAlgorithm("custom-xyz-cipher")` ⇒
   `quantumVulnerable` is NOT used to mark compliance pass; `nist8547` failing
   count increments.
3. Readiness tests: empty estate ⇒ N/A; ECDHE-only estate ⇒ confidentiality
   HNDL; ECDSA-only estate ⇒ integrity clock, no HNDL breach; unknown-only ⇒
   non-compliant.
4. Property test: for a random list of assets, `passing + failing == total` for
   every framework and empty estate never returns `"compliant"`.
5. A documented, versioned scoring spec (`readiness-model/v1`) with the constants
   in one exported object.
