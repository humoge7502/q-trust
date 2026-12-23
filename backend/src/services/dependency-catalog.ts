/**
 * Curated cryptographic package catalog (extracted from
 * services/dependency-discovery.ts, QT-38).
 *
 * Pure data and the types it is expressed in: no I/O, no config, no
 * module-scope mutable state.
 *
 * DependencyEcosystem, QuantumStatus and Criticality live here because
 * CryptoPackageProfile references them; leaving them behind would point
 * this module back at the one it was extracted from.
 */

export type DependencyEcosystem =
  | "npm"
  | "pypi"
  | "cargo"
  | "golang"
  | "maven"
  | "rubygems"
  | "composer";

export type QuantumStatus =
  | "quantum-vulnerable"
  | "hybrid-capable"
  | "quantum-safe"
  | "symmetric-safe"
  | "non-crypto";

export type Criticality = "Critical" | "High" | "Medium" | "Low" | "Info";

export interface CryptoPackageProfile {
  algorithms: string[];
  quantumStatus: Exclude<QuantumStatus, "non-crypto">;
  criticality: Criticality;
  recommendedReplacement: string | null;
}

/**
 * Curated cryptographic package catalog keyed by lowercased package name.
 * Covers classical Shor-vulnerable libraries, symmetric-only libraries,
 * hybrid-capable SDKs, and NIST FIPS 203/204/205 post-quantum packages.
 */
export const CRYPTO_CATALOG: Record<string, CryptoPackageProfile> = {
  // Post-quantum (FIPS 203 / 204 / 205)
  "@noble/post-quantum": {
    algorithms: ["ML-KEM-768", "ML-DSA-65", "SLH-DSA"],
    quantumStatus: "quantum-safe",
    criticality: "Info",
    recommendedReplacement: null,
  },
  "pqc-kyber": {
    algorithms: ["ML-KEM"],
    quantumStatus: "quantum-safe",
    criticality: "Info",
    recommendedReplacement: null,
  },
  "pqc-dilithium": {
    algorithms: ["ML-DSA"],
    quantumStatus: "quantum-safe",
    criticality: "Info",
    recommendedReplacement: null,
  },
  "pqcrypto-kyber": {
    algorithms: ["ML-KEM"],
    quantumStatus: "quantum-safe",
    criticality: "Info",
    recommendedReplacement: null,
  },
  "pqcrypto-dilithium": {
    algorithms: ["ML-DSA"],
    quantumStatus: "quantum-safe",
    criticality: "Info",
    recommendedReplacement: null,
  },
  "sphincs-plus": {
    algorithms: ["SLH-DSA"],
    quantumStatus: "quantum-safe",
    criticality: "Info",
    recommendedReplacement: null,
  },
  "liboqs-python": {
    algorithms: ["ML-KEM", "ML-DSA", "SLH-DSA"],
    quantumStatus: "quantum-safe",
    criticality: "Info",
    recommendedReplacement: null,
  },
  "oqs": {
    algorithms: ["ML-KEM", "ML-DSA", "SLH-DSA"],
    quantumStatus: "quantum-safe",
    criticality: "Info",
    recommendedReplacement: null,
  },
  "ml-kem": {
    algorithms: ["ML-KEM-768"],
    quantumStatus: "quantum-safe",
    criticality: "Info",
    recommendedReplacement: null,
  },
  "ml-dsa": {
    algorithms: ["ML-DSA-65"],
    quantumStatus: "quantum-safe",
    criticality: "Info",
    recommendedReplacement: null,
  },
  // Hybrid-capable modern libraries
  "github.com/cloudflare/circl": {
    algorithms: ["ML-KEM-768", "ML-DSA-65", "X25519", "Ed25519"],
    quantumStatus: "hybrid-capable",
    criticality: "Low",
    recommendedReplacement: "Enable X25519MLKEM768 / ML-DSA-65 hybrid modes in CIRCL",
  },
  "org.bouncycastle:bcprov-jdk18on": {
    algorithms: ["RSA", "ECDSA", "ML-KEM", "ML-DSA", "SLH-DSA", "AES"],
    quantumStatus: "hybrid-capable",
    criticality: "Medium",
    recommendedReplacement: "Migrate RSA/ECDSA usages to Bouncy Castle ML-KEM (FIPS 203) & ML-DSA (FIPS 204)",
  },
  "org.bouncycastle:bcpqc-jdk18on": {
    algorithms: ["ML-KEM", "ML-DSA", "SLH-DSA"],
    quantumStatus: "quantum-safe",
    criticality: "Info",
    recommendedReplacement: null,
  },
  // Classical asymmetric / quantum-vulnerable — JS/TS
  "jsonwebtoken": {
    algorithms: ["RSA", "ECDSA", "HMAC-SHA256"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Transition asymmetric JWT signing (RS256/ES256) to hybrid ML-DSA-65 or short-lived HMAC-SHA256",
  },
  "jose": {
    algorithms: ["RSA", "ECDSA", "EdDSA", "AES-GCM"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Plan JWS/JWE migration to hybrid ML-DSA-65 / ML-KEM-768 as JOSE PQC drafts stabilize",
  },
  "node-forge": {
    algorithms: ["RSA", "AES", "3DES", "ECDSA", "X.509", "MD5"],
    quantumStatus: "quantum-vulnerable",
    criticality: "Critical",
    recommendedReplacement: "Replace node-forge with WebCrypto/Node crypto + @noble/post-quantum (ML-KEM-768 / ML-DSA-65)",
  },
  "elliptic": {
    algorithms: ["ECDSA", "ECDH", "secp256k1", "P-256"],
    quantumStatus: "quantum-vulnerable",
    criticality: "Critical",
    recommendedReplacement: "Replace elliptic with @noble/curves + @noble/post-quantum hybrid ML-DSA-65 / ML-KEM-768",
  },
  "secp256k1": {
    algorithms: ["ECDSA", "secp256k1"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Wrap application attestations with @noble/post-quantum ML-DSA-65 hybrid signatures",
  },
  "@noble/curves": {
    algorithms: ["Ed25519", "ECDSA", "X25519"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Pair with @noble/post-quantum for hybrid Ed25519+ML-DSA-65 / X25519+ML-KEM-768",
  },
  "tweetnacl": {
    algorithms: ["Ed25519", "X25519", "XSalsa20-Poly1305"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Pair X25519/Ed25519 key exchange & signatures with @noble/post-quantum ML-KEM-768 / ML-DSA-65",
  },
  "libsodium-wrappers": {
    algorithms: ["Ed25519", "X25519", "ChaCha20-Poly1305"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Keep ChaCha20-Poly1305; migrate X25519/Ed25519 to hybrid ML-KEM-768 / ML-DSA-65",
  },
  "openpgp": {
    algorithms: ["RSA", "ECDSA", "EdDSA", "AES", "3DES"],
    quantumStatus: "quantum-vulnerable",
    criticality: "Critical",
    recommendedReplacement: "Upgrade to OpenPGP PQC profile (ML-KEM-768+X25519 / ML-DSA-65+Ed25519)",
  },
  "crypto-js": {
    algorithms: ["AES", "DES", "3DES", "RC4", "MD5", "SHA-256", "HMAC"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Deprecated library; migrate to Node WebCrypto AES-256-GCM and SHA-256/SHA-384",
  },
  // Classical asymmetric / quantum-vulnerable — Python
  "cryptography": {
    algorithms: ["RSA", "ECDSA", "Ed25519", "X25519", "AES", "SHA-256"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Audit RSA/ECDSA/X25519 call sites; pair with liboqs-python / OpenSSL 3.5+ ML-KEM-768 & ML-DSA-65",
  },
  "pycryptodome": {
    algorithms: ["RSA", "DSA", "ECC", "AES", "3DES", "DES", "SHA-256"],
    quantumStatus: "quantum-vulnerable",
    criticality: "Critical",
    recommendedReplacement: "Remove DES/3DES/RSA; migrate symmetric to AES-256-GCM and asymmetric to liboqs ML-KEM-768 / ML-DSA-65",
  },
  "pyopenssl": {
    algorithms: ["RSA", "ECDSA", "X.509", "TLS"],
    quantumStatus: "quantum-vulnerable",
    criticality: "Critical",
    recommendedReplacement: "Migrate to OpenSSL 3.5+ with hybrid X25519MLKEM768 TLS groups and ML-DSA certificates",
  },
  "paramiko": {
    algorithms: ["SSH", "RSA", "ECDSA", "Ed25519", "AES"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Upgrade SSH endpoints to sntrup761x25519 / mlkem768x25519-sha256 key exchange",
  },
  "pyjwt": {
    algorithms: ["JWT", "RSA", "ECDSA", "EdDSA", "HMAC"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Plan migration from RS256/ES256 to PQC-capable token signing or short-lived HS256/HS384",
  },
  "python-jose": {
    algorithms: ["JWT", "RSA", "ECDSA", "AES"],
    quantumStatus: "quantum-vulnerable",
    criticality: "Critical",
    recommendedReplacement: "Unmaintained library; replace with PyJWT/Authlib and prepare ML-DSA migration path",
  },
  "ecdsa": {
    algorithms: ["ECDSA", "ECDH"],
    quantumStatus: "quantum-vulnerable",
    criticality: "Critical",
    recommendedReplacement: "Pure-Python ECDSA lacks side-channel hardening and quantum safety; migrate to ML-DSA-65",
  },
  "pynacl": {
    algorithms: ["Ed25519", "X25519", "XSalsa20-Poly1305"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Pair X25519/Ed25519 with liboqs ML-KEM-768 / ML-DSA-65",
  },
  // Classical asymmetric / quantum-vulnerable — Rust
  "ring": {
    algorithms: ["RSA", "ECDSA", "Ed25519", "X25519", "AES-GCM", "ChaCha20-Poly1305"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Use aws-lc-rs / rustls hybrid X25519MLKEM768 and ml-dsa crates",
  },
  "openssl": {
    algorithms: ["RSA", "ECDSA", "ECDH", "AES", "3DES", "X.509"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Upgrade to OpenSSL 3.5+ with native FIPS 203/204/205 providers enabled",
  },
  "openssl-sys": {
    algorithms: ["RSA", "ECDSA", "ECDH", "AES"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Upgrade linked OpenSSL to 3.5+ and enable ML-KEM-768 / ML-DSA-65",
  },
  "rsa": {
    algorithms: ["RSA", "RSA-OAEP", "RSA-PSS"],
    quantumStatus: "quantum-vulnerable",
    criticality: "Critical",
    recommendedReplacement: "Replace RSA with ml-kem (FIPS 203) for KEM and ml-dsa (FIPS 204) for signatures",
  },
  "ed25519-dalek": {
    algorithms: ["Ed25519"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Adopt hybrid Ed25519 + ml-dsa (FIPS 204)",
  },
  "x25519-dalek": {
    algorithms: ["X25519", "ECDH"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Adopt hybrid X25519 + ml-kem (FIPS 203)",
  },
  "p256": {
    algorithms: ["ECDSA", "ECDH", "P-256"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Adopt hybrid P-256 + ML-KEM-768 / ML-DSA-65",
  },
  "k256": {
    algorithms: ["ECDSA", "ECDH", "secp256k1"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Adopt ML-DSA-65 for off-chain/application signatures",
  },
  // Classical asymmetric / quantum-vulnerable — Go
  "golang.org/x/crypto": {
    algorithms: ["Ed25519", "X25519", "SSH", "ChaCha20-Poly1305", "Argon2"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Upgrade to Go 1.24+ crypto/mlkem and cloudflare/circl for ML-DSA-65",
  },
  "github.com/golang-jwt/jwt": {
    algorithms: ["JWT", "RSA", "ECDSA", "EdDSA", "HMAC"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Inventory RS*/ES* keys and prepare hybrid ML-DSA-65 verification",
  },
  // Classical asymmetric / quantum-vulnerable — Java / Ruby / PHP
  "org.bouncycastle:bcprov-jdk15on": {
    algorithms: ["RSA", "ECDSA", "DSA", "3DES", "AES"],
    quantumStatus: "quantum-vulnerable",
    criticality: "Critical",
    recommendedReplacement: "Upgrade to org.bouncycastle:bcprov-jdk18on >= 1.78 with FIPS 203/204 support",
  },
  "com.nimbusds:nimbus-jose-jwt": {
    algorithms: ["JWT", "RSA", "ECDSA", "EdDSA", "AES"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Monitor JOSE PQC extensions and rotate long-lived RSA keys",
  },
  "phpseclib/phpseclib": {
    algorithms: ["RSA", "ECDSA", "Ed25519", "SSH", "AES"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Audit RSA/ECDSA usage and migrate TLS/SSH transport to hybrid ML-KEM",
  },
  "jwt": {
    algorithms: ["JWT", "RSA", "ECDSA", "HMAC"],
    quantumStatus: "quantum-vulnerable",
    criticality: "High",
    recommendedReplacement: "Inventory asymmetric JWT issuers and plan ML-DSA migration",
  },
  // Symmetric-only / KDF / hash libraries (Grover-resistant at >= 256-bit)
  "aes-gcm": {
    algorithms: ["AES-256-GCM"],
    quantumStatus: "symmetric-safe",
    criticality: "Low",
    recommendedReplacement: "Ensure 256-bit keys (AES-256-GCM) for Grover security margin",
  },
  "chacha20poly1305": {
    algorithms: ["ChaCha20-Poly1305"],
    quantumStatus: "symmetric-safe",
    criticality: "Low",
    recommendedReplacement: null,
  },
  "blake3": {
    algorithms: ["BLAKE3"],
    quantumStatus: "symmetric-safe",
    criticality: "Info",
    recommendedReplacement: null,
  },
  "sha2": {
    algorithms: ["SHA-256", "SHA-384", "SHA-512"],
    quantumStatus: "symmetric-safe",
    criticality: "Low",
    recommendedReplacement: "Prefer SHA-384 or SHA-512 for CNSA 2.0 alignment",
  },
  "argon2": {
    algorithms: ["Argon2id"],
    quantumStatus: "symmetric-safe",
    criticality: "Info",
    recommendedReplacement: null,
  },
  "argon2-cffi": {
    algorithms: ["Argon2id"],
    quantumStatus: "symmetric-safe",
    criticality: "Info",
    recommendedReplacement: null,
  },
  "bcrypt": {
    algorithms: ["bcrypt"],
    quantumStatus: "symmetric-safe",
    criticality: "Low",
    recommendedReplacement: null,
  },
  "bcryptjs": {
    algorithms: ["bcrypt"],
    quantumStatus: "symmetric-safe",
    criticality: "Low",
    recommendedReplacement: null,
  },
};
