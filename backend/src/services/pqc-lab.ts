/**
 * NIST Post-Quantum Cryptography (PQC) Verification & Benchmark Lab.
 *
 * Uses @noble/post-quantum (pure JS/TS FIPS 203/204/205) and @noble/curves
 * (Ed25519 / ECDSA P-256) so cryptographic key generation, encapsulation,
 * signing, verification, and byte-size/latency benchmarking run natively across
 * Node 20/22/24 and serverless runtimes without external binary dependencies.
 */
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { ml_kem512, ml_kem768, ml_kem1024 } from "@noble/post-quantum/ml-kem.js";
import { ml_dsa44, ml_dsa65, ml_dsa87 } from "@noble/post-quantum/ml-dsa.js";
import { slh_dsa_sha2_128f } from "@noble/post-quantum/slh-dsa.js";
import { ed25519 } from "@noble/curves/ed25519";
import { p256 } from "@noble/curves/p256";

export type PqcLabAlgorithm =
  | "Ed25519"
  | "ECDSA-P256"
  | "ML-KEM-512"
  | "ML-KEM-768"
  | "ML-KEM-1024"
  | "ML-DSA-44"
  | "ML-DSA-65"
  | "ML-DSA-87"
  | "SLH-DSA-SHA2-128f";

export interface BenchmarkEntry {
  algorithm: PqcLabAlgorithm;
  primitive: "signature" | "kem";
  standard: string;
  nist_category: number | null;
  quantum_safe: boolean;
  threat_note: string;
  public_key_bytes: number;
  secret_key_bytes: number;
  artifact_bytes: number;
  artifact_label: "signature" | "ciphertext";
  keygen_ms: number;
  op_ms: number;
  verify_ms: number;
  verified: boolean;
}

export interface PqcBenchmarkReport {
  message_bytes: number;
  message_sha256: string;
  generated_at: string;
  scope_boundary: string;
  results: BenchmarkEntry[];
}

export interface PqcVerifyDemoResult {
  algorithm: PqcLabAlgorithm;
  primitive: "signature" | "kem";
  standard: string;
  quantum_safe: boolean;
  message: string;
  message_sha256: string;
  public_key_bytes: number;
  artifact_bytes: number;
  public_key_preview: string;
  artifact_preview: string;
  authentic_verified: boolean;
  tampered_verified: boolean | null;
  shared_secret_sha256: string | null;
  timings_ms: { keygen: number; execute: number; verify: number };
  evidence_hash: string;
  scope_boundary: string;
}

const SCOPE_BOUNDARY =
  "ML-KEM (FIPS 203), ML-DSA (FIPS 204), and SLH-DSA (FIPS 205) proofs verify application, TLS, and attestation envelopes. " +
  "They do not replace Ethereum secp256k1 EOAs or L1/L2 validator consensus keys, which remain classical until protocol/AA upgrades.";

function roundMs(ms: number): number {
  return Math.round(ms * 1000) / 1000;
}

function previewHex(bytes: Uint8Array, limit = 24): string {
  const hex = Buffer.from(bytes).toString("hex");
  return hex.length > limit * 2 ? `0x${hex.slice(0, limit * 2)}…` : `0x${hex}`;
}

function runKemBench(
  algorithm: "ML-KEM-512" | "ML-KEM-768" | "ML-KEM-1024",
  nistCategory: number,
  impl: typeof ml_kem768,
): BenchmarkEntry {
  const t0 = performance.now();
  const kp = impl.keygen();
  const t1 = performance.now();
  const enc = impl.encapsulate(kp.publicKey);
  const t2 = performance.now();
  const dec = impl.decapsulate(enc.cipherText, kp.secretKey);
  const t3 = performance.now();

  return {
    algorithm,
    primitive: "kem",
    standard: "NIST FIPS 203",
    nist_category: nistCategory,
    quantum_safe: true,
    threat_note: "Lattice KEM (MLWE) — resists Shor key-recovery / HNDL",
    public_key_bytes: kp.publicKey.length,
    secret_key_bytes: kp.secretKey.length,
    artifact_bytes: enc.cipherText.length,
    artifact_label: "ciphertext",
    keygen_ms: roundMs(t1 - t0),
    op_ms: roundMs(t2 - t1),
    verify_ms: roundMs(t3 - t2),
    verified: Buffer.compare(enc.sharedSecret, dec) === 0,
  };
}

function runDsaBench(
  algorithm: "ML-DSA-44" | "ML-DSA-65" | "ML-DSA-87" | "SLH-DSA-SHA2-128f",
  standard: string,
  nistCategory: number,
  threatNote: string,
  impl: {
    keygen: () => { publicKey: Uint8Array; secretKey: Uint8Array };
    sign: (msg: Uint8Array, secretKey: Uint8Array) => Uint8Array;
    verify: (sig: Uint8Array, msg: Uint8Array, publicKey: Uint8Array) => boolean;
  },
  msg: Uint8Array,
): BenchmarkEntry {
  const t0 = performance.now();
  const kp = impl.keygen();
  const t1 = performance.now();
  const sig = impl.sign(msg, kp.secretKey);
  const t2 = performance.now();
  const ok = impl.verify(sig, msg, kp.publicKey);
  const t3 = performance.now();

  return {
    algorithm,
    primitive: "signature",
    standard,
    nist_category: nistCategory,
    quantum_safe: true,
    threat_note: threatNote,
    public_key_bytes: kp.publicKey.length,
    secret_key_bytes: kp.secretKey.length,
    artifact_bytes: sig.length,
    artifact_label: "signature",
    keygen_ms: roundMs(t1 - t0),
    op_ms: roundMs(t2 - t1),
    verify_ms: roundMs(t3 - t2),
    verified: ok,
  };
}

/**
 * Benchmark classical baselines (Ed25519, ECDSA P-256) side by side with real
 * NIST FIPS 203 (ML-KEM), FIPS 204 (ML-DSA), and FIPS 205 (SLH-DSA) operations.
 */
export function runPqcBenchmarkSuite(messageText = "Q-Trust PQC attestation commitment v1"): PqcBenchmarkReport {
  const msg = new TextEncoder().encode(messageText);
  const msgDigest = createHash("sha256").update(msg).digest();
  const msgHash = msgDigest.toString("hex");

  // Ed25519 baseline
  const ed0 = performance.now();
  const edSk = ed25519.utils.randomPrivateKey();
  const edPk = ed25519.getPublicKey(edSk);
  const ed1 = performance.now();
  const edSig = ed25519.sign(msg, edSk);
  const ed2 = performance.now();
  const edOk = ed25519.verify(edSig, msg, edPk);
  const ed3 = performance.now();

  // ECDSA P-256 baseline
  const p0 = performance.now();
  const pSk = p256.utils.randomPrivateKey();
  const pPk = p256.getPublicKey(pSk);
  const p1 = performance.now();
  const pSig = p256.sign(msgDigest, pSk).toCompactRawBytes();
  const p2 = performance.now();
  const pOk = p256.verify(pSig, msgDigest, pPk);
  const p3 = performance.now();

  const results: BenchmarkEntry[] = [
    {
      algorithm: "Ed25519",
      primitive: "signature",
      standard: "RFC 8032 (Classical)",
      nist_category: null,
      quantum_safe: false,
      threat_note: "Broken by Shor's algorithm on CRQC",
      public_key_bytes: edPk.length,
      secret_key_bytes: edSk.length,
      artifact_bytes: edSig.length,
      artifact_label: "signature",
      keygen_ms: roundMs(ed1 - ed0),
      op_ms: roundMs(ed2 - ed1),
      verify_ms: roundMs(ed3 - ed2),
      verified: edOk,
    },
    {
      algorithm: "ECDSA-P256",
      primitive: "signature",
      standard: "FIPS 186-5 (Classical)",
      nist_category: null,
      quantum_safe: false,
      threat_note: "Broken by Shor's algorithm on CRQC",
      public_key_bytes: pPk.length,
      secret_key_bytes: pSk.length,
      artifact_bytes: pSig.length,
      artifact_label: "signature",
      keygen_ms: roundMs(p1 - p0),
      op_ms: roundMs(p2 - p1),
      verify_ms: roundMs(p3 - p2),
      verified: pOk,
    },
    runKemBench("ML-KEM-512", 1, ml_kem512),
    runKemBench("ML-KEM-768", 3, ml_kem768),
    runKemBench("ML-KEM-1024", 5, ml_kem1024),
    runDsaBench("ML-DSA-44", "NIST FIPS 204", 2, "Lattice signature (MLWE/MSIS) — compact 2.4 KB sig", ml_dsa44, msg),
    runDsaBench("ML-DSA-65", "NIST FIPS 204", 3, "Lattice signature (MLWE/MSIS) — default Category 3", ml_dsa65, msg),
    runDsaBench("ML-DSA-87", "NIST FIPS 204", 5, "Lattice signature (MLWE/MSIS) — CNSA 2.0 / Category 5", ml_dsa87, msg),
    runDsaBench(
      "SLH-DSA-SHA2-128f",
      "NIST FIPS 205",
      1,
      "Stateless hash-based signature — no lattice assumption",
      slh_dsa_sha2_128f,
      msg,
    ),
  ];

  return {
    message_bytes: msg.length,
    message_sha256: `0x${msgHash}`,
    generated_at: new Date().toISOString(),
    scope_boundary: SCOPE_BOUNDARY,
    results,
  };
}

/**
 * Interactive single-algorithm verification workflow. When tamperTest=true, mutates
 * one byte of the message/ciphertext to prove fail-closed verification.
 */
export function runPqcVerifyDemo(params: {
  algorithm: PqcLabAlgorithm;
  message?: string;
  tamperTest?: boolean;
}): PqcVerifyDemoResult {
  const message = params.message?.trim() || "Q-Trust post-quantum readiness verification payload";
  const tamperTest = params.tamperTest ?? true;
  const msgBytes = new TextEncoder().encode(message);
  const tamperedBytes = new Uint8Array(msgBytes);
  tamperedBytes[0] = (tamperedBytes[0] ?? 0) ^ 0xff;
  const msgHash = createHash("sha256").update(msgBytes).digest("hex");

  const kemMap: Record<string, { std: string; impl: typeof ml_kem768 }> = {
    "ML-KEM-512": { std: "NIST FIPS 203 (Category 1)", impl: ml_kem512 },
    "ML-KEM-768": { std: "NIST FIPS 203 (Category 3)", impl: ml_kem768 },
    "ML-KEM-1024": { std: "NIST FIPS 203 (Category 5)", impl: ml_kem1024 },
  };

  if (params.algorithm in kemMap) {
    const spec = kemMap[params.algorithm]!;
    const t0 = performance.now();
    const kp = spec.impl.keygen();
    const t1 = performance.now();
    const enc = spec.impl.encapsulate(kp.publicKey);
    const t2 = performance.now();
    const dec = spec.impl.decapsulate(enc.cipherText, kp.secretKey);
    const t3 = performance.now();
    const authentic = Buffer.compare(enc.sharedSecret, dec) === 0;

    let tamperedVerified: boolean | null = null;
    if (tamperTest) {
      const badCt = new Uint8Array(enc.cipherText);
      badCt[0] = (badCt[0] ?? 0) ^ 0xff;
      const decBad = spec.impl.decapsulate(badCt, kp.secretKey);
      tamperedVerified = Buffer.compare(enc.sharedSecret, decBad) === 0;
    }

    const secretSha = createHash("sha256").update(enc.sharedSecret).digest("hex");
    const evidenceHash = `0x${createHash("sha256")
      .update(Buffer.concat([kp.publicKey, enc.cipherText, msgBytes]))
      .digest("hex")}`;

    return {
      algorithm: params.algorithm,
      primitive: "kem",
      standard: spec.std,
      quantum_safe: true,
      message,
      message_sha256: `0x${msgHash}`,
      public_key_bytes: kp.publicKey.length,
      artifact_bytes: enc.cipherText.length,
      public_key_preview: previewHex(kp.publicKey),
      artifact_preview: previewHex(enc.cipherText),
      authentic_verified: authentic,
      tampered_verified: tamperedVerified,
      shared_secret_sha256: `0x${secretSha}`,
      timings_ms: {
        keygen: roundMs(t1 - t0),
        execute: roundMs(t2 - t1),
        verify: roundMs(t3 - t2),
      },
      evidence_hash: evidenceHash,
      scope_boundary: SCOPE_BOUNDARY,
    };
  }

  const pqSigMap: Record<
    string,
    {
      std: string;
      impl: {
        keygen: () => { publicKey: Uint8Array; secretKey: Uint8Array };
        sign: (msg: Uint8Array, secretKey: Uint8Array) => Uint8Array;
        verify: (sig: Uint8Array, msg: Uint8Array, publicKey: Uint8Array) => boolean;
      };
    }
  > = {
    "ML-DSA-44": { std: "NIST FIPS 204 (Category 2)", impl: ml_dsa44 },
    "ML-DSA-65": { std: "NIST FIPS 204 (Category 3)", impl: ml_dsa65 },
    "ML-DSA-87": { std: "NIST FIPS 204 (Category 5)", impl: ml_dsa87 },
    "SLH-DSA-SHA2-128f": { std: "NIST FIPS 205 (Category 1)", impl: slh_dsa_sha2_128f },
  };

  if (params.algorithm in pqSigMap) {
    const spec = pqSigMap[params.algorithm]!;
    const t0 = performance.now();
    const kp = spec.impl.keygen();
    const t1 = performance.now();
    const sig = spec.impl.sign(msgBytes, kp.secretKey);
    const t2 = performance.now();
    const authentic = spec.impl.verify(sig, msgBytes, kp.publicKey);
    const t3 = performance.now();
    const tamperedVerified = tamperTest ? spec.impl.verify(sig, tamperedBytes, kp.publicKey) : null;
    const evidenceHash = `0x${createHash("sha256")
      .update(Buffer.concat([kp.publicKey, sig, msgBytes]))
      .digest("hex")}`;

    return {
      algorithm: params.algorithm,
      primitive: "signature",
      standard: spec.std,
      quantum_safe: true,
      message,
      message_sha256: `0x${msgHash}`,
      public_key_bytes: kp.publicKey.length,
      artifact_bytes: sig.length,
      public_key_preview: previewHex(kp.publicKey),
      artifact_preview: previewHex(sig),
      authentic_verified: authentic,
      tampered_verified: tamperedVerified,
      shared_secret_sha256: null,
      timings_ms: {
        keygen: roundMs(t1 - t0),
        execute: roundMs(t2 - t1),
        verify: roundMs(t3 - t2),
      },
      evidence_hash: evidenceHash,
      scope_boundary: SCOPE_BOUNDARY,
    };
  }

  if (params.algorithm === "ECDSA-P256") {
    const msgDigest = createHash("sha256").update(msgBytes).digest();
    const t0 = performance.now();
    const sk = p256.utils.randomPrivateKey();
    const pk = p256.getPublicKey(sk);
    const t1 = performance.now();
    const sig = p256.sign(msgDigest, sk).toCompactRawBytes();
    const t2 = performance.now();
    const authentic = p256.verify(sig, msgDigest, pk);
    const t3 = performance.now();
    const tamperedDigest = createHash("sha256").update(tamperedBytes).digest();
    const tamperedVerified = tamperTest ? p256.verify(sig, tamperedDigest, pk) : null;
    const evidenceHash = `0x${createHash("sha256").update(Buffer.concat([pk, sig, msgBytes])).digest("hex")}`;

    return {
      algorithm: "ECDSA-P256",
      primitive: "signature",
      standard: "FIPS 186-5 (Classical Baseline)",
      quantum_safe: false,
      message,
      message_sha256: `0x${msgHash}`,
      public_key_bytes: pk.length,
      artifact_bytes: sig.length,
      public_key_preview: previewHex(pk),
      artifact_preview: previewHex(sig),
      authentic_verified: authentic,
      tampered_verified: tamperedVerified,
      shared_secret_sha256: null,
      timings_ms: { keygen: roundMs(t1 - t0), execute: roundMs(t2 - t1), verify: roundMs(t3 - t2) },
      evidence_hash: evidenceHash,
      scope_boundary: SCOPE_BOUNDARY,
    };
  }

  // Default: Ed25519
  const t0 = performance.now();
  const sk = ed25519.utils.randomPrivateKey();
  const pk = ed25519.getPublicKey(sk);
  const t1 = performance.now();
  const sig = ed25519.sign(msgBytes, sk);
  const t2 = performance.now();
  const authentic = ed25519.verify(sig, msgBytes, pk);
  const t3 = performance.now();
  const tamperedVerified = tamperTest ? ed25519.verify(sig, tamperedBytes, pk) : null;
  const evidenceHash = `0x${createHash("sha256").update(Buffer.concat([pk, sig, msgBytes])).digest("hex")}`;

  return {
    algorithm: "Ed25519",
    primitive: "signature",
    standard: "RFC 8032 (Classical Baseline)",
    quantum_safe: false,
    message,
    message_sha256: `0x${msgHash}`,
    public_key_bytes: pk.length,
    artifact_bytes: sig.length,
    public_key_preview: previewHex(pk),
    artifact_preview: previewHex(sig),
    authentic_verified: authentic,
    tampered_verified: tamperedVerified,
    shared_secret_sha256: null,
    timings_ms: { keygen: roundMs(t1 - t0), execute: roundMs(t2 - t1), verify: roundMs(t3 - t2) },
    evidence_hash: evidenceHash,
    scope_boundary: SCOPE_BOUNDARY,
  };
}
