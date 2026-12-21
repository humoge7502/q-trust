import { scanCodeSnippet } from "./snippet-scan.js";
import { discoverDependencies, type ManifestInput } from "./dependency-discovery.js";
import { identifyAlgorithm } from "./crypto-identifier.js";

/**
 * Stage 2 — AI Migration Intelligence Engine.
 *
 * 1. CodeBERTa v4 live integration (`KRISHNAPURI/q-trust-crypto-detector`) via
 *    `QTRUST_CODEBERT_URL`, with deterministic static fallback and strictly
 *    truthful detector provenance (never fabricates ML scores when offline).
 * 2. AI-assisted dependency graph & blast-radius analysis.
 * 3. Automated migration recommendations with concrete target libraries.
 * 4. Language-specific code-level migration assistance (before/after snippets,
 *    unified diff, and rollback checklist).
 */

export interface CodeBertClassificationResult {
  usesCrypto: boolean;
  probability: number | null;
  threshold: number;
  detector: {
    engine: "codeberta-v4-onnx" | "codeberta-v4-pytorch" | "deterministic-pattern-fallback";
    modelId: string | null;
    inferenceRan: boolean;
    temperature: number | null;
    note: string;
  };
  staticFindingsCount: number;
  algorithmsDetected: string[];
  timestamp: string;
}

export interface MigrationRecommendation {
  id: string;
  targetName: string;
  currentAlgorithm: string;
  recommendedAlgorithm: string;
  recommendedPackage: string;
  priority: "P0" | "P1" | "P2" | "P3";
  migrationPattern: "hybrid-transition" | "direct-replacement" | "parameter-hardening" | "retain";
  effortDays: number;
  rationale: string;
  steps: string[];
}

export interface CodeMigrationPatch {
  language: string;
  detectedAlgorithm: string;
  targetAlgorithm: string;
  targetLibrary: string;
  beforeSnippet: string;
  afterSnippet: string;
  unifiedDiff: string;
  installCommand: string;
  verificationChecklist: string[];
  rollbackPlan: string;
  timestamp: string;
}

/**
 * Classify a source code snippet using the live CodeBERTa v4 inference
 * microservice when `QTRUST_CODEBERT_URL` is configured, combined with
 * deterministic static pattern findings. Fails gracefully without fabricating
 * neural probabilities if the inference service is offline.
 */
export async function classifyWithCodeBert(params: {
  code: string;
  filename?: string;
  language?: string;
}): Promise<CodeBertClassificationResult> {
  const timestamp = new Date().toISOString();
  const staticScan = scanCodeSnippet({
    code: params.code,
    filename: params.filename,
    language: params.language,
  });
  const algorithmsDetected = Array.from(
    new Set(staticScan.findings.map((f) => f.algorithm)),
  );

  const mlUrl = (process.env.QTRUST_CODEBERT_URL ?? "").replace(/\/+$/, "");
  const mlKey = process.env.QTRUST_ML_API_KEY ?? "";

  if (mlUrl) {
    try {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (mlKey) headers["x-api-key"] = mlKey;
      const res = await fetch(`${mlUrl}/predict`, {
        method: "POST",
        headers,
        body: JSON.stringify({ code: params.code, filename: params.filename }),
        signal: AbortSignal.timeout(15_000),
      });
      if (res.ok) {
        const data = (await res.json()) as {
          uses_crypto: boolean;
          probability: number;
          threshold: number;
          temperature: number;
          model_id: string;
          runtime?: string;
        };
        // Honesty: report the runtime actually used by the inference service
        // rather than always claiming ONNX when it may be serving PyTorch.
        const engine =
          data.runtime === "pytorch" ? "codeberta-v4-pytorch" : "codeberta-v4-onnx";
        return {
          usesCrypto: data.uses_crypto || algorithmsDetected.length > 0,
          probability: data.probability,
          threshold: data.threshold ?? 0.5,
          detector: {
            engine,
            modelId: data.model_id || "KRISHNAPURI/q-trust-crypto-detector",
            inferenceRan: true,
            temperature: data.temperature ?? null,
            note: "Live CodeBERTa v4 transformer inference (v4 temperature T=1.841566; ML-alone F1 ~0.9047, ensemble 0.9205) fused with static rule layer.",
          },
          staticFindingsCount: staticScan.findings.length,
          algorithmsDetected,
          timestamp,
        };
      }
    } catch {
      // Fall through cleanly to truthful deterministic fallback
    }
  }

  return {
    usesCrypto: algorithmsDetected.length > 0,
    probability: null,
    threshold: 0.5,
    detector: {
      engine: "deterministic-pattern-fallback",
      modelId: null,
      inferenceRan: false,
      temperature: null,
      note: mlUrl
        ? "CodeBERTa v4 inference service unreachable; returned deterministic pattern findings without fabricated ML probabilities."
        : "QTRUST_CODEBERT_URL not configured; returned deterministic pattern findings without fabricated ML probabilities.",
    },
    staticFindingsCount: staticScan.findings.length,
    algorithmsDetected,
    timestamp,
  };
}

/**
 * Analyze dependency manifests to identify cryptographic blast radius,
 * transitive supply-chain bottlenecks, and prioritized upgrade paths.
 */
export function analyzeDependenciesForMigration(params: {
  files: ManifestInput[];
  projectName?: string;
}) {
  const discovery = discoverDependencies(params);
  const directVulnerable = discovery.cryptoDependencies.filter(
    (d) => d.direct && d.quantumStatus === "quantum-vulnerable",
  );
  const transitiveVulnerable = discovery.cryptoDependencies.filter(
    (d) => !d.direct && d.quantumStatus === "quantum-vulnerable",
  );

  const recommendations = generateMigrationRecommendations(
    discovery.cryptoDependencies.map((d) => ({
      name: d.name,
      algorithm: d.algorithms[0] ?? "Unknown",
      ecosystem: d.ecosystem,
      direct: d.direct,
    })),
  );

  const blastRadiusScore =
    discovery.summary.totalDependencies === 0
      ? 0
      : Math.min(
          100,
          Math.round(
            ((directVulnerable.length * 1.5 + transitiveVulnerable.length * 2.0) /
              Math.max(1, discovery.summary.cryptographicDependencies)) *
              50,
          ),
        );

  return {
    project: discovery.target,
    cbomDigest: discovery.cbomDigest,
    blastRadiusScore,
    directVulnerableCount: directVulnerable.length,
    transitiveVulnerableCount: transitiveVulnerable.length,
    supplyChainHotspots: transitiveVulnerable.map((d) => ({
      package: d.name,
      version: d.version,
      ecosystem: d.ecosystem,
      manifestFile: d.manifestFile,
      algorithms: d.algorithms,
      remediation: d.recommendedReplacement ?? "Pin or upgrade parent package to remove transitive classical crypto",
    })),
    recommendations,
    summary: discovery.summary,
    timestamp: new Date().toISOString(),
  };
}

/**
 * Generate prioritized, actionable PQC migration recommendations.
 */
export function generateMigrationRecommendations(
  assets: Array<{
    name: string;
    algorithm: string;
    ecosystem?: string;
    keySize?: number | null;
    direct?: boolean;
  }>,
): MigrationRecommendation[] {
  const pkgByEcosystem: Record<string, string> = {
    npm: "@noble/post-quantum",
    pypi: "liboqs-python (or OpenSSL 3.5+ cryptography)",
    cargo: "ml-kem + ml-dsa (RustCrypto)",
    golang: "Go stdlib crypto/mlkem (1.24+) + Cloudflare CIRCL",
    maven: "Bouncy Castle bcprov-jdk18on (>= 1.78)",
    rubygems: "openssl (>= 3.5 provider)",
    composer: "openssl (>= 3.5 provider)",
  };

  return assets.map((asset, idx) => {
    const id = identifyAlgorithm(asset.algorithm, asset.keySize);
    const eco = (asset.ecosystem ?? "npm").toLowerCase();
    const targetPkg = pkgByEcosystem[eco] ?? "@noble/post-quantum / OpenSSL 3.5+";

    if (id.quantumCategory === "broken-classical") {
      return {
        id: `rec-${idx + 1}`,
        targetName: asset.name,
        currentAlgorithm: id.canonicalName,
        recommendedAlgorithm: id.recommendedTarget,
        recommendedPackage: targetPkg,
        priority: "P0",
        migrationPattern: "direct-replacement",
        effortDays: 3,
        rationale: id.rationale,
        steps: [
          `Audit all call sites invoking ${id.canonicalName} in ${asset.name}.`,
          `Replace directly with ${id.recommendedTarget} using authenticated encryption or SHA-384+.`,
          "Add CI regression gate blocking re-introduction of broken primitives.",
        ],
      };
    }

    if (id.quantumCategory === "shor-broken") {
      const targetAlg =
        id.primitive === "asymmetric_kem_or_kex"
          ? "Hybrid X25519 + ML-KEM-768 (FIPS 203)"
          : "Hybrid Ed25519/ECDSA + ML-DSA-65 (FIPS 204)";
      return {
        id: `rec-${idx + 1}`,
        targetName: asset.name,
        currentAlgorithm: id.canonicalName,
        recommendedAlgorithm: targetAlg,
        recommendedPackage: targetPkg,
        priority: id.primitive === "asymmetric_kem_or_kex" ? "P0" : "P1",
        migrationPattern: "hybrid-transition",
        effortDays: asset.direct === false ? 10 : 6,
        rationale: `${id.rationale} Hybrid deployment preserves classical interoperability while mitigating HNDL.`,
        steps: [
          `Install ${targetPkg} and introduce a crypto-agility wrapper interface.`,
          `Deploy dual/hybrid ${targetAlg} behind a feature flag with key-version headers.`,
          "Verify interoperability with ACVP test vectors and rotate keys on schedule.",
        ],
      };
    }

    if (id.quantumCategory === "grover-weakened") {
      return {
        id: `rec-${idx + 1}`,
        targetName: asset.name,
        currentAlgorithm: id.canonicalName,
        recommendedAlgorithm: "AES-256-GCM",
        recommendedPackage: targetPkg,
        priority: "P2",
        migrationPattern: "parameter-hardening",
        effortDays: 2,
        rationale: id.rationale,
        steps: [
          "Increase symmetric key derivation length from 128-bit to 256-bit.",
          "Re-encrypt long-lived data at rest with versioned key IDs.",
        ],
      };
    }

    return {
      id: `rec-${idx + 1}`,
      targetName: asset.name,
      currentAlgorithm: id.canonicalName,
      recommendedAlgorithm: id.recommendedTarget,
      recommendedPackage: "Current library",
      priority: "P3",
      migrationPattern: "retain",
      effortDays: 0,
      rationale: id.rationale,
      steps: ["Retain current primitive and keep dependency patched."],
    };
  });
}

/**
 * Produce concrete, language-specific code-level migration patches & diffs.
 */
export function generateCodeMigrationAssist(params: {
  code: string;
  language: string;
  targetStandard?: "FIPS-203" | "FIPS-204" | "CNSA-2.0";
}): CodeMigrationPatch {
  const lang = params.language.toLowerCase().trim();
  const scan = scanCodeSnippet({ code: params.code, language: lang });
  const firstAlg = scan.findings[0]?.algorithm ?? "RSA";
  const identified = identifyAlgorithm(firstAlg);
  const isKem =
    params.targetStandard === "FIPS-203" || identified.primitive === "asymmetric_kem_or_kex";
  const cnsa = params.targetStandard === "CNSA-2.0";

  const targetAlgorithm = isKem
    ? cnsa ? "ML-KEM-1024 (FIPS 203)" : "ML-KEM-768 (FIPS 203)"
    : cnsa ? "ML-DSA-87 (FIPS 204)" : "ML-DSA-65 (FIPS 204)";
  let targetLibrary = "@noble/post-quantum";
  let installCommand = "npm install @noble/post-quantum @noble/curves";
  let afterSnippet = "";

  if (lang === "python" || lang === "py") {
    targetLibrary = "liboqs-python";
    installCommand = "pip install liboqs-python";
    afterSnippet = isKem
      ? [
          "import oqs",
          "",
          `kem_alg = "${cnsa ? "ML-KEM-1024" : "ML-KEM-768"}"`,
          "with oqs.KeyEncapsulation(kem_alg) as kem:",
          "    public_key = kem.generate_keypair()",
          "    ciphertext, shared_secret_enc = kem.encap_secret(public_key)",
          "    shared_secret_dec = kem.decap_secret(ciphertext)",
          "    assert shared_secret_enc == shared_secret_dec",
        ].join("\n")
      : [
          "import oqs",
          "",
          `sig_alg = "${cnsa ? "ML-DSA-87" : "ML-DSA-65"}"`,
          "with oqs.Signature(sig_alg) as signer:",
          "    public_key = signer.generate_keypair()",
          '    signature = signer.sign(b"payload")',
          '    assert signer.verify(b"payload", signature, public_key)',
        ].join("\n");
  } else if (lang === "go" || lang === "golang") {
    targetLibrary = isKem ? "crypto/mlkem (Go 1.24+)" : "circl/sign/mldsa/mldsa65";
    installCommand = isKem ? "go version # requires Go 1.24+ stdlib crypto/mlkem" : "go mod tidy # add Cloudflare CIRCL mldsa65";
    afterSnippet = isKem
      ? [
          'import "crypto/mlkem"',
          "",
          "dk, err := mlkem.GenerateKey768()",
          "if err != nil { return err }",
          "sharedSecret, ciphertext := dk.EncapsulationKey().Encapsulate()",
          "recovered, err := dk.Decapsulate(ciphertext)",
        ].join("\n")
      : [
          "// Using Cloudflare CIRCL ML-DSA-65 package",
          "pub, priv, err := mldsa65.GenerateKey(nil)",
          "if err != nil { return err }",
          "sig := make([]byte, mldsa65.SignatureSize)",
          "mldsa65.SignTo(priv, msg, nil, false, sig)",
          "ok := mldsa65.Verify(pub, msg, nil, sig)",
        ].join("\n");
  } else if (lang === "rust" || lang === "rs") {
    targetLibrary = isKem ? "ml-kem" : "ml-dsa";
    installCommand = isKem ? "cargo add ml-kem rand_core" : "cargo add ml-dsa rand_core";
    afterSnippet = isKem
      ? [
          "use ml_kem::{MlKem768, KemCore, EncodedSizeUser};",
          "// Generate FIPS 203 ML-KEM-768 keypair and encapsulate shared secret",
          "let (dk, ek) = MlKem768::generate(&mut rng);",
          "let (ct, ss_enc) = ek.encapsulate(&mut rng).expect(\"encap\");",
          "let ss_dec = dk.decapsulate(&ct).expect(\"decap\");",
        ].join("\n")
      : [
          "use ml_dsa::{MlDsa65, KeyGen};",
          "// Generate FIPS 204 ML-DSA-65 keypair and sign/verify message",
          "let kp = MlDsa65::key_gen(&mut rng);",
          "let sig = kp.signing_key().sign(message);",
          "assert!(kp.verifying_key().verify(message, &sig));",
        ].join("\n");
  } else {
    const kemImport = cnsa ? "ml_kem1024" : "ml_kem768";
    const dsaImport = cnsa ? "ml_dsa87" : "ml_dsa65";
    afterSnippet = isKem
      ? [
          `import { ${kemImport} } from "@noble/post-quantum/ml-kem.js";`,
          "",
          `const { publicKey, secretKey } = ${kemImport}.keygen();`,
          `const { cipherText, sharedSecret } = ${kemImport}.encapsulate(publicKey);`,
          `const recovered = ${kemImport}.decapsulate(cipherText, secretKey);`,
        ].join("\n")
      : [
          `import { ${dsaImport} } from "@noble/post-quantum/ml-dsa.js";`,
          "",
          `const { publicKey, secretKey } = ${dsaImport}.keygen();`,
          'const msg = new TextEncoder().encode("payload");',
          `const signature = ${dsaImport}.sign(msg, secretKey);`,
          `const verified = ${dsaImport}.verify(signature, msg, publicKey);`,
        ].join("\n");
  }

  const beforeLines = params.code.trim().split(/\r?\n/).map((l) => `- ${l}`);
  const afterLines = afterSnippet.split(/\r?\n/).map((l) => `+ ${l}`);
  const unifiedDiff = [
    `--- a/legacy.${lang || "ts"}`,
    `+++ b/pqc_migrated.${lang || "ts"}`,
    `@@ -1,${beforeLines.length} +1,${afterLines.length} @@`,
    ...beforeLines,
    ...afterLines,
  ].join("\n");

  return {
    language: lang || "typescript",
    detectedAlgorithm: identified.canonicalName,
    targetAlgorithm,
    targetLibrary,
    beforeSnippet: params.code.trim(),
    afterSnippet,
    unifiedDiff,
    installCommand,
    verificationChecklist: [
      `Verify keypair generation and round-trip ${isKem ? "encapsulate/decapsulate" : "sign/verify"} in unit tests.`,
      "Add negative tamper test confirming 1-byte mutation fails closed.",
      "Validate payload/header size budgets for larger PQC keys and signatures/ciphertexts.",
      "Tag newly issued envelopes with explicit algorithm & key-version identifiers.",
    ],
    rollbackPlan:
      "Maintain dual-verify (classical + PQC) behind a versioned feature flag during rollout so traffic can safely fall back to classical verification if a downstream consumer lacks PQC support.",
    timestamp: new Date().toISOString(),
  };
}
