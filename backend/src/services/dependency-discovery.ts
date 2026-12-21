import { createHash, randomUUID } from "node:crypto";
import path from "node:path";

/**
 * Stateless multi-ecosystem dependency discovery & cryptographic inventory engine.
 *
 * Parses manifest and lockfile payloads across 7 enterprise ecosystems (npm,
 * PyPI, Cargo, Go, Maven/Gradle, RubyGems, Composer) without spawning Python
 * subprocesses or reading host filesystems. Emits normalized dependencies with
 * standard Package URLs (PURLs), quantum-vulnerability classification,
 * wire-compatible InspectorFinding records, and a CycloneDX 1.6 CBOM view.
 *
 * Scientific integrity: this module is a deterministic manifest parser and
 * cryptographic catalog matcher. No ML model runs here (`inference.ran: false`,
 * `model: null`).
 */

export const MAX_DEPENDENCY_FILES = 25;
export const MAX_DEPENDENCY_BUNDLE_BYTES = 2 * 1024 * 1024; // 2 MiB total
export const MAX_SINGLE_MANIFEST_BYTES = 1 * 1024 * 1024; // 1 MiB per file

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

export interface ManifestInput {
  filename: string;
  content: string;
}

export interface DiscoveredDependency {
  name: string;
  version: string;
  ecosystem: DependencyEcosystem;
  purl: string;
  manifestFile: string;
  direct: boolean;
  scope: "runtime" | "dev" | "peer" | "optional" | "build" | "unknown";
  isCryptographic: boolean;
  quantumStatus: QuantumStatus;
  criticality: Criticality;
  algorithms: string[];
  recommendedReplacement: string | null;
}

export interface DependencyFinding {
  type: "manifest_dependency";
  asset_type: "library";
  name: string;
  version: string;
  ecosystem: DependencyEcosystem;
  purl: string;
  file: string;
  algorithm: string;
  algorithms: string[];
  quantumStatus: QuantumStatus;
  criticality: Criticality;
  direct: boolean;
  recommendedReplacement: string | null;
  metadata: {
    ecosystem: DependencyEcosystem;
    purl: string;
    direct: boolean;
    scope: string;
    engine_id: "qtrust-dependency-discovery-v1";
  };
}

export interface DependencyDetectorIdentity {
  schema_version: 1;
  engine_id: "qtrust-dependency-discovery-v1";
  engine_type: "manifest_parser";
  inference: {
    ran: false;
    location: "backend";
    method: "deterministic_manifest_parsing";
  };
  model: null;
}

export interface DependencyDiscoverySummary {
  filesProcessed: number;
  filesUnsupported: string[];
  parseWarnings: string[];
  totalDependencies: number;
  directDependencies: number;
  transitiveDependencies: number;
  cryptographicDependencies: number;
  quantumVulnerableCount: number;
  hybridCapableCount: number;
  quantumSafeCount: number;
  symmetricSafeCount: number;
  byEcosystem: Record<string, number>;
}

export interface CycloneDxComponent {
  type: "library";
  name: string;
  version: string;
  purl: string;
  scope: "required" | "optional";
  properties: Array<{ name: string; value: string }>;
}

export interface CycloneDxCbom {
  bomFormat: "CycloneDX";
  specVersion: "1.6";
  serialNumber: string;
  version: 1;
  metadata: {
    timestamp: string;
    tools: Array<{ vendor: string; name: string; version: string }>;
    component?: { type: "application"; name: string };
  };
  components: CycloneDxComponent[];
}

export interface DependencyDiscoveryResult {
  target: string;
  scanType: "dependencies";
  cbomDigest: string;
  summary: DependencyDiscoverySummary;
  dependencies: DiscoveredDependency[];
  cryptoDependencies: DiscoveredDependency[];
  findings: DependencyFinding[];
  cbom: CycloneDxCbom;
  detector: DependencyDetectorIdentity;
  timestamp: string;
}

interface CryptoPackageProfile {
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
const CRYPTO_CATALOG: Record<string, CryptoPackageProfile> = {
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

export const SUPPORTED_MANIFEST_SPECS = [
  { ecosystem: "npm", files: ["package.json", "package-lock.json"], transitiveSupport: true },
  { ecosystem: "pypi", files: ["requirements.txt", "pyproject.toml"], transitiveSupport: false },
  { ecosystem: "cargo", files: ["Cargo.toml", "Cargo.lock"], transitiveSupport: true },
  { ecosystem: "golang", files: ["go.mod"], transitiveSupport: true },
  { ecosystem: "maven", files: ["pom.xml", "build.gradle", "build.gradle.kts"], transitiveSupport: false },
  { ecosystem: "rubygems", files: ["Gemfile", "Gemfile.lock"], transitiveSupport: true },
  { ecosystem: "composer", files: ["composer.json"], transitiveSupport: false },
] as const;

/** Sanitize caller-supplied filenames against traversal and control bytes. */
export function sanitizeManifestFilename(raw: string): string {
  const cleaned = raw.replace(/\\/g, "/").trim();
  const base = path.posix.basename(cleaned);
  if (!base || base === "." || base === ".." || /[\x00-\x1f]/.test(cleaned)) {
    throw new Error(`Invalid manifest filename: ${raw}`);
  }
  if (cleaned.split("/").some((seg) => seg === "..")) {
    throw new Error(`Path traversal is not permitted in manifest filename: ${raw}`);
  }
  return cleaned;
}

/** Build a standard Package URL (PURL) per purl-spec. */
export function buildPurl(ecosystem: DependencyEcosystem, name: string, version: string): string {
  const ver = version && version !== "*" && version !== "unspecified"
    ? `@${encodeURIComponent(version)}`
    : "";

  if (ecosystem === "npm") {
    if (name.startsWith("@") && name.includes("/")) {
      const [scope, pkg] = name.split("/", 2);
      return `pkg:npm/${encodeURIComponent(scope)}/${encodeURIComponent(pkg)}${ver}`;
    }
    return `pkg:npm/${encodeURIComponent(name)}${ver}`;
  }
  if (ecosystem === "maven" && name.includes(":")) {
    const [group, artifact] = name.split(":", 2);
    return `pkg:maven/${encodeURIComponent(group)}/${encodeURIComponent(artifact)}${ver}`;
  }
  if (ecosystem === "composer" && name.includes("/")) {
    const [vendor, pkg] = name.split("/", 2);
    return `pkg:composer/${encodeURIComponent(vendor)}/${encodeURIComponent(pkg)}${ver}`;
  }
  if (ecosystem === "golang") {
    return `pkg:golang/${name}${ver}`;
  }
  return `pkg:${ecosystem}/${encodeURIComponent(name)}${ver}`;
}

function classifyPackage(name: string): {
  isCryptographic: boolean;
  quantumStatus: QuantumStatus;
  criticality: Criticality;
  algorithms: string[];
  recommendedReplacement: string | null;
} {
  const key = name.toLowerCase().trim();
  const exact = CRYPTO_CATALOG[key];
  if (exact) {
    return {
      isCryptographic: true,
      quantumStatus: exact.quantumStatus,
      criticality: exact.criticality,
      algorithms: [...exact.algorithms],
      recommendedReplacement: exact.recommendedReplacement,
    };
  }
  // Handle Go module major-version suffixes like github.com/golang-jwt/jwt/v5
  const goStripped = key.replace(/\/v\d+$/, "");
  if (goStripped !== key && CRYPTO_CATALOG[goStripped]) {
    const match = CRYPTO_CATALOG[goStripped];
    return {
      isCryptographic: true,
      quantumStatus: match.quantumStatus,
      criticality: match.criticality,
      algorithms: [...match.algorithms],
      recommendedReplacement: match.recommendedReplacement,
    };
  }
  return {
    isCryptographic: false,
    quantumStatus: "non-crypto",
    criticality: "Info",
    algorithms: [],
    recommendedReplacement: null,
  };
}

function makeDep(params: {
  name: string;
  version: string;
  ecosystem: DependencyEcosystem;
  manifestFile: string;
  direct: boolean;
  scope: DiscoveredDependency["scope"];
}): DiscoveredDependency {
  const cleanName = params.name.trim();
  const cleanVersion = params.version.trim() || "unspecified";
  const classification = classifyPackage(cleanName);
  return {
    name: cleanName,
    version: cleanVersion,
    ecosystem: params.ecosystem,
    purl: buildPurl(params.ecosystem, cleanName, cleanVersion),
    manifestFile: params.manifestFile,
    direct: params.direct,
    scope: params.scope,
    ...classification,
  };
}

function parsePackageJson(content: string, manifestFile: string, warnings: string[]): DiscoveredDependency[] {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(content) as Record<string, unknown>;
  } catch {
    warnings.push(`${manifestFile}: invalid JSON`);
    return [];
  }
  const sections: Array<[string, DiscoveredDependency["scope"]]> = [
    ["dependencies", "runtime"],
    ["devDependencies", "dev"],
    ["peerDependencies", "peer"],
    ["optionalDependencies", "optional"],
  ];
  const deps: DiscoveredDependency[] = [];
  for (const [field, scope] of sections) {
    const block = parsed[field];
    if (!block || typeof block !== "object" || Array.isArray(block)) continue;
    for (const [name, ver] of Object.entries(block as Record<string, unknown>)) {
      if (typeof ver !== "string") continue;
      deps.push(makeDep({ name, version: ver, ecosystem: "npm", manifestFile, direct: true, scope }));
    }
  }
  return deps;
}

function parsePackageLockJson(content: string, manifestFile: string, warnings: string[]): DiscoveredDependency[] {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(content) as Record<string, unknown>;
  } catch {
    warnings.push(`${manifestFile}: invalid JSON`);
    return [];
  }
  const deps: DiscoveredDependency[] = [];
  const packages = parsed.packages;
  if (packages && typeof packages === "object" && !Array.isArray(packages)) {
    const rootPkg = (packages as Record<string, Record<string, unknown>>)[""];
    const directNames = new Set<string>([
      ...Object.keys((rootPkg?.dependencies as Record<string, unknown>) ?? {}),
      ...Object.keys((rootPkg?.devDependencies as Record<string, unknown>) ?? {}),
      ...Object.keys((rootPkg?.optionalDependencies as Record<string, unknown>) ?? {}),
      ...Object.keys((rootPkg?.peerDependencies as Record<string, unknown>) ?? {}),
    ]);
    for (const [pkgPath, meta] of Object.entries(packages as Record<string, Record<string, unknown>>)) {
      if (!pkgPath || !meta || typeof meta !== "object") continue;
      const idx = pkgPath.lastIndexOf("node_modules/");
      if (idx === -1) continue;
      const name = pkgPath.slice(idx + "node_modules/".length);
      if (!name) continue;
      const version = typeof meta.version === "string" ? meta.version : "unspecified";
      const isDirect = !pkgPath.slice(0, idx).includes("node_modules/") && directNames.has(name);
      const scope: DiscoveredDependency["scope"] = meta.dev ? "dev" : meta.optional ? "optional" : "runtime";
      deps.push(makeDep({ name, version, ecosystem: "npm", manifestFile, direct: isDirect, scope }));
    }
    return deps;
  }

  // Lockfile v1 fallback
  const legacyDeps = parsed.dependencies;
  if (legacyDeps && typeof legacyDeps === "object" && !Array.isArray(legacyDeps)) {
    const walk = (tree: Record<string, Record<string, unknown>>, depth: number) => {
      if (depth > 8) return;
      for (const [name, meta] of Object.entries(tree)) {
        if (!meta || typeof meta !== "object") continue;
        const version = typeof meta.version === "string" ? meta.version : "unspecified";
        const scope: DiscoveredDependency["scope"] = meta.dev ? "dev" : "runtime";
        deps.push(makeDep({ name, version, ecosystem: "npm", manifestFile, direct: depth === 0, scope }));
        if (meta.dependencies && typeof meta.dependencies === "object" && !Array.isArray(meta.dependencies)) {
          walk(meta.dependencies as Record<string, Record<string, unknown>>, depth + 1);
        }
      }
    };
    walk(legacyDeps as Record<string, Record<string, unknown>>, 0);
  }
  return deps;
}

function parseRequirementsTxt(content: string, manifestFile: string): DiscoveredDependency[] {
  const deps: DiscoveredDependency[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.split("#")[0].trim();
    if (!line || line.startsWith("-") || line.startsWith("git+") || line.startsWith("http")) continue;
    const match = /^([A-Za-z0-9._-]+)(?:\[[^\]]+\])?\s*([=<>!~]=?.*)?$/.exec(line);
    if (!match) continue;
    const name = match[1];
    const version = (match[2] ?? "unspecified").split(";")[0].trim() || "unspecified";
    deps.push(makeDep({ name, version, ecosystem: "pypi", manifestFile, direct: true, scope: "runtime" }));
  }
  return deps;
}

function parsePyprojectToml(content: string, manifestFile: string): DiscoveredDependency[] {
  const deps: DiscoveredDependency[] = [];
  // Extract PEP 621 dependencies = [ ... ] (manual scan — linear in input length)
  let searchFrom = 0;
  const depKeyword = "dependencies";
  while (true) {
    const depIdx = content.indexOf(depKeyword, searchFrom);
    if (depIdx < 0) break;
    searchFrom = depIdx + depKeyword.length;
    const eqIdx = content.indexOf("=", searchFrom);
    if (eqIdx < 0) break;
    if (content.slice(searchFrom, eqIdx).trim() !== "") continue;
    const bracketIdx = content.indexOf("[", eqIdx + 1);
    if (bracketIdx < 0) break;
    if (content.slice(eqIdx + 1, bracketIdx).trim() !== "") continue;
    const closeIdx = content.indexOf("]", bracketIdx + 1);
    if (closeIdx < 0) break;
    const items = content.slice(bracketIdx + 1, closeIdx).match(/["']([^"']+)["']/g) ?? [];
    for (const quoted of items) {
      const spec = quoted.slice(1, -1).trim();
      const parsed = /^([A-Za-z0-9._-]+)(?:\[[^\]]+\])?\s*([=<>!~]=?.*)?$/.exec(spec);
      if (!parsed) continue;
      deps.push(makeDep({
        name: parsed[1],
        version: (parsed[2] ?? "unspecified").split(";")[0].trim() || "unspecified",
        ecosystem: "pypi",
        manifestFile,
        direct: true,
        scope: "runtime",
      }));
    }
    searchFrom = closeIdx + 1;
  }
  // Extract Poetry [tool.poetry.dependencies]
  const poetrySection = /\[tool\.poetry\.dependencies\]([^\[]*)/.exec(content);
  if (poetrySection) {
    for (const line of poetrySection[1].split(/\r?\n/)) {
      const cleaned = line.split("#")[0].trim();
      if (!cleaned) continue;
      const eq = cleaned.indexOf("=");
      if (eq <= 0) continue;
      const name = cleaned.slice(0, eq).trim();
      const value = cleaned.slice(eq + 1).trim();
      if (!/^[A-Za-z0-9._-]+$/.test(name) || name.toLowerCase() === "python") continue;
      const verMatch = /["']([^"']+)["']/.exec(value);
      deps.push(makeDep({
        name,
        version: verMatch ? verMatch[1] : "unspecified",
        ecosystem: "pypi",
        manifestFile,
        direct: true,
        scope: "runtime",
      }));
    }
  }
  return deps;
}

function parseCargoToml(content: string, manifestFile: string): DiscoveredDependency[] {
  const deps: DiscoveredDependency[] = [];
  let currentScope: DiscoveredDependency["scope"] | null = null;
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.split("#")[0].trim();
    if (!line) continue;
    if (line.startsWith("[")) {
      if (/^\[dependencies\]$/i.test(line)) currentScope = "runtime";
      else if (/^\[dev-dependencies\]$/i.test(line)) currentScope = "dev";
      else if (/^\[build-dependencies\]$/i.test(line)) currentScope = "build";
      else currentScope = null;
      continue;
    }
    if (!currentScope) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const name = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (!/^[A-Za-z0-9_-]+$/.test(name)) continue;
    let version = "unspecified";
    if (value.startsWith('"') || value.startsWith("'")) {
      const quote = value[0];
      const end = value.indexOf(quote, 1);
      if (end > 1) version = value.slice(1, end);
    } else {
      for (const part of value.split(",")) {
        const seg = part.trim();
        if (!seg.startsWith("version")) continue;
        const eq2 = seg.indexOf("=");
        if (eq2 < 0) continue;
        const raw = seg.slice(eq2 + 1).trim();
        const quote = raw[0];
        const end = quote === '"' || quote === "'" ? raw.indexOf(quote, 1) : -1;
        if (end > 1) version = raw.slice(1, end);
      }
    }
    deps.push(makeDep({ name, version, ecosystem: "cargo", manifestFile, direct: true, scope: currentScope }));
  }
  return deps;
}

function parseCargoLock(content: string, manifestFile: string): DiscoveredDependency[] {
  const deps: DiscoveredDependency[] = [];
  const blocks = content.split(/\[\[package\]\]/);
  for (const block of blocks.slice(1)) {
    const name = /name\s*=\s*"([^"]+)"/.exec(block)?.[1];
    const version = /version\s*=\s*"([^"]+)"/.exec(block)?.[1] ?? "unspecified";
    if (!name) continue;
    deps.push(makeDep({ name, version, ecosystem: "cargo", manifestFile, direct: false, scope: "runtime" }));
  }
  return deps;
}

function parseGoMod(content: string, manifestFile: string): DiscoveredDependency[] {
  const deps: DiscoveredDependency[] = [];
  let inRequireBlock = false;
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("//")) continue;
    if (/^require\s*\($/.test(trimmed)) {
      inRequireBlock = true;
      continue;
    }
    if (inRequireBlock && trimmed === ")") {
      inRequireBlock = false;
      continue;
    }
    const isIndirect = /\/\/\s*indirect\b/.test(trimmed);
    const body = trimmed.split("//")[0].trim();
    const match = inRequireBlock
      ? /^([^\s]+)\s+([^\s]+)$/.exec(body)
      : /^require\s+([^\s]+)\s+([^\s]+)$/.exec(body);
    if (!match) continue;
    deps.push(makeDep({
      name: match[1],
      version: match[2],
      ecosystem: "golang",
      manifestFile,
      direct: !isIndirect,
      scope: "runtime",
    }));
  }
  return deps;
}

function parsePomXml(content: string, manifestFile: string): DiscoveredDependency[] {
  const deps: DiscoveredDependency[] = [];
  const blockRe = /<dependency\b[^>]*>([\s\S]*?)<\/dependency>/gi;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(content)) !== null) {
    const block = m[1];
    const groupId = /<groupId>\s*([^<\s]+)\s*<\/groupId>/i.exec(block)?.[1];
    const artifactId = /<artifactId>\s*([^<\s]+)\s*<\/artifactId>/i.exec(block)?.[1];
    if (!groupId || !artifactId) continue;
    const version = /<version>\s*([^<\s]+)\s*<\/version>/i.exec(block)?.[1] ?? "unspecified";
    const scopeRaw = /<scope>\s*([^<\s]+)\s*<\/scope>/i.exec(block)?.[1]?.toLowerCase();
    const scope: DiscoveredDependency["scope"] = scopeRaw === "test" ? "dev" : "runtime";
    deps.push(makeDep({
      name: `${groupId}:${artifactId}`,
      version,
      ecosystem: "maven",
      manifestFile,
      direct: true,
      scope,
    }));
  }
  return deps;
}

function parseGradle(content: string, manifestFile: string): DiscoveredDependency[] {
  const deps: DiscoveredDependency[] = [];
  const depRe = /\b(implementation|api|compileOnly|runtimeOnly|testImplementation)[ \t]*(?:\([ \t]*)?["']([^:"']+):([^:"']+)(?::([^"']+))?["']/g;
  let m: RegExpExecArray | null;
  while ((m = depRe.exec(content)) !== null) {
    const scope: DiscoveredDependency["scope"] = m[1] === "testImplementation" ? "dev" : "runtime";
    deps.push(makeDep({
      name: `${m[2]}:${m[3]}`,
      version: m[4] ?? "unspecified",
      ecosystem: "maven",
      manifestFile,
      direct: true,
      scope,
    }));
  }
  return deps;
}

function parseGemfile(content: string, manifestFile: string): DiscoveredDependency[] {
  const deps: DiscoveredDependency[] = [];
  const gemRe = /^\s*gem\s+["']([^"']+)["'](?:\s*,\s*["']([^"']+)["'])?/gm;
  let m: RegExpExecArray | null;
  while ((m = gemRe.exec(content)) !== null) {
    deps.push(makeDep({
      name: m[1],
      version: m[2] ?? "unspecified",
      ecosystem: "rubygems",
      manifestFile,
      direct: true,
      scope: "runtime",
    }));
  }
  return deps;
}

function parseGemfileLock(content: string, manifestFile: string): DiscoveredDependency[] {
  const deps: DiscoveredDependency[] = [];
  const specsMatch = /specs:\r?\n([\s\S]*?)(?:\r?\n\r?\n|$)/.exec(content);
  if (!specsMatch) return deps;
  for (const line of specsMatch[1].split(/\r?\n/)) {
    const m = /^ {4}([A-Za-z0-9._-]+)\s+\(([^)]+)\)/.exec(line);
    if (!m) continue;
    deps.push(makeDep({
      name: m[1],
      version: m[2],
      ecosystem: "rubygems",
      manifestFile,
      direct: false,
      scope: "runtime",
    }));
  }
  return deps;
}

function parseComposerJson(content: string, manifestFile: string, warnings: string[]): DiscoveredDependency[] {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(content) as Record<string, unknown>;
  } catch {
    warnings.push(`${manifestFile}: invalid JSON`);
    return [];
  }
  const deps: DiscoveredDependency[] = [];
  const sections: Array<[string, DiscoveredDependency["scope"]]> = [
    ["require", "runtime"],
    ["require-dev", "dev"],
  ];
  for (const [field, scope] of sections) {
    const block = parsed[field];
    if (!block || typeof block !== "object" || Array.isArray(block)) continue;
    for (const [name, ver] of Object.entries(block as Record<string, unknown>)) {
      if (typeof ver !== "string" || name === "php" || name.startsWith("ext-")) continue;
      deps.push(makeDep({ name, version: ver, ecosystem: "composer", manifestFile, direct: true, scope }));
    }
  }
  return deps;
}

/**
 * Discover and classify dependencies across one or more manifest/lockfile payloads.
 */
export function discoverDependencies(params: {
  files: ManifestInput[];
  projectName?: string;
}): DependencyDiscoveryResult {
  const timestamp = new Date().toISOString();
  const target = params.projectName?.trim() || "dependency-bundle";
  const warnings: string[] = [];
  const unsupported: string[] = [];
  const rawDeps: DiscoveredDependency[] = [];
  let filesProcessed = 0;

  for (const input of params.files) {
    const safeFile = sanitizeManifestFilename(input.filename);
    const base = path.posix.basename(safeFile).toLowerCase();

    if (base === "package.json") {
      filesProcessed += 1;
      rawDeps.push(...parsePackageJson(input.content, safeFile, warnings));
    } else if (base === "package-lock.json") {
      filesProcessed += 1;
      rawDeps.push(...parsePackageLockJson(input.content, safeFile, warnings));
    } else if (base === "requirements.txt" || /^requirements[-_.].*\.txt$/.test(base)) {
      filesProcessed += 1;
      rawDeps.push(...parseRequirementsTxt(input.content, safeFile));
    } else if (base === "pyproject.toml") {
      filesProcessed += 1;
      rawDeps.push(...parsePyprojectToml(input.content, safeFile));
    } else if (base === "cargo.toml") {
      filesProcessed += 1;
      rawDeps.push(...parseCargoToml(input.content, safeFile));
    } else if (base === "cargo.lock") {
      filesProcessed += 1;
      rawDeps.push(...parseCargoLock(input.content, safeFile));
    } else if (base === "go.mod") {
      filesProcessed += 1;
      rawDeps.push(...parseGoMod(input.content, safeFile));
    } else if (base === "pom.xml") {
      filesProcessed += 1;
      rawDeps.push(...parsePomXml(input.content, safeFile));
    } else if (base === "build.gradle" || base === "build.gradle.kts") {
      filesProcessed += 1;
      rawDeps.push(...parseGradle(input.content, safeFile));
    } else if (base === "gemfile") {
      filesProcessed += 1;
      rawDeps.push(...parseGemfile(input.content, safeFile));
    } else if (base === "gemfile.lock") {
      filesProcessed += 1;
      rawDeps.push(...parseGemfileLock(input.content, safeFile));
    } else if (base === "composer.json") {
      filesProcessed += 1;
      rawDeps.push(...parseComposerJson(input.content, safeFile, warnings));
    } else {
      unsupported.push(safeFile);
    }
  }

  // Deduplicate by (ecosystem, lowercased name, version), promoting direct=true if seen in both manifest and lockfile.
  const dedupedMap = new Map<string, DiscoveredDependency>();
  for (const dep of rawDeps) {
    const key = `${dep.ecosystem}:${dep.name.toLowerCase()}:${dep.version}`;
    const existing = dedupedMap.get(key);
    if (!existing) {
      dedupedMap.set(key, dep);
    } else if (dep.direct && !existing.direct) {
      dedupedMap.set(key, { ...existing, direct: true });
    }
  }

  const dependencies = Array.from(dedupedMap.values()).sort((a, b) =>
    `${a.ecosystem}:${a.name}:${a.version}`.localeCompare(`${b.ecosystem}:${b.name}:${b.version}`),
  );
  const cryptoDependencies = dependencies.filter((d) => d.isCryptographic);

  const byEcosystem: Record<string, number> = {};
  let directCount = 0;
  let transitiveCount = 0;
  let quantumVulnerableCount = 0;
  let hybridCapableCount = 0;
  let quantumSafeCount = 0;
  let symmetricSafeCount = 0;

  for (const dep of dependencies) {
    byEcosystem[dep.ecosystem] = (byEcosystem[dep.ecosystem] ?? 0) + 1;
    if (dep.direct) directCount += 1;
    else transitiveCount += 1;
    if (dep.quantumStatus === "quantum-vulnerable") quantumVulnerableCount += 1;
    else if (dep.quantumStatus === "hybrid-capable") hybridCapableCount += 1;
    else if (dep.quantumStatus === "quantum-safe") quantumSafeCount += 1;
    else if (dep.quantumStatus === "symmetric-safe") symmetricSafeCount += 1;
  }

  const findings: DependencyFinding[] = cryptoDependencies.map((dep) => ({
    type: "manifest_dependency",
    asset_type: "library",
    name: dep.name,
    version: dep.version,
    ecosystem: dep.ecosystem,
    purl: dep.purl,
    file: dep.manifestFile,
    algorithm: dep.algorithms[0] ?? "Unknown",
    algorithms: dep.algorithms,
    quantumStatus: dep.quantumStatus,
    criticality: dep.criticality,
    direct: dep.direct,
    recommendedReplacement: dep.recommendedReplacement,
    metadata: {
      ecosystem: dep.ecosystem,
      purl: dep.purl,
      direct: dep.direct,
      scope: dep.scope,
      engine_id: "qtrust-dependency-discovery-v1",
    },
  }));

  const components: CycloneDxComponent[] = dependencies.map((dep) => ({
    type: "library",
    name: dep.name,
    version: dep.version,
    purl: dep.purl,
    scope: dep.scope === "optional" ? "optional" : "required",
    properties: [
      { name: "qtrust:ecosystem", value: dep.ecosystem },
      { name: "qtrust:direct", value: String(dep.direct) },
      { name: "qtrust:cryptographic", value: String(dep.isCryptographic) },
      { name: "qtrust:quantum_status", value: dep.quantumStatus },
      { name: "qtrust:manifest_file", value: dep.manifestFile },
      ...(dep.algorithms.length ? [{ name: "qtrust:algorithms", value: dep.algorithms.join(",") }] : []),
    ],
  }));

  const cbom: CycloneDxCbom = {
    bomFormat: "CycloneDX",
    specVersion: "1.6",
    serialNumber: `urn:uuid:${randomUUID()}`,
    version: 1,
    metadata: {
      timestamp,
      tools: [{ vendor: "Q-Trust", name: "qtrust-dependency-discovery", version: "1.0.0" }],
      component: { type: "application", name: target },
    },
    components,
  };

  const cbomDigest = `0x${createHash("sha256")
    .update(JSON.stringify(components))
    .digest("hex")}`;

  return {
    target,
    scanType: "dependencies",
    cbomDigest,
    summary: {
      filesProcessed,
      filesUnsupported: unsupported,
      parseWarnings: warnings,
      totalDependencies: dependencies.length,
      directDependencies: directCount,
      transitiveDependencies: transitiveCount,
      cryptographicDependencies: cryptoDependencies.length,
      quantumVulnerableCount,
      hybridCapableCount,
      quantumSafeCount,
      symmetricSafeCount,
      byEcosystem,
    },
    dependencies,
    cryptoDependencies,
    findings,
    cbom,
    detector: {
      schema_version: 1,
      engine_id: "qtrust-dependency-discovery-v1",
      engine_type: "manifest_parser",
      inference: {
        ran: false,
        location: "backend",
        method: "deterministic_manifest_parsing",
      },
      model: null,
    },
    timestamp,
  };
}
