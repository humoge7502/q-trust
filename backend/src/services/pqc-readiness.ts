import { identifyAlgorithm, type IdentifiedAlgorithm } from "./crypto-identifier.js";

/**
 * Stage 1 — Post-Quantum Readiness Scoring & Migration Risk Analysis Engine.
 *
 * Implements:
 *  - Deterministic 0–100 Post-Quantum Readiness Score & letter grade
 *  - Mosca's Theorem / Harvest-Now-Decrypt-Later (HNDL) urgency calculation
 *    (X = data shelf life, Y = migration duration, Z = CRQC horizon)
 *  - Compliance gap evaluation (NIST IR 8547, CNSA 2.0, DORA, NIST SP 800-131A)
 *  - Wave-based Migration Risk Analysis (Wave 1 Immediate, Wave 2 Hybrid, Wave 3 Full PQC)
 */

export interface AssetRiskInput {
  id?: string;
  name: string;
  algorithm: string;
  keySize?: number | null;
  criticality?: "Critical" | "High" | "Medium" | "Low" | "Info" | string;
  direct?: boolean;
  internetFacing?: boolean;
  dataShelfLifeYears?: number;
  estimatedMigrationDays?: number;
  location?: string;
}

export interface ComplianceFrameworkStatus {
  framework: "NIST_IR_8547" | "CNSA_2_0" | "NIST_SP_800_131A" | "EU_DORA";
  status: "compliant" | "at_risk" | "non_compliant";
  passingAssets: number;
  failingAssets: number;
  deadlineYear: number;
  note: string;
}

export interface MigrationRiskItem {
  assetId: string;
  name: string;
  location: string;
  identified: IdentifiedAlgorithm;
  riskScore: number; // 0..100 (higher = worse risk)
  hndlUrgency: "critical" | "high" | "moderate" | "low";
  moscaBreach: boolean;
  moscaMarginYears: number;
  wave: 1 | 2 | 3;
  estimatedEffortDays: number;
  recommendedAction: string;
}

export interface ReadinessAndRiskReport {
  readinessScore: number; // 0..100 (higher = more quantum-ready)
  grade: "A+" | "A" | "B" | "C" | "D" | "F";
  crqcHorizonYears: number;
  hndlExposureIndex: number; // 0..100
  totalAssets: number;
  quantumReadyAssets: number;
  quantumVulnerableAssets: number;
  brokenClassicalAssets: number;
  estimatedTotalEffortDays: number;
  compliance: ComplianceFrameworkStatus[];
  waves: {
    wave1Immediate: MigrationRiskItem[];
    wave2Hybrid: MigrationRiskItem[];
    wave3FullPqc: MigrationRiskItem[];
  };
  riskItems: MigrationRiskItem[];
  timestamp: string;
}

const CRITICALITY_MULTIPLIER: Record<string, number> = {
  critical: 1.35,
  high: 1.15,
  medium: 1.0,
  low: 0.75,
  info: 0.4,
};

function letterGrade(score: number): ReadinessAndRiskReport["grade"] {
  if (score >= 95) return "A+";
  if (score >= 85) return "A";
  if (score >= 72) return "B";
  if (score >= 58) return "C";
  if (score >= 40) return "D";
  return "F";
}

function defaultEffortDays(identified: IdentifiedAlgorithm, direct: boolean): number {
  const base =
    identified.quantumCategory === "broken-classical"
      ? 3
      : identified.quantumCategory === "shor-broken"
        ? 8
        : identified.quantumCategory === "grover-weakened"
          ? 2
          : 0;
  return direct ? base : Math.ceil(base * 1.4);
}

/**
 * Compute Post-Quantum Readiness Score and full Migration Risk Analysis.
 */
export function evaluatePostQuantumReadiness(params: {
  assets: AssetRiskInput[];
  crqcHorizonYears?: number;
  defaultDataShelfLifeYears?: number;
}): ReadinessAndRiskReport {
  const crqcHorizonYears = Math.max(1, Math.min(30, params.crqcHorizonYears ?? 8));
  const defaultShelfLife = Math.max(0, Math.min(50, params.defaultDataShelfLifeYears ?? 7));

  const riskItems: MigrationRiskItem[] = [];
  let readinessWeightedSum = 0;
  let weightTotal = 0;
  let quantumReadyAssets = 0;
  let quantumVulnerableAssets = 0;
  let brokenClassicalAssets = 0;
  let hndlSum = 0;

  let nist131aPass = 0;
  let cnsa2Pass = 0;
  let nist8547Pass = 0;

  for (let i = 0; i < params.assets.length; i++) {
    const asset = params.assets[i];
    const identified = identifyAlgorithm(asset.algorithm, asset.keySize);
    const critKey = (asset.criticality ?? "medium").toLowerCase();
    const critMult = CRITICALITY_MULTIPLIER[critKey] ?? 1.0;
    const direct = asset.direct ?? true;
    const internetFacing = asset.internetFacing ?? false;
    const shelfLife = asset.dataShelfLifeYears ?? defaultShelfLife;
    const effortDays =
      asset.estimatedMigrationDays ?? defaultEffortDays(identified, direct);
    const migrationYears = Math.max(0.1, effortDays / 220); // ~220 working days/yr

    // Per-asset readiness credit (0..100)
    let assetReadiness = 100;
    let baseRisk = 5;
    if (identified.quantumCategory === "broken-classical") {
      assetReadiness = 0;
      baseRisk = 92;
      brokenClassicalAssets += 1;
      quantumVulnerableAssets += 1;
    } else if (identified.quantumCategory === "shor-broken") {
      assetReadiness = 20;
      baseRisk = identified.primitive === "asymmetric_kem_or_kex" ? 82 : 70;
      quantumVulnerableAssets += 1;
    } else if (identified.quantumCategory === "grover-weakened") {
      assetReadiness = 68;
      baseRisk = 35;
      quantumVulnerableAssets += 1;
    } else if (identified.quantumCategory === "grover-safe") {
      assetReadiness = 92;
      baseRisk = 10;
      quantumReadyAssets += 1;
    } else if (identified.quantumCategory === "pqc-standard") {
      assetReadiness = 100;
      baseRisk = 5;
      quantumReadyAssets += 1;
    } else {
      assetReadiness = 50;
      baseRisk = 45;
    }

    // Mosca's theorem: X (shelf life) + Y (migration time) > Z (CRQC horizon)
    const moscaMarginYears = Math.round((crqcHorizonYears - (shelfLife + migrationYears)) * 10) / 10;
    const moscaBreach =
      identified.quantumVulnerable && moscaMarginYears < 0;

    // Combine base risk, criticality, internet exposure, transitive penalty, Mosca breach
    let riskScore = baseRisk * critMult;
    if (internetFacing && identified.quantumVulnerable) riskScore += 12;
    if (!direct && identified.quantumVulnerable) riskScore += 6;
    if (moscaBreach) riskScore += 10;
    riskScore = Math.max(0, Math.min(100, Math.round(riskScore)));

    const hndlUrgency: MigrationRiskItem["hndlUrgency"] =
      identified.quantumCategory === "broken-classical" || (moscaBreach && riskScore >= 80)
        ? "critical"
        : riskScore >= 65
          ? "high"
          : riskScore >= 35
            ? "moderate"
            : "low";

    const wave: 1 | 2 | 3 =
      identified.quantumCategory === "broken-classical" || hndlUrgency === "critical"
        ? 1
        : identified.quantumCategory === "shor-broken"
          ? 2
          : 3;

    if (identified.nist800131aCompliant) nist131aPass += 1;
    if (identified.cnsa2Compliant) cnsa2Pass += 1;
    if (!identified.quantumVulnerable) nist8547Pass += 1;

    readinessWeightedSum += assetReadiness * critMult;
    weightTotal += critMult;
    hndlSum += identified.quantumVulnerable ? riskScore : 0;

    riskItems.push({
      assetId: asset.id ?? `asset-${i + 1}`,
      name: asset.name,
      location: asset.location ?? "unspecified",
      identified,
      riskScore,
      hndlUrgency,
      moscaBreach,
      moscaMarginYears,
      wave,
      estimatedEffortDays: effortDays,
      recommendedAction: identified.recommendedTarget,
    });
  }

  riskItems.sort((a, b) => b.riskScore - a.riskScore);

  const totalAssets = params.assets.length;
  const readinessScore =
    totalAssets === 0 ? 100 : Math.round(readinessWeightedSum / Math.max(weightTotal, 1));
  const hndlExposureIndex =
    totalAssets === 0 ? 0 : Math.round(hndlSum / totalAssets);
  const estimatedTotalEffortDays = riskItems.reduce((s, r) => s + r.estimatedEffortDays, 0);

  const mkStatus = (pass: number): ComplianceFrameworkStatus["status"] => {
    if (totalAssets === 0 || pass === totalAssets) return "compliant";
    return pass / totalAssets >= 0.7 ? "at_risk" : "non_compliant";
  };

  const compliance: ComplianceFrameworkStatus[] = [
    {
      framework: "NIST_SP_800_131A",
      status: mkStatus(nist131aPass),
      passingAssets: nist131aPass,
      failingAssets: totalAssets - nist131aPass,
      deadlineYear: 2026,
      note: "Disallows MD5, SHA-1 signatures, DES/3DES, RC4, RSA < 2048, and AES-ECB.",
    },
    {
      framework: "NIST_IR_8547",
      status: mkStatus(nist8547Pass),
      passingAssets: nist8547Pass,
      failingAssets: totalAssets - nist8547Pass,
      deadlineYear: 2030,
      note: "Deprecates classical RSA/ECDSA/ECDH/EdDSA by 2030 and disallows by 2035.",
    },
    {
      framework: "CNSA_2_0",
      status: mkStatus(cnsa2Pass),
      passingAssets: cnsa2Pass,
      failingAssets: totalAssets - cnsa2Pass,
      deadlineYear: 2030,
      note: "Requires ML-KEM-1024, ML-DSA-87, AES-256, and SHA-384/512 for NSS/regulated estates.",
    },
    {
      framework: "EU_DORA",
      status: brokenClassicalAssets === 0 && readinessScore >= 70 ? "compliant" : brokenClassicalAssets > 0 ? "non_compliant" : "at_risk",
      passingAssets: totalAssets - brokenClassicalAssets,
      failingAssets: brokenClassicalAssets,
      deadlineYear: 2027,
      note: "Requires cryptographic inventory, modern key lengths, and documented PQC transition governance.",
    },
  ];

  return {
    readinessScore,
    grade: letterGrade(readinessScore),
    crqcHorizonYears,
    hndlExposureIndex,
    totalAssets,
    quantumReadyAssets,
    quantumVulnerableAssets,
    brokenClassicalAssets,
    estimatedTotalEffortDays,
    compliance,
    waves: {
      wave1Immediate: riskItems.filter((r) => r.wave === 1),
      wave2Hybrid: riskItems.filter((r) => r.wave === 2),
      wave3FullPqc: riskItems.filter((r) => r.wave === 3),
    },
    riskItems,
    timestamp: new Date().toISOString(),
  };
}
