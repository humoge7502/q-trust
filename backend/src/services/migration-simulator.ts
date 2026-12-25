import { identifyAlgorithm } from "./crypto-identifier.js";
import {
  evaluatePostQuantumReadiness,
  type AssetRiskInput,
  type ReadinessAndRiskReport,
} from "./pqc-readiness.js";

/**
 * Deterministic Post-Quantum Migration What-If Simulator.
 *
 * Compares an organization's current cryptographic estate against a proposed
 * PQC migration profile without modifying live assets. All metrics are computed
 * deterministically from `evaluatePostQuantumReadiness` and `identifyAlgorithm`.
 */

export type SimulationProfileId =
  | "hybrid_ml_kem_768"
  | "pure_fips_203_204"
  | "cnsa_2_0_high_assurance"
  | "wave1_critical_only";

export interface SimulationProfileSpec {
  id: SimulationProfileId;
  label: string;
  description: string;
  targetKem: string;
  targetSignature: string;
  targetSymmetric: string;
  targetHash: string;
  handshakeOverheadBytes: number;
  signatureOverheadBytes: number;
  compatibilityRisk: "low" | "moderate" | "high";
  rollbackStrategy: string;
  prerequisites: string[];
}

export const SIMULATION_PROFILES: Record<SimulationProfileId, SimulationProfileSpec> = {
  hybrid_ml_kem_768: {
    id: "hybrid_ml_kem_768",
    label: "Hybrid TLS 1.3 + FIPS 203/204 (Recommended Transition)",
    description:
      "Transitions Shor-vulnerable key exchange to hybrid X25519+ML-KEM-768, signatures to ML-DSA-65, weak hashes to SHA-256, and AES-128 to AES-256-GCM.",
    targetKem: "X25519MLKEM768",
    targetSignature: "ML-DSA-65",
    targetSymmetric: "AES-256-GCM",
    targetHash: "SHA-256",
    handshakeOverheadBytes: 2272,
    signatureOverheadBytes: 3293,
    compatibilityRisk: "low",
    rollbackStrategy:
      "Feature-flag TLS group preference list (X25519MLKEM768 -> X25519 fallback) and dual-sign JWT/X.509 transition window before retiring classical verification.",
    prerequisites: [
      "OpenSSL 3.5+ / BoringSSL / Go 1.24+ TLS 1.3 hybrid key-share support",
      "Verify middleboxes and load balancers allow ClientHello > 1500 bytes (MTU fragmentation check)",
      "Dual-algorithm token/certificate verification during rollout window",
    ],
  },
  pure_fips_203_204: {
    id: "pure_fips_203_204",
    label: "Pure NIST FIPS 203 / 204 (Full PQC)",
    description:
      "Replaces all quantum-vulnerable primitives directly with standalone ML-KEM-768, ML-DSA-65, AES-256-GCM, and SHA-384.",
    targetKem: "ML-KEM-768",
    targetSignature: "ML-DSA-65",
    targetSymmetric: "AES-256-GCM",
    targetHash: "SHA-384",
    handshakeOverheadBytes: 2240,
    signatureOverheadBytes: 3293,
    compatibilityRisk: "moderate",
    rollbackStrategy:
      "Maintain parallel classical endpoint or versioned KMS key ring with instant routing cutback until all downstream clients verify FIPS 203/204 support.",
    prerequisites: [
      "All internal and external peers support standalone FIPS 203/204 without classical fallback",
      "HSM/KMS firmware updated for ML-DSA-65 hardware-backed signing",
      "Certificate chain size audit for increased ML-DSA-65 signature payloads",
    ],
  },
  cnsa_2_0_high_assurance: {
    id: "cnsa_2_0_high_assurance",
    label: "CNSA 2.0 High-Assurance (NIST Level 5)",
    description:
      "Upgrades estate to NSA CNSA 2.0 Level-5 parameters: ML-KEM-1024, ML-DSA-87, AES-256-GCM, and SHA-384.",
    targetKem: "ML-KEM-1024",
    targetSignature: "ML-DSA-87",
    targetSymmetric: "AES-256-GCM",
    targetHash: "SHA-384",
    handshakeOverheadBytes: 3136,
    signatureOverheadBytes: 4627,
    compatibilityRisk: "high",
    rollbackStrategy:
      "Blue/green deployment per service tier with pre-staged classical+Level-3 hybrid fallback certificates and automated handshake failure circuit breaker.",
    prerequisites: [
      "NIST Level-5 PQC library validation across all runtimes and hardware security modules",
      "Latency and bandwidth load testing for +4.6 KB ML-DSA-87 signatures",
      "Strict compliance mapping against CNSA 2.0 software/firmware signing timelines",
    ],
  },
  wave1_critical_only: {
    id: "wave1_critical_only",
    label: "Wave 1 Only — Immediate HNDL & Broken Classical Remediation",
    description:
      "Simulates migrating only Wave 1 assets (broken classical algorithms and Mosca HNDL breaches) while deferring Wave 2/3 assets.",
    targetKem: "X25519MLKEM768",
    targetSignature: "ML-DSA-65",
    targetSymmetric: "AES-256-GCM",
    targetHash: "SHA-256",
    handshakeOverheadBytes: 2272,
    signatureOverheadBytes: 3293,
    compatibilityRisk: "low",
    rollbackStrategy:
      "Scoped per-service rollback on Wave 1 internet-facing gateways and legacy hash callers without disturbing Wave 2/3 workloads.",
    prerequisites: [
      "Prioritize internet-facing TLS endpoints and long-shelf-life data stores",
      "Replace MD5/SHA-1/3DES/RC4 immediately before full PQC wave rollout",
    ],
  },
};

export interface SimulatedAssetTransition {
  assetId: string;
  name: string;
  location: string;
  beforeAlgorithm: string;
  afterAlgorithm: string;
  changed: boolean;
  wave: 1 | 2 | 3;
  riskBefore: number;
  riskAfter: number;
  estimatedEffortDays: number;
}

export interface MigrationSimulationResult {
  mode: "simulated_projection";
  mutatesLiveState: false;
  disclaimer: string;
  profile: SimulationProfileSpec;
  crqcHorizonYears: number;
  assumptions: string[];
  baseline: {
    status: ReadinessAndRiskReport["status"];
    readinessScore: number;
    grade: ReadinessAndRiskReport["grade"];
    hndlExposureIndex: number;
    totalAssets: number;
    quantumReadyAssets: number;
    quantumVulnerableAssets: number;
    brokenClassicalAssets: number;
    moscaBreaches: number;
  };
  projected: {
    status: ReadinessAndRiskReport["status"];
    readinessScore: number;
    grade: ReadinessAndRiskReport["grade"];
    hndlExposureIndex: number;
    totalAssets: number;
    quantumReadyAssets: number;
    quantumVulnerableAssets: number;
    brokenClassicalAssets: number;
    moscaBreaches: number;
  };
  delta: {
    readinessScoreGain: number;
    hndlExposureReduction: number;
    assetsMigratedCount: number;
    moscaBreachesResolved: number;
    estimatedEffortDays: number;
  };
  operationalImpact: {
    handshakeOverheadBytes: number;
    signatureOverheadBytes: number;
    compatibilityRisk: "low" | "moderate" | "high";
    rollbackStrategy: string;
    prerequisites: string[];
  };
  assetTransitions: SimulatedAssetTransition[];
  simulatedAt: string;
}

function chooseReplacementAlgorithm(
  currentAlgorithm: string,
  profile: SimulationProfileSpec,
): { replacement: string; changed: boolean } {
  const id = identifyAlgorithm(currentAlgorithm);
  if (id.quantumCategory === "pqc-standard" || id.quantumCategory === "grover-safe") {
    return { replacement: currentAlgorithm, changed: false };
  }
  if (id.primitive === "hash" || id.primitive === "mac" || id.primitive === "kdf") {
    return { replacement: profile.targetHash, changed: true };
  }
  if (id.primitive === "symmetric_cipher") {
    return { replacement: profile.targetSymmetric, changed: true };
  }
  if (id.primitive === "asymmetric_signature") {
    return { replacement: profile.targetSignature, changed: true };
  }
  if (id.primitive === "asymmetric_kem_or_kex" || id.primitive === "asymmetric_dual") {
    const lower = currentAlgorithm.toLowerCase();
    if (lower.includes("sign") || lower.includes("ecdsa") || lower.includes("dsa") || lower.includes("ed25519")) {
      return { replacement: profile.targetSignature, changed: true };
    }
    return { replacement: profile.targetKem, changed: true };
  }
  return { replacement: profile.targetKem, changed: true };
}

export function simulateMigrationScenario(params: {
  assets: AssetRiskInput[];
  profileId: SimulationProfileId;
  crqcHorizonYears?: number;
}): MigrationSimulationResult {
  const profile = SIMULATION_PROFILES[params.profileId];
  const crqcHorizonYears = Math.max(1, Math.min(30, params.crqcHorizonYears ?? 8));

  const baselineReport = evaluatePostQuantumReadiness({
    assets: params.assets,
    crqcHorizonYears,
  });

  const wave1Ids = new Set(baselineReport.waves.wave1Immediate.map((w) => w.assetId));
  const baselineByAssetId = new Map(baselineReport.riskItems.map((item) => [item.assetId, item]));

  const simulatedInputs: AssetRiskInput[] = [];
  const plannedChanges: Array<{
    assetId: string;
    name: string;
    location: string;
    beforeAlgorithm: string;
    afterAlgorithm: string;
    changed: boolean;
    wave: 1 | 2 | 3;
    riskBefore: number;
    estimatedEffortDays: number;
  }> = [];

  for (let i = 0; i < params.assets.length; i += 1) {
    const asset = params.assets[i]!;
    const assetId = asset.id ?? `asset-${i + 1}`;
    const baseItem = baselineByAssetId.get(assetId);
    const shouldMigrate =
      params.profileId !== "wave1_critical_only" || wave1Ids.has(assetId);

    const { replacement, changed } = shouldMigrate
      ? chooseReplacementAlgorithm(asset.algorithm, profile)
      : { replacement: asset.algorithm, changed: false };

    simulatedInputs.push({
      ...asset,
      id: assetId,
      algorithm: replacement,
    });

    plannedChanges.push({
      assetId,
      name: asset.name,
      location: asset.location ?? "unspecified",
      beforeAlgorithm: asset.algorithm,
      afterAlgorithm: replacement,
      changed,
      wave: baseItem?.wave ?? 3,
      riskBefore: baseItem?.riskScore ?? 0,
      estimatedEffortDays: changed ? (baseItem?.estimatedEffortDays ?? 0) : 0,
    });
  }

  const projectedReport = evaluatePostQuantumReadiness({
    assets: simulatedInputs,
    crqcHorizonYears,
  });

  const projectedByAssetId = new Map(projectedReport.riskItems.map((item) => [item.assetId, item]));

  const assetTransitions: SimulatedAssetTransition[] = plannedChanges.map((item) => ({
    assetId: item.assetId,
    name: item.name,
    location: item.location,
    beforeAlgorithm: item.beforeAlgorithm,
    afterAlgorithm: item.afterAlgorithm,
    changed: item.changed,
    wave: item.wave,
    riskBefore: item.riskBefore,
    riskAfter: projectedByAssetId.get(item.assetId)?.riskScore ?? 0,
    estimatedEffortDays: item.estimatedEffortDays,
  }));

  const baselineMosca = baselineReport.riskItems.filter((i) => i.moscaBreach).length;
  const projectedMosca = projectedReport.riskItems.filter((i) => i.moscaBreach).length;
  const assetsMigratedCount = assetTransitions.filter((t) => t.changed).length;
  const estimatedEffortDays = assetTransitions.reduce((acc, t) => acc + t.estimatedEffortDays, 0);

  return {
    mode: "simulated_projection",
    mutatesLiveState: false,
    disclaimer:
      "Simulated projection computed deterministically from current project inventory. Live assets and compliance records are not modified. Overhead figures reflect NIST FIPS 203/204 parameter sizes; actual runtime latency and engineering effort depend on service architecture.",
    profile,
    crqcHorizonYears,
    assumptions: [
      `CRQC threat horizon modeled at ${crqcHorizonYears} years (Mosca X + Y > Z evaluated on confidentiality primitives).`,
      `Target replacements: KEM=${profile.targetKem}, Signature=${profile.targetSignature}, Symmetric=${profile.targetSymmetric}, Hash=${profile.targetHash}.`,
      params.profileId === "wave1_critical_only"
        ? "Scope limited to Wave 1 assets (broken classical primitives and Mosca HNDL breaches); Wave 2/3 assets remain unchanged."
        : "Scope covers all non-quantum-safe assets in the selected project inventory.",
      "Effort estimates use Q-Trust deterministic per-category baseline person-days (broken-classical=3d, shor-broken=8d, grover-weakened=2d).",
    ],
    baseline: {
      status: baselineReport.status,
      readinessScore: baselineReport.readinessScore,
      grade: baselineReport.grade,
      hndlExposureIndex: baselineReport.hndlExposureIndex,
      totalAssets: baselineReport.totalAssets,
      quantumReadyAssets: baselineReport.quantumReadyAssets,
      quantumVulnerableAssets: baselineReport.quantumVulnerableAssets,
      brokenClassicalAssets: baselineReport.brokenClassicalAssets,
      moscaBreaches: baselineMosca,
    },
    projected: {
      status: projectedReport.status,
      readinessScore: projectedReport.readinessScore,
      grade: projectedReport.grade,
      hndlExposureIndex: projectedReport.hndlExposureIndex,
      totalAssets: projectedReport.totalAssets,
      quantumReadyAssets: projectedReport.quantumReadyAssets,
      quantumVulnerableAssets: projectedReport.quantumVulnerableAssets,
      brokenClassicalAssets: projectedReport.brokenClassicalAssets,
      moscaBreaches: projectedMosca,
    },
    delta: {
      readinessScoreGain: projectedReport.readinessScore - baselineReport.readinessScore,
      hndlExposureReduction: baselineReport.hndlExposureIndex - projectedReport.hndlExposureIndex,
      assetsMigratedCount,
      moscaBreachesResolved: Math.max(0, baselineMosca - projectedMosca),
      estimatedEffortDays,
    },
    operationalImpact: {
      handshakeOverheadBytes: profile.handshakeOverheadBytes,
      signatureOverheadBytes: profile.signatureOverheadBytes,
      compatibilityRisk: profile.compatibilityRisk,
      rollbackStrategy: profile.rollbackStrategy,
      prerequisites: profile.prerequisites,
    },
    assetTransitions,
    simulatedAt: new Date().toISOString(),
  };
}
