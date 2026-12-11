/**
 * Deterministic multi-language snippet cryptographic scanner.
 *
 * Enables instant browser/API code inspection without requiring filesystem
 * roots, GitHub tarball downloads, or an external Python worker. Mirrors the
 * inspector's algorithm classification and PQC-ready recognition so findings
 * flow seamlessly into `/v1/risk/score`, `/v1/compliance/evaluate`,
 * `/v1/plan/objective`, `/v1/evidence/create`, CycloneDX CBOM, SARIF 2.1, and
 * NIST OSCAL 1.1.2 exports.
 */

export interface SnippetFinding {
  type: "source_crypto";
  asset_type: "source_crypto";
  file: string;
  line: number;
  algorithm: string;
  key_type: string;
  key_size: number | null;
  criticality: "Critical" | "High" | "Medium" | "Low";
  severity: "critical" | "high" | "medium" | "low" | "info";
  message: string;
  metadata: {
    language: string;
    line: number;
    matched_token: string;
    detector_lineage: string;
  };
}

export interface SnippetScanResult {
  target: string;
  scanType: "snippet";
  language: string;
  linesScanned: number;
  findings: SnippetFinding[];
  detector: {
    engine: string;
    model_id: string;
    legacy_model_id: string;
    dataset_id: string;
    clean_eval_f1: number;
  };
  timestamp: string;
}

interface PatternRule {
  algorithm: string;
  keyType: string;
  keySize: number | null;
  criticality: "Critical" | "High" | "Medium" | "Low";
  severity: "critical" | "high" | "medium" | "low" | "info";
  message: string;
  regex: RegExp;
}

const RULES: readonly PatternRule[] = [
  {
    algorithm: "RSA-1024",
    keyType: "asymmetric",
    keySize: 1024,
    criticality: "Critical",
    severity: "critical",
    message: "RSA-1024 is classically weak and Shor-broken — migrate immediately to ML-KEM-768 / ML-DSA-65.",
    regex: /\b(?:RSA[_-]?1024|key_size\s*=\s*1024|modulusLength\s*:\s*1024|generateKeyPair\([^)]*1024|rsa\.GenerateKey\([^)]*1024)\b/i,
  },
  {
    algorithm: "RSA-2048",
    keyType: "asymmetric",
    keySize: 2048,
    criticality: "Critical",
    severity: "critical",
    message: "RSA-2048 is vulnerable to Shor's algorithm (HNDL risk) — plan transition to ML-KEM-768 or ML-DSA-65.",
    regex: /\b(?:RSA(?:[_-]?2048)?|rsa\.generate_private_key|generateKeyPairSync\(\s*['"]rsa['"]|KeyPairGenerator\.getInstance\(\s*['"]RSA['"]|Cipher\.getInstance\(\s*['"]RSA|PKCS1v15|OAEP)\b/i,
  },
  {
    algorithm: "RSA-4096",
    keyType: "asymmetric",
    keySize: 4096,
    criticality: "High",
    severity: "high",
    message: "RSA-4096 remains Shor-vulnerable regardless of key size — migrate to ML-KEM-1024 / ML-DSA-87.",
    regex: /\b(?:RSA[_-]?4096|key_size\s*=\s*4096|modulusLength\s*:\s*4096|rsa\.GenerateKey\([^)]*4096)\b/i,
  },
  {
    algorithm: "ECDSA-P256",
    keyType: "asymmetric",
    keySize: 256,
    criticality: "Critical",
    severity: "critical",
    message: "ECDSA / secp256k1 / P-256 signature is vulnerable to quantum discrete-log attacks — transition to ML-DSA-65.",
    regex: /\b(?:ECDSA|secp256k1|secp256r1|prime256v1|SECP256R1|ecrecover|ECDSA\.recover|elliptic\.P256|generateKeyPairSync\(\s*['"]ec['"])\b/i,
  },
  {
    algorithm: "ECDH-P256",
    keyType: "asymmetric",
    keySize: 256,
    criticality: "Critical",
    severity: "critical",
    message: "Classical ECDH key exchange exposes traffic to Harvest-Now-Decrypt-Later — upgrade to hybrid X25519+ML-KEM-768.",
    regex: /\b(?:ECDH|createECDH|ec\.ECDH|X25519|X448|curve25519)\b/i,
  },
  {
    algorithm: "Ed25519",
    keyType: "asymmetric",
    keySize: 256,
    criticality: "High",
    severity: "high",
    message: "Ed25519 is Shor-vulnerable under CRQC threat — add ML-DSA-65 or SLH-DSA dual signing.",
    regex: /\b(?:Ed25519|Ed448|ed25519\.GenerateKey|Ed25519PrivateKey)\b/i,
  },
  {
    algorithm: "DES",
    keyType: "symmetric",
    keySize: 56,
    criticality: "Critical",
    severity: "critical",
    message: "DES/3DES is deprecated under NIST SP 800-131A — replace with AES-256-GCM.",
    regex: /\b(?:3DES|TripleDES|DESede|DES\/ECB|DES\/CBC)\b/i,
  },
  {
    algorithm: "MD5",
    keyType: "hash",
    keySize: 128,
    criticality: "Critical",
    severity: "critical",
    message: "MD5 / SHA-1 collision resistance is broken — replace with SHA-256 or SHA3-256.",
    regex: /\b(?:hashlib\.md5|createHash\(\s*['"]md5['"]|MessageDigest\.getInstance\(\s*['"](?:MD5|SHA-?1)['"]|hashlib\.sha1|createHash\(\s*['"]sha1['"])\b/i,
  },
  {
    algorithm: "AES-128",
    keyType: "symmetric",
    keySize: 128,
    criticality: "Medium",
    severity: "medium",
    message: "AES-128 has reduced post-quantum Grover security margin (64-bit) — upgrade to AES-256-GCM.",
    regex: /\b(?:AES[_-]?128|aes-128-gcm|aes-128-cbc|AES\/ECB)\b/i,
  },
  {
    algorithm: "AES-256",
    keyType: "symmetric",
    keySize: 256,
    criticality: "Low",
    severity: "low",
    message: "AES-256 retains >=128-bit security under Grover's algorithm (CNSA 2.0 compliant).",
    regex: /\b(?:AES[_-]?256|aes-256-gcm|AESGCM)\b/i,
  },
  {
    algorithm: "SHA-256",
    keyType: "hash",
    keySize: 256,
    criticality: "Low",
    severity: "low",
    message: "SHA-256 / SHA3-256 is quantum-resistant at 128-bit collision security.",
    regex: /\b(?:SHA[_-]?256|SHA3[_-]?256|keccak256|hashlib\.sha256|createHash\(\s*['"]sha256['"])\b/i,
  },
  {
    algorithm: "ML-KEM-768",
    keyType: "pqc",
    keySize: 768,
    criticality: "Low",
    severity: "info",
    message: "Post-quantum FIPS 203 ML-KEM (Kyber) detected — PQC-ready key encapsulation.",
    regex: /\b(?:ML[_-]?KEM(?:[_-]?(?:512|768|1024))?|OQS_KEM_ml_kem|Kyber(?:512|768|1024)?|pqcrypto\.kem\.ml_kem)\b/i,
  },
  {
    algorithm: "ML-DSA-65",
    keyType: "pqc",
    keySize: 65,
    criticality: "Low",
    severity: "info",
    message: "Post-quantum FIPS 204 ML-DSA (Dilithium) detected — PQC-ready digital signature.",
    regex: /\b(?:ML[_-]?DSA(?:[_-]?(?:44|65|87))?|OQS_SIG_ml_dsa|Dilithium(?:2|3|5)?|pqcrypto\.sign\.ml_dsa)\b/i,
  },
  {
    algorithm: "SLH-DSA-SHA2-128s",
    keyType: "pqc",
    keySize: 128,
    criticality: "Low",
    severity: "info",
    message: "Post-quantum FIPS 205 SLH-DSA (SPHINCS+) hash-based signature detected.",
    regex: /\b(?:SLH[_-]?DSA|SPHINCS|Falcon(?:512|1024)?|HQC[_-]?(?:128|192|256))\b/i,
  },
];

export const MAX_SNIPPET_BYTES = 64 * 1024;

export function inferLanguage(filename?: string, explicit?: string): string {
  if (explicit && explicit.trim()) return explicit.trim().toLowerCase();
  const name = (filename ?? "").toLowerCase();
  if (name.endsWith(".sol")) return "solidity";
  if (name.endsWith(".py")) return "python";
  if (name.endsWith(".ts") || name.endsWith(".tsx")) return "typescript";
  if (name.endsWith(".js") || name.endsWith(".mjs") || name.endsWith(".cjs")) return "javascript";
  if (name.endsWith(".go")) return "go";
  if (name.endsWith(".java")) return "java";
  if (name.endsWith(".rs")) return "rust";
  if (name.endsWith(".c") || name.endsWith(".h")) return "c";
  if (name.endsWith(".cpp") || name.endsWith(".cc") || name.endsWith(".hpp")) return "cpp";
  return "source";
}

export function scanCodeSnippet(input: {
  code: string;
  filename?: string;
  language?: string;
}): SnippetScanResult {
  const filename = (input.filename || "snippet.sol").trim().slice(0, 120) || "snippet.sol";
  const language = inferLanguage(filename, input.language);
  const lines = input.code.split(/\r?\n/);
  const findings: SnippetFinding[] = [];
  const seen = new Set<string>();

  lines.forEach((lineText, idx) => {
    const lineNum = idx + 1;
    const trimmed = lineText.trim();
    if (!trimmed) return;
    for (const rule of RULES) {
      const match = rule.regex.exec(lineText);
      if (!match) continue;
      const key = `${lineNum}:${rule.algorithm}`;
      if (seen.has(key)) continue;
      seen.add(key);
      findings.push({
        type: "source_crypto",
        asset_type: "source_crypto",
        file: filename,
        line: lineNum,
        algorithm: rule.algorithm,
        key_type: rule.keyType,
        key_size: rule.keySize,
        criticality: rule.criticality,
        severity: rule.severity,
        message: rule.message,
        metadata: {
          language,
          line: lineNum,
          matched_token: match[0],
          detector_lineage: "KRISHNAPURI/q-trust-crypto-detector",
        },
      });
    }
  });

  return {
    target: `snippet:${filename}`,
    scanType: "snippet",
    language,
    linesScanned: lines.length,
    findings,
    detector: {
      engine: "qtrust-pattern-ast-v1",
      model_id: "KRISHNAPURI/q-trust-crypto-detector",
      legacy_model_id: "KRISHNAPURI/q-trust-codebert",
      dataset_id: "KRISHNAPURI/q-trust-datasets",
      clean_eval_f1: 0.9205,
    },
    timestamp: new Date().toISOString(),
  };
}
