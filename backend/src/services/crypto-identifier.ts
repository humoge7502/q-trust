/**
 * Stage 1 — Cryptographic Algorithm Identification & Normalization Engine.
 *
 * Normalizes raw algorithm strings, source-snippet hits, and discovered
 * dependency findings into a canonical NIST SP 800-131A / IR 8547 / CNSA 2.0 /
 * FIPS 203-205 taxonomy.
 */

export type AlgorithmPrimitive =
  | "asymmetric_kem_or_kex"
  | "asymmetric_signature"
  | "asymmetric_dual"
  | "symmetric_cipher"
  | "hash"
  | "mac"
  | "kdf"
  | "protocol"
  | "unknown";

export type QuantumCategory =
  | "broken-classical"
  | "shor-broken"
  | "grover-weakened"
  | "grover-safe"
  | "pqc-standard"
  | "unknown";

export interface IdentifiedAlgorithm {
  rawInput: string;
  canonicalName: string;
  family: string;
  primitive: AlgorithmPrimitive;
  keySizeBits: number | null;
  mode: string | null;
  quantumCategory: QuantumCategory;
  quantumVulnerable: boolean;
  nist800131aCompliant: boolean;
  cnsa2Compliant: boolean;
  nistStandard: string | null;
  recommendedTarget: string;
  rationale: string;
}

export interface AlgorithmIdentificationSummary {
  totalAnalyzed: number;
  uniqueAlgorithms: number;
  shorBrokenCount: number;
  brokenClassicalCount: number;
  groverWeakenedCount: number;
  groverSafeCount: number;
  pqcStandardCount: number;
  unknownCount: number;
  byFamily: Record<string, number>;
}

export interface AlgorithmIdentificationReport {
  items: IdentifiedAlgorithm[];
  summary: AlgorithmIdentificationSummary;
  timestamp: string;
}

interface TaxonomyEntry {
  match: RegExp;
  canonicalName: string;
  family: string;
  primitive: AlgorithmPrimitive;
  defaultBits: number | null;
  quantumCategory: QuantumCategory;
  nist800131aCompliant: boolean;
  cnsa2Compliant: boolean;
  nistStandard: string | null;
  recommendedTarget: string;
  rationale: string;
}

const TAXONOMY: TaxonomyEntry[] = [
  // NIST Post-Quantum Standards (FIPS 203, 204, 205)
  {
    match: /\b(ml[-_ ]?kem[-_ ]?1024|kyber[-_ ]?1024)\b/i,
    canonicalName: "ML-KEM-1024",
    family: "ML-KEM",
    primitive: "asymmetric_kem_or_kex",
    defaultBits: 256,
    quantumCategory: "pqc-standard",
    nist800131aCompliant: true,
    cnsa2Compliant: true,
    nistStandard: "NIST FIPS 203",
    recommendedTarget: "Retain ML-KEM-1024 (CNSA 2.0 Category 5)",
    rationale: "Lattice KEM standardized in FIPS 203; meets CNSA 2.0 Category 5.",
  },
  {
    match: /\b(ml[-_ ]?kem[-_ ]?768|kyber[-_ ]?768|ml[-_ ]?kem|kyber)\b/i,
    canonicalName: "ML-KEM-768",
    family: "ML-KEM",
    primitive: "asymmetric_kem_or_kex",
    defaultBits: 192,
    quantumCategory: "pqc-standard",
    nist800131aCompliant: true,
    cnsa2Compliant: false,
    nistStandard: "NIST FIPS 203",
    recommendedTarget: "Retain ML-KEM-768 (or upgrade to ML-KEM-1024 for CNSA 2.0)",
    rationale: "Lattice KEM standardized in FIPS 203 (NIST Category 3).",
  },
  {
    match: /\b(ml[-_ ]?kem[-_ ]?512|kyber[-_ ]?512)\b/i,
    canonicalName: "ML-KEM-512",
    family: "ML-KEM",
    primitive: "asymmetric_kem_or_kex",
    defaultBits: 128,
    quantumCategory: "pqc-standard",
    nist800131aCompliant: true,
    cnsa2Compliant: false,
    nistStandard: "NIST FIPS 203",
    recommendedTarget: "Upgrade to ML-KEM-768 or ML-KEM-1024 for higher security margin",
    rationale: "FIPS 203 Category 1 KEM; quantum-safe but below Category 3/5 enterprise baseline.",
  },
  {
    match: /\b(ml[-_ ]?dsa[-_ ]?87|dilithium[-_ ]?5)\b/i,
    canonicalName: "ML-DSA-87",
    family: "ML-DSA",
    primitive: "asymmetric_signature",
    defaultBits: 256,
    quantumCategory: "pqc-standard",
    nist800131aCompliant: true,
    cnsa2Compliant: true,
    nistStandard: "NIST FIPS 204",
    recommendedTarget: "Retain ML-DSA-87 (CNSA 2.0 Category 5)",
    rationale: "Lattice signature standardized in FIPS 204; meets CNSA 2.0.",
  },
  {
    match: /\b(ml[-_ ]?dsa[-_ ]?65|dilithium[-_ ]?3|ml[-_ ]?dsa|dilithium)\b/i,
    canonicalName: "ML-DSA-65",
    family: "ML-DSA",
    primitive: "asymmetric_signature",
    defaultBits: 192,
    quantumCategory: "pqc-standard",
    nist800131aCompliant: true,
    cnsa2Compliant: false,
    nistStandard: "NIST FIPS 204",
    recommendedTarget: "Retain ML-DSA-65 (or ML-DSA-87 for CNSA 2.0)",
    rationale: "Lattice signature standardized in FIPS 204 (NIST Category 3).",
  },
  {
    match: /\b(ml[-_ ]?dsa[-_ ]?44|dilithium[-_ ]?2)\b/i,
    canonicalName: "ML-DSA-44",
    family: "ML-DSA",
    primitive: "asymmetric_signature",
    defaultBits: 128,
    quantumCategory: "pqc-standard",
    nist800131aCompliant: true,
    cnsa2Compliant: false,
    nistStandard: "NIST FIPS 204",
    recommendedTarget: "Upgrade to ML-DSA-65 or ML-DSA-87 for enterprise baseline",
    rationale: "FIPS 204 Category 2 signature.",
  },
  {
    match: /\b(slh[-_ ]?dsa|sphincs\+?)\b/i,
    canonicalName: "SLH-DSA",
    family: "SLH-DSA",
    primitive: "asymmetric_signature",
    defaultBits: 128,
    quantumCategory: "pqc-standard",
    nist800131aCompliant: true,
    cnsa2Compliant: false,
    nistStandard: "NIST FIPS 205",
    recommendedTarget: "Retain SLH-DSA for long-lived root/firmware signing",
    rationale: "Stateless hash-based signature standardized in FIPS 205.",
  },
  // Broken classical algorithms
  {
    match: /\b(md5|md4)\b/i,
    canonicalName: "MD5",
    family: "MD5",
    primitive: "hash",
    defaultBits: 128,
    quantumCategory: "broken-classical",
    nist800131aCompliant: false,
    cnsa2Compliant: false,
    nistStandard: "Disallowed (NIST SP 800-131A)",
    recommendedTarget: "SHA-384 or SHA-256",
    rationale: "Broken classically via practical collision attacks; immediate removal required.",
  },
  {
    match: /\b(sha[-_ ]?1)\b/i,
    canonicalName: "SHA-1",
    family: "SHA-1",
    primitive: "hash",
    defaultBits: 160,
    quantumCategory: "broken-classical",
    nist800131aCompliant: false,
    cnsa2Compliant: false,
    nistStandard: "Disallowed for signatures (NIST SP 800-131A)",
    recommendedTarget: "SHA-384 or SHA-256",
    rationale: "Chosen-prefix collision attacks exist classically.",
  },
  {
    match: /\b(3des|triple[-_ ]?des|des[-_ ]?ede|des)\b/i,
    canonicalName: "DES/3DES",
    family: "DES",
    primitive: "symmetric_cipher",
    defaultBits: 56,
    quantumCategory: "broken-classical",
    nist800131aCompliant: false,
    cnsa2Compliant: false,
    nistStandard: "Disallowed (NIST SP 800-131A)",
    recommendedTarget: "AES-256-GCM",
    rationale: "64-bit block cipher vulnerable to Sweet32 and brute-force attacks.",
  },
  {
    match: /\b(rc4|arc4|rc2|blowfish)\b/i,
    canonicalName: "RC4/Legacy-Cipher",
    family: "RC4",
    primitive: "symmetric_cipher",
    defaultBits: 128,
    quantumCategory: "broken-classical",
    nist800131aCompliant: false,
    cnsa2Compliant: false,
    nistStandard: "Disallowed (RFC 7465)",
    recommendedTarget: "AES-256-GCM or ChaCha20-Poly1305",
    rationale: "Legacy stream/block cipher with severe statistical biases.",
  },
  // Shor-broken classical asymmetric algorithms
  {
    match: /\b(rsa(?:[-_ ]?(?:oaep|pss|pkcs1))?(?:[-_ ]?\d+)?)\b/i,
    canonicalName: "RSA",
    family: "RSA",
    primitive: "asymmetric_dual",
    defaultBits: 2048,
    quantumCategory: "shor-broken",
    nist800131aCompliant: true,
    cnsa2Compliant: false,
    nistStandard: "NIST IR 8547 (Deprecate 2030 / Disallow 2035)",
    recommendedTarget: "ML-KEM-768/1024 (key transport) + ML-DSA-65/87 (signatures)",
    rationale: "Integer factorization is broken in polynomial time by Shor's algorithm.",
  },
  {
    match: /\b(ecdsa|secp256k1|p-?256|p-?384|p-?521|es256|es384|es512)\b/i,
    canonicalName: "ECDSA",
    family: "ECDSA",
    primitive: "asymmetric_signature",
    defaultBits: 256,
    quantumCategory: "shor-broken",
    nist800131aCompliant: true,
    cnsa2Compliant: false,
    nistStandard: "NIST IR 8547 (Deprecate 2030 / Disallow 2035)",
    recommendedTarget: "Hybrid ECDSA + ML-DSA-65 (or ML-DSA-87 for CNSA 2.0)",
    rationale: "Elliptic-curve discrete logarithm is broken by Shor's algorithm.",
  },
  {
    match: /\b(ecdh|x25519|x448|curve25519)\b/i,
    canonicalName: "ECDH/X25519",
    family: "ECDH",
    primitive: "asymmetric_kem_or_kex",
    defaultBits: 256,
    quantumCategory: "shor-broken",
    nist800131aCompliant: true,
    cnsa2Compliant: false,
    nistStandard: "NIST IR 8547 (HNDL priority)",
    recommendedTarget: "Hybrid X25519MLKEM768 or ML-KEM-1024",
    rationale: "Key exchange is exposed to Harvest-Now-Decrypt-Later (HNDL) attacks.",
  },
  {
    match: /\b(ed25519|ed448|eddsa)\b/i,
    canonicalName: "Ed25519/EdDSA",
    family: "EdDSA",
    primitive: "asymmetric_signature",
    defaultBits: 256,
    quantumCategory: "shor-broken",
    nist800131aCompliant: true,
    cnsa2Compliant: false,
    nistStandard: "NIST IR 8547 (Deprecate 2030 / Disallow 2035)",
    recommendedTarget: "Hybrid Ed25519 + ML-DSA-65",
    rationale: "EdDSA relies on ECDLP and is broken by Shor's algorithm.",
  },
  {
    match: /\b(dsa|dh|diffie[-_ ]?hellman)\b/i,
    canonicalName: "DSA/DH",
    family: "DSA/DH",
    primitive: "asymmetric_dual",
    defaultBits: 2048,
    quantumCategory: "shor-broken",
    nist800131aCompliant: false,
    cnsa2Compliant: false,
    nistStandard: "Deprecated (FIPS 186-5 / NIST IR 8547)",
    recommendedTarget: "ML-KEM-768/1024 or ML-DSA-65/87",
    rationale: "Finite-field DLP is deprecated classically and broken by Shor's algorithm.",
  },
  // Symmetric & Hash algorithms
  {
    match: /\b(aes[-_ ]?256(?:[-_ ]?(?:gcm|cbc|ctr|ecb))?)\b/i,
    canonicalName: "AES-256",
    family: "AES",
    primitive: "symmetric_cipher",
    defaultBits: 256,
    quantumCategory: "grover-safe",
    nist800131aCompliant: true,
    cnsa2Compliant: true,
    nistStandard: "FIPS 197 / CNSA 2.0",
    recommendedTarget: "Retain AES-256-GCM (avoid ECB mode)",
    rationale: "Retains >=128-bit post-quantum security margin against Grover's algorithm.",
  },
  {
    match: /\b(aes[-_ ]?128(?:[-_ ]?(?:gcm|cbc|ctr|ecb))?)\b/i,
    canonicalName: "AES-128",
    family: "AES",
    primitive: "symmetric_cipher",
    defaultBits: 128,
    quantumCategory: "grover-weakened",
    nist800131aCompliant: true,
    cnsa2Compliant: false,
    nistStandard: "FIPS 197",
    recommendedTarget: "Upgrade to AES-256-GCM for CNSA 2.0 / Grover margin",
    rationale: "Grover's algorithm halves effective symmetric security margin; CNSA 2.0 requires AES-256.",
  },
  {
    match: /\b(aes)\b/i,
    canonicalName: "AES",
    family: "AES",
    primitive: "symmetric_cipher",
    defaultBits: null,
    quantumCategory: "grover-weakened",
    nist800131aCompliant: true,
    cnsa2Compliant: false,
    nistStandard: "FIPS 197",
    recommendedTarget: "Verify 256-bit key length and authenticated mode (AES-256-GCM)",
    rationale: "Key length unspecified; confirm 256-bit keys and AEAD mode.",
  },
  {
    match: /\b(chacha20(?:[-_ ]?poly1305)?|xsalsa20)\b/i,
    canonicalName: "ChaCha20-Poly1305",
    family: "ChaCha20",
    primitive: "symmetric_cipher",
    defaultBits: 256,
    quantumCategory: "grover-safe",
    nist800131aCompliant: true,
    cnsa2Compliant: false,
    nistStandard: "RFC 8439",
    recommendedTarget: "Retain ChaCha20-Poly1305 (256-bit symmetric AEAD)",
    rationale: "256-bit AEAD stream cipher with strong post-quantum symmetric margin.",
  },
  {
    match: /\b(sha[-_ ]?384|sha[-_ ]?512|sha3[-_ ]?384|sha3[-_ ]?512)\b/i,
    canonicalName: "SHA-384/512",
    family: "SHA-2/3",
    primitive: "hash",
    defaultBits: 384,
    quantumCategory: "grover-safe",
    nist800131aCompliant: true,
    cnsa2Compliant: true,
    nistStandard: "FIPS 180-4 / FIPS 202 / CNSA 2.0",
    recommendedTarget: "Retain SHA-384 or SHA-512",
    rationale: "Meets CNSA 2.0 post-quantum collision and preimage resistance requirements.",
  },
  {
    match: /\b(sha[-_ ]?256|sha3[-_ ]?256|blake3|hmac[-_ ]?sha256|hmac)\b/i,
    canonicalName: "SHA-256/HMAC",
    family: "SHA-2/3",
    primitive: "hash",
    defaultBits: 256,
    quantumCategory: "grover-safe",
    nist800131aCompliant: true,
    cnsa2Compliant: false,
    nistStandard: "FIPS 180-4",
    recommendedTarget: "Retain SHA-256 (or upgrade to SHA-384 for CNSA 2.0)",
    rationale: "Quantum-resistant for general enterprise use; CNSA 2.0 prefers SHA-384+.",
  },
  {
    match: /\b(argon2(?:id|i|d)?|scrypt|bcrypt|pbkdf2|hkdf)\b/i,
    canonicalName: "KDF/Password-Hash",
    family: "KDF",
    primitive: "kdf",
    defaultBits: 256,
    quantumCategory: "grover-safe",
    nist800131aCompliant: true,
    cnsa2Compliant: false,
    nistStandard: "NIST SP 800-132 / RFC 9106",
    recommendedTarget: "Prefer Argon2id or HKDF-SHA-384 with >=256-bit output",
    rationale: "Symmetric KDFs are not broken by Shor's algorithm.",
  },
  {
    match: /\b(jwt|tls|ssh|x\.?509|openpgp)\b/i,
    canonicalName: "Cryptographic-Protocol",
    family: "Protocol",
    primitive: "protocol",
    defaultBits: null,
    quantumCategory: "shor-broken",
    nist800131aCompliant: true,
    cnsa2Compliant: false,
    nistStandard: "NIST IR 8547",
    recommendedTarget: "Audit underlying asymmetric cipher suites and enable hybrid ML-KEM/ML-DSA",
    rationale: "Protocol typically relies on RSA/ECDSA/ECDH handshakes or tokens.",
  },
];

function extractKeySize(raw: string, explicitBits?: number | null): number | null {
  if (typeof explicitBits === "number" && Number.isFinite(explicitBits) && explicitBits > 0) {
    return Math.floor(explicitBits);
  }
  const m = /\b(512|768|1024|1536|2048|3072|4096|8192|128|192|256|384|521)\b/.exec(raw);
  return m ? Number(m[1]) : null;
}

function extractMode(raw: string): string | null {
  const m = /\b(GCM|CBC|CTR|ECB|CFB|OFB|CCM|OAEP|PSS|PKCS1)\b/i.exec(raw);
  return m ? m[1].toUpperCase() : null;
}

/** Identify and normalize a single algorithm label + optional key size. */
export function identifyAlgorithm(
  rawAlgorithm: string,
  explicitKeySize?: number | null,
): IdentifiedAlgorithm {
  const rawInput = (rawAlgorithm || "Unknown").trim();
  const mode = extractMode(rawInput);
  const extractedBits = extractKeySize(rawInput, explicitKeySize);

  for (const entry of TAXONOMY) {
    if (!entry.match.test(rawInput)) continue;
    const keySizeBits = extractedBits ?? entry.defaultBits;

    // Special downgrade rules: RSA < 2048 or AES-ECB are classically broken
    let quantumCategory = entry.quantumCategory;
    let nist800131aCompliant = entry.nist800131aCompliant;
    let cnsa2Compliant = entry.cnsa2Compliant;
    let rationale = entry.rationale;
    let recommendedTarget = entry.recommendedTarget;

    if (entry.family === "RSA" && keySizeBits !== null && keySizeBits < 2048) {
      quantumCategory = "broken-classical";
      nist800131aCompliant = false;
      rationale = `RSA-${keySizeBits} is classically weak (<2048 bits) and broken by Shor's algorithm.`;
    }
    if (entry.family === "AES" && mode === "ECB") {
      quantumCategory = "broken-classical";
      nist800131aCompliant = false;
      cnsa2Compliant = false;
      recommendedTarget = "Replace AES-ECB immediately with AES-256-GCM";
      rationale = "ECB mode leaks plaintext block patterns regardless of key size.";
    }
    if (entry.family === "AES" && keySizeBits === 256 && mode !== "ECB") {
      quantumCategory = "grover-safe";
      cnsa2Compliant = true;
    }

    const quantumVulnerable =
      quantumCategory === "shor-broken" ||
      quantumCategory === "broken-classical" ||
      quantumCategory === "grover-weakened";

    return {
      rawInput,
      canonicalName: entry.canonicalName,
      family: entry.family,
      primitive: entry.primitive,
      keySizeBits,
      mode,
      quantumCategory,
      quantumVulnerable,
      nist800131aCompliant,
      cnsa2Compliant,
      nistStandard: entry.nistStandard,
      recommendedTarget,
      rationale,
    };
  }

  return {
    rawInput,
    canonicalName: rawInput || "Unknown",
    family: "Unknown",
    primitive: "unknown",
    keySizeBits: extractedBits,
    mode,
    quantumCategory: "unknown",
    quantumVulnerable: false,
    nist800131aCompliant: false,
    cnsa2Compliant: false,
    nistStandard: null,
    recommendedTarget: "Manual cryptographic review required",
    rationale: "Algorithm did not match the canonical NIST/CNSA 2.0 taxonomy.",
  };
}

/** Identify and summarize a batch of raw algorithms or findings. */
export function identifyAlgorithmsBatch(
  inputs: Array<{ algorithm: string; keySize?: number | null }>,
): AlgorithmIdentificationReport {
  const items = inputs.map((item) => identifyAlgorithm(item.algorithm, item.keySize));
  const byFamily: Record<string, number> = {};
  const uniqueNames = new Set<string>();

  let shorBrokenCount = 0;
  let brokenClassicalCount = 0;
  let groverWeakenedCount = 0;
  let groverSafeCount = 0;
  let pqcStandardCount = 0;
  let unknownCount = 0;

  for (const item of items) {
    uniqueNames.add(item.canonicalName);
    byFamily[item.family] = (byFamily[item.family] ?? 0) + 1;
    switch (item.quantumCategory) {
      case "shor-broken":
        shorBrokenCount += 1;
        break;
      case "broken-classical":
        brokenClassicalCount += 1;
        break;
      case "grover-weakened":
        groverWeakenedCount += 1;
        break;
      case "grover-safe":
        groverSafeCount += 1;
        break;
      case "pqc-standard":
        pqcStandardCount += 1;
        break;
      default:
        unknownCount += 1;
    }
  }

  return {
    items,
    summary: {
      totalAnalyzed: items.length,
      uniqueAlgorithms: uniqueNames.size,
      shorBrokenCount,
      brokenClassicalCount,
      groverWeakenedCount,
      groverSafeCount,
      pqcStandardCount,
      unknownCount,
      byFamily,
    },
    timestamp: new Date().toISOString(),
  };
}
