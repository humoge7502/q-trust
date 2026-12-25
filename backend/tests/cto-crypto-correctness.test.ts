import { describe, it, expect } from "vitest";
import { identifyAlgorithm } from "../src/services/crypto-identifier.js";
import { evaluatePostQuantumReadiness } from "../src/services/pqc-readiness.js";

/**
 * CTO-D / CTO-E regression suite (independent audit 2026-12-21).
 *
 * Locks the taxonomy fixes so real-world labels map to the right primitive and
 * unknown algorithms can never be scored as compliant.
 */
describe("CTO-D — cryptographic algorithm taxonomy golden table", () => {
  const cases: Array<{
    label: string;
    canonical: string;
    primitive: string;
    category: string;
    cnsa: boolean;
  }> = [
    // Key exchange MUST precede the signature rule (CTO-D1).
    { label: "ECDHE-P256", canonical: "ECDH/X25519", primitive: "asymmetric_kem_or_kex", category: "shor-broken", cnsa: false },
    { label: "ECDH P-256", canonical: "ECDH/X25519", primitive: "asymmetric_kem_or_kex", category: "shor-broken", cnsa: false },
    { label: "X25519", canonical: "ECDH/X25519", primitive: "asymmetric_kem_or_kex", category: "shor-broken", cnsa: false },
    { label: "X448", canonical: "ECDH/X25519", primitive: "asymmetric_kem_or_kex", category: "shor-broken", cnsa: false },
    // Curve aliases that used to fall through to "unknown" (CTO-D2).
    { label: "secp256r1", canonical: "ECDSA", primitive: "asymmetric_signature", category: "shor-broken", cnsa: false },
    { label: "prime256v1", canonical: "ECDSA", primitive: "asymmetric_signature", category: "shor-broken", cnsa: false },
    { label: "secp384r1", canonical: "ECDSA", primitive: "asymmetric_signature", category: "shor-broken", cnsa: false },
    { label: "secp521r1", canonical: "ECDSA", primitive: "asymmetric_signature", category: "shor-broken", cnsa: false },
    { label: "ECDSA-P256", canonical: "ECDSA", primitive: "asymmetric_signature", category: "shor-broken", cnsa: false },
    { label: "Ed25519", canonical: "Ed25519/EdDSA", primitive: "asymmetric_signature", category: "shor-broken", cnsa: false },
    { label: "Ed448", canonical: "Ed25519/EdDSA", primitive: "asymmetric_signature", category: "shor-broken", cnsa: false },
    // RSA robust to hash/mode suffixes (CTO-D3) — must NOT be broken-classical.
    { label: "RSA-OAEP-256", canonical: "RSA", primitive: "asymmetric_dual", category: "shor-broken", cnsa: false },
    { label: "RSA-PSS-SHA256", canonical: "RSA", primitive: "asymmetric_dual", category: "shor-broken", cnsa: false },
    { label: "RSA-2048", canonical: "RSA", primitive: "asymmetric_dual", category: "shor-broken", cnsa: false },
    { label: "RSA-1024", canonical: "RSA", primitive: "asymmetric_dual", category: "broken-classical", cnsa: false },
    // PQC standards + CNSA parameter sets (CTO-D5/D6).
    { label: "ML-KEM-512", canonical: "ML-KEM-512", primitive: "asymmetric_kem_or_kex", category: "pqc-standard", cnsa: false },
    { label: "ML-KEM-768", canonical: "ML-KEM-768", primitive: "asymmetric_kem_or_kex", category: "pqc-standard", cnsa: false },
    { label: "ML-KEM-1024", canonical: "ML-KEM-1024", primitive: "asymmetric_kem_or_kex", category: "pqc-standard", cnsa: true },
    { label: "ML-DSA-44", canonical: "ML-DSA-44", primitive: "asymmetric_signature", category: "pqc-standard", cnsa: false },
    { label: "ML-DSA-65", canonical: "ML-DSA-65", primitive: "asymmetric_signature", category: "pqc-standard", cnsa: false },
    { label: "ML-DSA-87", canonical: "ML-DSA-87", primitive: "asymmetric_signature", category: "pqc-standard", cnsa: true },
    { label: "SLH-DSA-SHA2-256s", canonical: "SLH-DSA-SHA2-256s", primitive: "asymmetric_signature", category: "pqc-standard", cnsa: true },
    { label: "SLH-DSA-SHAKE-256s", canonical: "SLH-DSA-SHA2-256s", primitive: "asymmetric_signature", category: "pqc-standard", cnsa: true },
    { label: "SLH-DSA-SHA2-128f", canonical: "SLH-DSA", primitive: "asymmetric_signature", category: "pqc-standard", cnsa: false },
    // Classical breakage + symmetric/hash.
    { label: "MD5", canonical: "MD5", primitive: "hash", category: "broken-classical", cnsa: false },
    { label: "SHA-1", canonical: "SHA-1", primitive: "hash", category: "broken-classical", cnsa: false },
    { label: "DES", canonical: "DES/3DES", primitive: "symmetric_cipher", category: "broken-classical", cnsa: false },
    { label: "3DES", canonical: "DES/3DES", primitive: "symmetric_cipher", category: "broken-classical", cnsa: false },
    { label: "RC4", canonical: "RC4/Legacy-Cipher", primitive: "symmetric_cipher", category: "broken-classical", cnsa: false },
    { label: "AES-128-GCM", canonical: "AES-128", primitive: "symmetric_cipher", category: "grover-weakened", cnsa: false },
    { label: "AES-256-GCM", canonical: "AES-256", primitive: "symmetric_cipher", category: "grover-safe", cnsa: true },
    { label: "AES-256-ECB", canonical: "AES-256", primitive: "symmetric_cipher", category: "broken-classical", cnsa: false },
    { label: "ChaCha20-Poly1305", canonical: "ChaCha20-Poly1305", primitive: "symmetric_cipher", category: "grover-safe", cnsa: false },
    { label: "SHA-256", canonical: "SHA-256/HMAC", primitive: "hash", category: "grover-safe", cnsa: false },
    { label: "SHA-384", canonical: "SHA-384/512", primitive: "hash", category: "grover-safe", cnsa: true },
    { label: "argon2id", canonical: "KDF/Password-Hash", primitive: "kdf", category: "grover-safe", cnsa: false },
  ];

  for (const c of cases) {
    it(`${c.label} → ${c.canonical}`, () => {
      const r = identifyAlgorithm(c.label);
      expect(r.canonicalName, c.label).toBe(c.canonical);
      expect(r.primitive, c.label).toBe(c.primitive);
      expect(r.quantumCategory, c.label).toBe(c.category);
      expect(r.cnsa2Compliant, c.label).toBe(c.cnsa);
    });
  }

  it("does not misread RSA-OAEP-256 as a 256-bit RSA key", () => {
    const r = identifyAlgorithm("RSA-OAEP-256");
    expect(r.quantumCategory).toBe("shor-broken");
    expect(r.keySizeBits).toBe(2048);
  });

  it("separates PQC security category from key size", () => {
    const k = identifyAlgorithm("ML-KEM-768");
    expect(k.keySizeBits).toBeNull();
    expect(k.securityCategory).toBe(3);
    const d = identifyAlgorithm("ML-DSA-87");
    expect(d.securityCategory).toBe(5);
  });

  it("unknown algorithm is not marked compliant or vulnerable", () => {
    const r = identifyAlgorithm("custom-xyz-cipher");
    expect(r.quantumCategory).toBe("unknown");
    expect(r.nist800131aCompliant).toBe(false);
    expect(r.cnsa2Compliant).toBe(false);
  });
});

describe("CTO-E — readiness model correctness", () => {
  it("empty estate is no_data, never compliant", () => {
    const report = evaluatePostQuantumReadiness({ assets: [] });
    expect(report.status).toBe("no_data");
    expect(report.grade).toBe("N/A");
    for (const row of report.compliance) {
      expect(row.status, row.framework).toBe("no_data");
      expect(row.status).not.toBe("compliant");
    }
  });

  it("unknown algorithms fail NIST IR 8547 instead of passing it", () => {
    const report = evaluatePostQuantumReadiness({
      assets: [{ name: "mystery", algorithm: "custom-xyz-cipher" }],
    });
    const ir = report.compliance.find((c) => c.framework === "NIST_IR_8547")!;
    expect(ir.passingAssets).toBe(0);
    expect(ir.failingAssets).toBe(1);
    expect(ir.status).toBe("non_compliant");
  });

  it("Mosca/HNDL applies to key exchange but not to signature-only algorithms", () => {
    const report = evaluatePostQuantumReadiness({
      crqcHorizonYears: 5,
      assets: [
        { name: "tls-kex", algorithm: "ECDHE-P256", dataShelfLifeYears: 10 },
        { name: "code-sign", algorithm: "ECDSA-P256", dataShelfLifeYears: 10 },
      ],
    });
    const kex = report.riskItems.find((r) => r.name === "tls-kex")!;
    const sig = report.riskItems.find((r) => r.name === "code-sign")!;
    expect(kex.riskClass).toBe("confidentiality");
    expect(kex.moscaApplies).toBe(true);
    expect(kex.moscaBreach).toBe(true);
    expect(sig.riskClass).toBe("integrity");
    expect(sig.moscaApplies).toBe(false);
    expect(sig.moscaBreach).toBe(false);
  });

  it("DORA row is a heuristic gap analysis and never reports compliant", () => {
    const report = evaluatePostQuantumReadiness({
      assets: [{ name: "pqc", algorithm: "ML-KEM-1024" }],
    });
    const dora = report.compliance.find((c) => c.framework === "EU_DORA")!;
    expect(dora.basis).toBe("heuristic-gap-analysis");
    expect(dora.status).not.toBe("compliant");
    expect(report.riskModelVersion).toBe("readiness-heuristic/v1");
  });

  it("compliance counts always sum to the total assets", () => {
    const report = evaluatePostQuantumReadiness({
      assets: [
        { name: "a", algorithm: "MD5" },
        { name: "b", algorithm: "RSA-2048" },
        { name: "c", algorithm: "ML-KEM-768" },
        { name: "d", algorithm: "custom-xyz-cipher" },
      ],
    });
    for (const row of report.compliance) {
      expect(row.passingAssets + row.failingAssets, row.framework).toBe(4);
    }
  });
});
