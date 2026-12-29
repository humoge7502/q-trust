/**
 * Risk scoring for scan findings (extracted from routes/scanner.ts, QT-38).
 *
 * Pure data tables and deterministic functions: no Fastify, no I/O. The route
 * module imports these upward; the types live here and are re-exported from
 * routes/scanner.ts. Keeping the types on this side avoids a value/type cycle
 * that TypeScript would compile but that resolves to undefined at request time.
 */

/**
 * Wire shape of one inspector finding crossing the Python→TS boundary.
 * Mirrors `AssetFinding` in `inspector/qtrust_inspector/models.py`; fields
 * stay optional because the source sweeps emit partial records (name-only
 * library rows, keySize camelCase from older emitters). Index signature
 * preserves any extra emitter fields through the scoring spread below.
 */
export interface InspectorFinding {
  asset_type?: string;
  algorithm?: string | null;
  name?: string;
  key_size?: number | null;
  keySize?: number | null;
  criticality?: string;
  first_seen?: string | null;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

/** A finding after `computeRiskFinding` scoring (spread + computed fields). */
export interface ScoredFinding extends InspectorFinding {
  algorithmClassification: string;
  quantumVulnerability: string;
  nist800131aCompliant: boolean;
  cnsa2Compliant: boolean;
  hndlExposureScore: number;
  riskScore: number;
  overallRiskScore: number;
  riskLevel: string;
}

// P2-12: single canonical risk scoring — mirrors inspector/qtrust_inspector/risk_engine.py
// and qtrust_common/heuristics.py so that parallel_scanner, risk_engine, and
// scanner.ts no longer diverge (RSA-2048 scored 74 vs 90 before unification).

const ALGORITHM_VULNERABILITY_DB: Record<string, string> = {
  RSA: "BROKEN", "RSA-1024": "BROKEN", "RSA-2048": "BROKEN", "RSA-4096": "BROKEN",
  ECDSA: "BROKEN", "ECDSA-P256": "BROKEN", "ECDSA-P384": "BROKEN", "ECDSA-P521": "BROKEN",
  ECDH: "BROKEN", "ECDH-P256": "BROKEN", "ECDH-P384": "BROKEN", "ECDH-P521": "BROKEN",
  DSA: "BROKEN", Ed25519: "BROKEN", Ed448: "BROKEN", DH: "BROKEN", "DH-2048": "BROKEN", "DH-4096": "BROKEN",
  X25519: "BROKEN", X448: "BROKEN",
  "AES-128": "WEAKENED", "3DES": "WEAKENED", DES: "WEAKENED", "HMAC-MD5": "WEAKENED",
  // QT-22: previously fell through to the BROKEN default by accident.
  MD5: "BROKEN", "SHA-1": "BROKEN", RC4: "BROKEN",
  "AES-GCM-128": "WEAKENED", "AES-GCM-256": "SAFE",
  "AES-256": "SAFE", "AES-192": "SAFE", "ChaCha20-Poly1305": "SAFE", "SHA-256": "SAFE", "SHA-384": "SAFE", "SHA-512": "SAFE",
  "SHA3-256": "SAFE", "SHA3-384": "SAFE", "SHA3-512": "SAFE", "HMAC-SHA256": "SAFE", "HMAC-SHA384": "SAFE", "HMAC-SHA512": "SAFE",
  "ML-KEM-512": "PQC_READY", "ML-KEM-768": "PQC_READY", "ML-KEM-1024": "PQC_READY",
  "ML-DSA-44": "PQC_READY", "ML-DSA-65": "PQC_READY", "ML-DSA-87": "PQC_READY",
  "SLH-DSA-SHA2-128s": "PQC_READY", "SLH-DSA-SHA2-128f": "PQC_READY", "SLH-DSA-SHA2-192s": "PQC_READY", "SLH-DSA-SHA2-192f": "PQC_READY",
  "SLH-DSA-SHA2-256s": "PQC_READY", "SLH-DSA-SHA2-256f": "PQC_READY",
  "HQC-128": "PQC_READY", "HQC-192": "PQC_READY", "HQC-256": "PQC_READY",
  "FALCON-512": "PQC_READY", "FALCON-1024": "PQC_READY",
};

const NIST_800_131A_DEPRECATION: Record<string, number> = {
  "RSA-1024": 2030, "RSA-2048": 2030, "ECDSA-P256": 2030, "ECDSA-P384": 2030, "SHA-1": 2030, "3DES": 2030, DES: 2030, RC4: 2030,
  RSA: 2035, "RSA-4096": 2035, ECDSA: 2035, "ECDSA-P521": 2035, DSA: 2035,
};
const CNSA2_ALLOWED = new Set(["ML-KEM-1024","ML-DSA-87","SLH-DSA-SHA2-256s","AES-256","SHA-384","SHA-512","SHA3-384","SHA3-512","HMAC-SHA384","HMAC-SHA512"]);
const _CNSA2_ALLOWED_UPPER = new Set([...CNSA2_ALLOWED].map(s => s.toUpperCase()));
const _ASYMMETRIC_MARKERS = ["RSA","ECDSA","ECDH","ED25519","ED448","X25519","X448","DSA","DH"] as const;
const _SYMMETRIC_MARKERS = ["AES","CHACHA20"] as const;

function _normalizeAlg(n: string): string { return n.toUpperCase().replace(/ /g,"").replace(/_/g,"-"); }
function _isAsymmetric(u: string): boolean { return _ASYMMETRIC_MARKERS.some(m => u.includes(m)); }
function _lookupVuln(algorithm: string, keySize?: number | null): string {
  const up = _normalizeAlg(algorithm);
  let vuln = ALGORITHM_VULNERABILITY_DB[up];
  if (!vuln) {
    // QT-22: prefix-only fuzzy match. The previous bidirectional includes()
    // matched unrelated names by substring (e.g. "SHA" inside "SHA-256"
    // vs "SHA3-*") and depended on DB iteration order. Longest prefix wins.
    let best: string | undefined;
    let bestLen = -1;
    for (const [k, v] of Object.entries(ALGORITHM_VULNERABILITY_DB)) {
      const nk = _normalizeAlg(k);
      if ((up.startsWith(nk) || nk.startsWith(up)) && nk.length > bestLen) {
        best = v;
        bestLen = nk.length;
      }
    }
    // QT-22: unknown algorithms are WEAKENED (flagged, reviewed), not
    // maximally BROKEN — the old default inflated every unrecognized name
    // (and, pre-_classifyNonAlgorithm, every library, to CRITICAL).
    vuln = best ?? "WEAKENED";
  }
  if (_isAsymmetric(up)) return vuln;
  if (keySize != null && _SYMMETRIC_MARKERS.some(m => up.includes(m))) {
    return keySize < 256 ? "WEAKENED" : "SAFE";
  }
  return vuln;
}
function _checkNIST(algorithm: string, keySize?: number | null): [boolean, number | null] {
  const up = algorithm.toUpperCase().replace(/ /g,"");
  const norm = _normalizeAlg(algorithm);
  const now = new Date().getFullYear();
  // QT-22: table keys are hyphenated ("RSA-2048"); accept both the raw
  // space-stripped and normalized forms so spaced/underscored inputs match.
  for (const key of [up, norm]) {
    if (key in NIST_800_131A_DEPRECATION) {
      const d = NIST_800_131A_DEPRECATION[key];
      return [now < d, d];
    }
  }
  if (keySize != null) {
    if (up.includes("RSA") && keySize < 2048) return [now < 2030, 2030];
    if (up.includes("ECDSA") && keySize < 384) return [now < 2030, 2030];
  }
  return [true, null];
}
function _checkCNSA(algorithm: string): boolean { return _CNSA2_ALLOWED_UPPER.has(_normalizeAlg(algorithm)); }
function _hndlScore(vuln: string, sensitivity = 3, lifetimeYears = 2, exposureYears = 0): number {
  const w: Record<string, number> = { BROKEN:5, WEAKENED:3, SAFE:0, PQC_READY:0 };
  const v = w[vuln] ?? 0;
  const s = Math.max(0, Math.min(5, sensitivity));
  const l = Math.max(0, Math.min(5, lifetimeYears));
  const e = Math.max(0, exposureYears);
  return Math.min(100, v*s*l*(1+e/10)*(100/125));
}
export function classifyRisk(score: number): string {
  if (score >= 80) return "CRITICAL";
  if (score >= 60) return "HIGH";
  if (score >= 40) return "MEDIUM";
  if (score > 0) return "LOW";
  return "NONE";
}
const LIBRARY_ALGORITHMS = new Set([
  "HAZMAT", "OPENSSL", "BORINGSSL", "LIBGCRYPT", "LIBOQS", "WOLFSSL",
  "CRYPTOGRAPHY", "CRYPTO", "NODEFORGE", "NODE-FORGE", "PYOPENSSL",
]);
const PROTOCOL_ALGORITHMS = new Set(["TLS", "JWT", "SSH"]);

/**
 * Not every finding's `algorithm` is an algorithm.
 *
 * The scanner emits library names (hazmat, OpenSSL, liboqs) and protocol
 * markers (TLS, JWT) alongside real algorithms. Scoring those through
 * ALGORITHM_VULNERABILITY_DB used to fall through to BROKEN/84 for every
 * unknown name — a scan of a healthy estate reported fifteen criticals,
 * including liboqs (a post-quantum library) and BoringSSL (ships ML-KEM).
 *
 * This branch keeps the score honest:
 *   - library with supports_pqc=true   -> PQC_READY / 6  / LOW
 *   - library with supports_pqc=false  -> WEAKENED  / 62 / HIGH
 *   - library with no capability flag  -> INVENTORY / 18 / LOW
 *   - dependency inventory             -> INVENTORY / 30 / MEDIUM
 *   - TLS / JWT / SSH                  -> DEPENDENCY / 45 / MEDIUM
 *
 * `riskLevel` (not the classification string) drives the roadmap buckets, so
 * the new labels are additive and do not change phase assignment.
 */
function _classifyNonAlgorithm(finding: InspectorFinding): ScoredFinding | null {
  const algorithm = finding.algorithm || finding.name || "unknown";
  const up = _normalizeAlg(algorithm);
  const meta = finding.metadata ?? {};
  const assetType = String(finding.asset_type ?? "");
  const libraryName =
    typeof meta.library === "string" && meta.library.trim() ? meta.library : algorithm;

  if (assetType === "dependency_crypto_library") {
    const score = meta.supports_pqc === true ? 8 : 30;
    return _inventory(finding, algorithm, score,
      meta.supports_pqc === true
        ? `${algorithm} dependency ships post-quantum algorithms`
        : `${algorithm} dependency — inventory only, inherited from the manifest`,
      meta.supports_pqc === true ? "PQC_READY" : "INVENTORY");
  }

  const isLibrary =
    LIBRARY_ALGORITHMS.has(up) ||
    assetType === "binary_crypto_artifact" ||
    Boolean(meta.library);
  if (isLibrary) {
    if (meta.supports_pqc === true) {
      return _inventory(finding, algorithm, 6,
        `${libraryName} ships post-quantum algorithms (ML-KEM / ML-DSA)`, "PQC_READY");
    }
    if (meta.supports_pqc === false) {
      return _inventory(finding, algorithm, 62,
        `${libraryName} is classical-only: no ML-KEM or ML-DSA support`, "WEAKENED");
    }
    return _inventory(finding, algorithm, 18,
      `Crypto library inventory — resolve to the algorithms it provides`, "INVENTORY");
  }

  if (PROTOCOL_ALGORITHMS.has(up)) {
    return _inventory(finding, algorithm, 45,
      `${algorithm} usage — inherits the negotiated cipher suite`, "DEPENDENCY");
  }
  return null;
}

function _inventory(
  finding: InspectorFinding, algorithm: string, score: number, message: string, classification: string,
): ScoredFinding {
  return {
    ...finding,
    algorithm,
    algorithmClassification: classification,
    quantumVulnerability: classification,
    nist800131aCompliant: classification === "PQC_READY",
    cnsa2Compliant: classification === "PQC_READY",
    hndlExposureScore: 0,
    riskScore: score,
    overallRiskScore: score,
    riskLevel: classifyRisk(score),
    message,
  };
}

export function computeRiskFinding(finding: InspectorFinding): ScoredFinding {
  const inventory = _classifyNonAlgorithm(finding);
  if (inventory) return inventory;
  const algorithm = finding.algorithm || finding.name || "unknown";
  const keySize = finding.key_size ?? finding.keySize ?? null;
  const vuln = _lookupVuln(algorithm, keySize);
  const [nistCompliant] = _checkNIST(algorithm, keySize);
  const cnsaCompliant = _checkCNSA(algorithm);
  // Exposure years from first_seen if present (QT-14: invalid dates yield
  // NaN — guard finite/non-negative so scores never become NaN).
  let exposureYears = 0;
  if (finding.first_seen) {
    const parsed = new Date(finding.first_seen).getTime();
    if (Number.isFinite(parsed)) {
      exposureYears = Math.max(0, (Date.now() - parsed) / (365.25 * 864e5));
    }
  }
  const hndl = _hndlScore(vuln, 3, 2, exposureYears);
  const penalties: Record<string, number> = { BROKEN:50, WEAKENED:25, SAFE:5, PQC_READY:0 };
  let penalty = penalties[vuln] ?? 5;
  if (!nistCompliant) penalty += 15;
  if (!cnsaCompliant) penalty += 10;
  const overall = Math.min(100, Math.round((hndl + penalty)*100)/100);
  const level = classifyRisk(overall);
  // Preserve backward-compatible fields plus new detailed ones
  return {
    ...finding,
    algorithmClassification: vuln,
    quantumVulnerability: vuln,
    nist800131aCompliant: nistCompliant,
    cnsa2Compliant: cnsaCompliant,
    hndlExposureScore: Math.round(hndl*100)/100,
    riskScore: overall,
    overallRiskScore: overall,
    riskLevel: level,
  };
}

export function evaluateNISTCompliance(finding: InspectorFinding): { compliant: boolean; reason: string } {
  const [compliant, deadline] = _checkNIST(finding.algorithm || "", finding.key_size ?? finding.keySize ?? null);
  if (!compliant) return { compliant:false, reason: `${finding.algorithm} is below NIST SP 800-131A deadline ${deadline}` };
  return { compliant:true, reason: "Algorithm is acceptable under NIST guidelines" };
}
export function evaluateCNSACompliance(finding: InspectorFinding): { compliant: boolean; reason: string } {
  const alg = finding.algorithm || "";
  if (_checkCNSA(alg)) return { compliant:true, reason: `${alg} is CNSA approved` };
  return { compliant:false, reason: `${alg} is not on the CNSA approved list` };
}
