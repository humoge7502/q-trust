/**
 * Quantum Migration AI Advisor & Remediation Explainer.
 *
 * Explains WHY assets rank in a specific migration order (combining
 * HNDL exposure, Shor/Grover risk, and dependency graph ordering) and produces
 * developer-ready remediation patches targeting NIST FIPS 203/204/205.
 *
 * When ADAPTION_API_KEY (+ optional ADAPTION_BASE_URL / ADAPTION_MODEL) is
 * configured, enriches findings through an Adaption-hosted model endpoint and
 * gracefully falls back to the deterministic NIST/CNSA ruleset if offline.
 */
import { runPlanObjectiveEmbeddedCompute } from "./pqc-compute.js";

export interface AdvisorFindingInput {
  asset_id?: string;
  file?: string;
  algorithm: string;
  criticality?: string;
  pqc_ready?: boolean;
  line?: number;
}

export interface FindingRemediation {
  rank: number;
  asset_id: string;
  algorithm: string;
  target_pqc: string;
  priority_rationale: string;
  why_first: string;
  developer_steps: string[];
  code_example: string;
  verification_step: string;
}

export interface MigrationAdviceResponse {
  provider: "adaption-ai" | "deterministic-fallback";
  model: string;
  generated_at: string;
  executive_summary: string;
  plan_mode: string;
  remediations: FindingRemediation[];
  /** QT-44: explicit data-egress disclosure for the optional LLM enrichment. */
  data_egress: {
    third_party_llm: boolean;
    provider: "adaption-ai" | null;
    note: string;
  };
}

interface RuleRecipe {
  target: string;
  rationale: string;
  steps: string[];
  snippet: string;
  verify: string;
}

function recipeForAlgorithm(algorithm: string): RuleRecipe {
  const up = algorithm.toUpperCase();
  if (up.includes("ECDSA") || up.includes("SECP256") || up.includes("ECRECOVER") || up.includes("ED25519")) {
    return {
      target: "ML-DSA-65 (NIST FIPS 204) + SLH-DSA backup",
      rationale:
        "Elliptic-curve signatures (secp256k1/P-256/Ed25519) fall to Shor's algorithm in polynomial time once a CRQC exists, allowing key extraction from exposed public keys.",
      steps: [
        "Decouple application/bridge/attestation signatures from secp256k1 where verification can run in relayers or off-chain verifiers.",
        "Wrap attested evidence & cross-chain envelopes with ML-DSA-65 signatures paired with SHA-256 content commitments.",
        "Keep classical L1/L2 EVM wallet compatibility behind a dual-signature / AA migration window until protocol-level PQ precompiles land.",
      ],
      snippet:
        "import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';\nconst sig = ml_dsa65.sign(payloadBytes, issuerSecretKey);\nconst ok = ml_dsa65.verify(sig, payloadBytes, issuerPublicKey);",
      verify: "Verify ML-DSA-65 envelope verification and record transition proof in MigrationRegistry.",
    };
  }
  if (up.includes("RSA") || up.includes("ECDH") || up.includes("DIFFIE") || up.includes("X25519") || up === "DH") {
    return {
      target: "ML-KEM-768 (NIST FIPS 203, hybrid X25519MLKEM768 for TLS 1.3)",
      rationale:
        "Key-exchange and encryption payloads captured today can be stored and decrypted later ('Harvest Now, Decrypt Later').",
      steps: [
        "Inventory every TLS terminator, KMS envelope, and RPC/service tunnel terminating RSA/ECDH key transport.",
        "Enable hybrid key establishment (X25519MLKEM768 / ML-KEM-768 + AES-256-GCM) so both classical and PQ guarantees hold.",
        "Rotate long-lived transport certificates and anchor CBOM hashes before committing the new deployment.",
      ],
      snippet:
        "import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';\nconst { cipherText, sharedSecret } = ml_kem768.encapsulate(peerPublicKey);\nconst recovered = ml_kem768.decapsulate(cipherText, localSecretKey);",
      verify: "Run TLS cipher probe + test ML-KEM-768 decapsulation round-trip against tampered ciphertext.",
    };
  }
  if (up.includes("MD5") || up.includes("SHA-1") || up.includes("SHA1") || up.includes("DES") || up.includes("RC4")) {
    return {
      target: "SHA-384 / SHA3-256 (integrity) & AES-256-GCM (symmetric)",
      rationale:
        "Classically broken primitives are already exploitable today without a quantum computer and accelerate failure rates under Grover.",
      steps: [
        "Remove MD5/SHA-1/3DES/RC4 call sites immediately — these are active classical security defects, not future quantum risks.",
        "Upgrade hashes to SHA-256 / SHA-384 and symmetric ciphers to AES-256-GCM (CNSA 2.0).",
        "Re-issue affected credentials or evidence chains before downstream services verify them.",
      ],
      snippet:
        "import { createHash } from 'node:crypto';\nconst digest = createHash('sha384').update(canonicalPayload).digest('hex');",
      verify: "Re-scan target and confirm zero CRITICAL classical primitive findings remain.",
    };
  }
  if (up.includes("AES-128") || up.includes("SHA-256")) {
    return {
      target: "AES-256-GCM / SHA-384 (CNSA 2.0 quantum margin)",
      rationale:
        "128-bit symmetric keys retain ~64-bit effective search security under Grover; CNSA 2.0 standardizes on AES-256 and SHA-384+.",
      steps: [
        "Bump AES key length from 128-bit to 256-bit in KMS policies and cipher configurations.",
        "Where non-urgent, schedule in Wave 3 after Shor-vulnerable public-key primitives are resolved.",
      ],
      snippet: "const cipher = createCipheriv('aes-256-gcm', key32Bytes, iv12Bytes);",
      verify: "Validate NIST/CNSA compliance score reaches 100% after key-length upgrade.",
    };
  }
  return {
    target: "Verify NIST FIPS 203/204/205 & CNSA 2.0 compliance",
    rationale: "Asset was flagged during cryptographic inventory for manual policy confirmation.",
    steps: [
      "Inspect exact usage site and classify whether it provides confidentiality (use ML-KEM-768) or authenticity (use ML-DSA-65).",
      "Commit signed CBOM metadata to Q-Trust Evidence Ledger.",
    ],
    snippet: "npx qtrust scan --emit-passport > quantum-passport.json",
    verify: "Inspect CBOM entry in /passport and /v public verifier.",
  };
}

async function queryAdaptionModel(
  findings: FindingRemediation[],
  executiveSummary: string,
): Promise<{ summary?: string; model: string } | null> {
  const apiKey = process.env.ADAPTION_API_KEY?.trim();
  if (!apiKey) return null;

  const baseUrl = (process.env.ADAPTION_BASE_URL ?? "https://api.adaption.ai/v1").replace(/\/$/, "");
  const model = process.env.ADAPTION_MODEL ?? "adaption-pqc-advisor";
  try {
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 400,
        messages: [
          {
            role: "system",
            content:
              "You are Q-Trust's Adaption PQC Advisor. Summarize the migration sequencing decision cleanly in 3 sentences without inventing unsupported claims.",
          },
          {
            role: "user",
            content: JSON.stringify({
              baseline_summary: executiveSummary,
              ordered_findings: findings.slice(0, 6).map((f) => ({
                rank: f.rank,
                asset: f.asset_id,
                algorithm: f.algorithm,
                target_pqc: f.target_pqc,
                why_first: f.why_first,
              })),
            }),
          },
        ],
      }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      model?: string;
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content?.trim();
    if (!text) return null;
    return { summary: text, model: data.model ?? model };
  } catch {
    return null;
  }
}

/**
 * Explain migration priority order and produce concrete remediation steps for each finding.
 */
export async function generateMigrationAdvice(input: {
  assets: AdvisorFindingInput[];
  deps?: { edges?: Array<[number, number]> };
}): Promise<MigrationAdviceResponse> {
  const normalizedAssets = input.assets.slice(0, 50).map((a, idx) => ({
    asset_id: a.asset_id || (a.file ? `${a.file}:${a.line ?? idx + 1}` : `asset-${String(idx + 1).padStart(4, "0")}`),
    algorithm: a.algorithm || "UNKNOWN",
    criticality: a.criticality || "High",
    pqc_ready: a.pqc_ready === true,
  }));

  const rawPlan = (await runPlanObjectiveEmbeddedCompute({
    cbom: { assets: normalizedAssets },
    deps: input.deps,
  })) as {
    planner_mode: string;
    qrd_optimal: number;
    plans: Array<{
      strategy: string;
      total_qrd: number;
      schedule: Array<{
        rank: number;
        asset_id: string;
        algorithm: string;
        pqc_ready: boolean;
        why?: {
          qrd_share: number;
          smith_ratio: number;
          unlocks: number;
          neighbor_swap_delta_qrd: number | null;
        };
      }>;
    }>;
  };

  const optimalLane = rawPlan.plans.find((p) => p.strategy === "outcome_optimal") ?? rawPlan.plans[0];
  const doctrineLane = rawPlan.plans.find((p) => p.strategy === "doctrine_formula");
  const schedule = optimalLane?.schedule ?? [];

  const remediations: FindingRemediation[] = schedule.map((step) => {
    const recipe = recipeForAlgorithm(step.algorithm);
    const whyParts: string[] = [];
    if (step.why) {
      whyParts.push(`QRD share ${(step.why.qrd_share * 100).toFixed(1)}%`);
      whyParts.push(`Smith w/d ${step.why.smith_ratio.toFixed(2)}`);
      if (step.why.unlocks > 0) whyParts.push(`unlocks ${step.why.unlocks} dependent asset(s)`);
      if (step.why.neighbor_swap_delta_qrd !== null) {
        whyParts.push(`swap Δ ${step.why.neighbor_swap_delta_qrd >= 0 ? "+" : ""}${step.why.neighbor_swap_delta_qrd} QRD`);
      }
    }
    return {
      rank: step.rank,
      asset_id: step.asset_id,
      algorithm: step.algorithm,
      target_pqc: step.pqc_ready ? "Already PQC-capable / maintain verification" : recipe.target,
      priority_rationale: recipe.rationale,
      why_first: whyParts.join(" · ") || "Ranked by outcome-optimal Quantum-Risk-Days objective",
      developer_steps: recipe.steps,
      code_example: recipe.snippet,
      verification_step: recipe.verify,
    };
  });

  const vulnerableCount = remediations.filter((r) => !r.target_pqc.startsWith("Already")).length;
  const savedPct =
    doctrineLane && doctrineLane.total_qrd > 0
      ? Math.max(0, Math.round(((doctrineLane.total_qrd - rawPlan.qrd_optimal) / doctrineLane.total_qrd) * 100))
      : 0;
  const fallbackSummary =
    `Prioritized ${remediations.length} cryptographic assets (${vulnerableCount} requiring PQC transition) using ` +
    `${rawPlan.planner_mode}. Start with Rank #1 (${remediations[0]?.asset_id ?? "n/a"} · ${remediations[0]?.algorithm ?? "n/a"}) ` +
    `for ${rawPlan.qrd_optimal.toFixed(1)} total QRD (${savedPct}% reduction vs greedy doctrine heuristic).`;

  const adaption = await queryAdaptionModel(remediations, fallbackSummary);

  return {
    provider: adaption ? "adaption-ai" : "deterministic-fallback",
    model: adaption?.model ?? "qtrust-pqc-advisor-rules-v1",
    generated_at: new Date().toISOString(),
    executive_summary: adaption?.summary ?? fallbackSummary,
    plan_mode: rawPlan.planner_mode,
    remediations,
    // QT-44: when ADAPTION_API_KEY is configured, finding summaries (asset
    // ids, algorithms, targeted PQC picks for the top-6) are sent to the
    // Adaption-hosted endpoint. Disclose it in-band instead of burying it.
    data_egress: adaption
      ? {
          third_party_llm: true,
          provider: "adaption-ai",
          note: "Top-6 finding summaries were sent to the configured third-party LLM endpoint (ADAPTION_BASE_URL) for executive-summary enrichment.",
        }
      : {
          third_party_llm: false,
          provider: null,
          note: "No third-party LLM call was made; advice is fully deterministic in-process.",
        },
  };
}
