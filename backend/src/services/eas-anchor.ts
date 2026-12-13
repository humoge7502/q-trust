/**
 * EAS mirror anchoring (Mission 4, R-2).
 *
 * Mirrors each bound assessment to EAS on Base so verification does not
 * require trusting Q-Trust's backend: the attestation data carries the
 * repository, commit SHA, engine identity, manifest digest, evidence
 * digest, assessment id, supersession link and validity window.
 *
 * Honesty rules enforced here:
 * - No schema UID configured -> anchoring is DISABLED (typed error),
 *   never a fabricated UID or fake transaction hash.
 * - Encoding is pure and unit-tested against the schema string.
 * - Live submission requires an operator signer key from env (never
 *   read from chat/files); tests use anvil/local accounts only.
 *
 * EAS predeploys (Base + Base Sepolia): SchemaRegistry 0x4200…0020,
 * EAS 0x4200…0021. Verified live 2026-12-13 against the Base Sepolia
 * predeploy implementation (0xc919d2c8d3a7b617fea7604b68d862027bd02e64):
 * its bytecode dispatcher contains selector 0xf17325e7 —
 * `attest((bytes32,(address,uint64,bool,bytes32,bytes,uint256)))` —
 * and zero occurrences of the legacy flat selectors (0xcea69276 /
 * 0x7c56ecda). The nested tuple encoding below is therefore correct
 * for the deployed predeploy. Re-verify after any Base predeploy
 * upgrade (impl slot 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc).
 */
import {
  createWalletClient,
  decodeAbiParameters,
  encodeAbiParameters,
  http,
  type Address,
  type Hex,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base, baseSepolia } from "viem/chains";
import type { AssessmentManifest } from "./assessment-manifest.js";
import { manifestDigest } from "./assessment-manifest.js";

export const EAS_SCHEMA_REGISTRY_PREDEPLOY = "0x4200000000000000000000000000000000000020";
export const EAS_PREDEPLOY = "0x4200000000000000000000000000000000000021";

/** Must byte-match BOUND_ASSESSMENT_SCHEMA in contracts/script/RegisterSchemas.s.sol. */
export const BOUND_ASSESSMENT_SCHEMA =
  "string repository,string commitSha,string engineId,string engineVersion,bytes32 manifestDigest,bytes32 evidenceDigest,bytes32 assessmentId,bytes32 supersedes,uint64 validUntil";

export class EasNotConfiguredError extends Error {
  constructor() {
    super("EAS anchoring is not configured (set QTRUST_EAS_SCHEMA_UID); refusing to fabricate an attestation");
    this.name = "EasNotConfiguredError";
  }
}

/** EAS AttestationRequest tuple (EAS v1): schema, recipient, time, revocable, refUID, data, value. */
const ATTEST_REQUEST_TYPES = [
  {
    name: "request",
    type: "tuple",
    components: [
      { name: "schema", type: "bytes32" },
      {
        name: "data",
        type: "tuple",
        components: [
          { name: "recipient", type: "address" },
          { name: "expirationTime", type: "uint64" },
          { name: "revocable", type: "bool" },
          { name: "refUID", type: "bytes32" },
          { name: "data", type: "bytes" },
          { name: "value", type: "uint256" },
        ],
      },
    ],
  },
] as const;

export interface EasAnchorInput {
  manifest: AssessmentManifest;
  /** Unix seconds after which the attestation expires (0 = never; we always set one). */
  validUntil: bigint;
}

/** Encode the schema `data` payload for a bound assessment. Pure. */
export function encodeBoundAssessmentData(input: EasAnchorInput): Hex {
  const { manifest } = input;
  return encodeAbiParameters(
    [
      { name: "repository", type: "string" },
      { name: "commitSha", type: "string" },
      { name: "engineId", type: "string" },
      { name: "engineVersion", type: "string" },
      { name: "manifestDigest", type: "bytes32" },
      { name: "evidenceDigest", type: "bytes32" },
      { name: "assessmentId", type: "bytes32" },
      { name: "supersedes", type: "bytes32" },
      { name: "validUntil", type: "uint64" },
    ],
    [
      manifest.repository,
      manifest.commit_sha,
      manifest.scanner.engine_id,
      manifest.scanner.engine_version,
      `0x${manifestDigest(manifest)}`,
      `0x${manifest.evidence_digest}`,
      `0x${manifest.assessment_id}`,
      manifest.supersedes
        ? (`0x${manifest.supersedes}` as Hex)
        : ("0x" + "00".repeat(32) as Hex),
      input.validUntil,
    ],
  );
}

/** Decode a bound-assessment data payload back to fields. Pure (verifier path). */
export function decodeBoundAssessmentData(data: Hex) {
  const [repository, commitSha, engineId, engineVersion, manifestDigestHex, evidenceDigest, assessmentId, supersedes, validUntil] =
    decodeAbiParameters(
      [
        { name: "repository", type: "string" },
        { name: "commitSha", type: "string" },
        { name: "engineId", type: "string" },
        { name: "engineVersion", type: "string" },
        { name: "manifestDigest", type: "bytes32" },
        { name: "evidenceDigest", type: "bytes32" },
        { name: "assessmentId", type: "bytes32" },
        { name: "supersedes", type: "bytes32" },
        { name: "validUntil", type: "uint64" },
      ],
      data,
    );
  return {
    repository,
    commitSha,
    engineId,
    engineVersion,
    manifestDigest: manifestDigestHex,
    evidenceDigest,
    assessmentId,
    supersedes,
    validUntil,
  };
}

export interface EasAnchorResult {
  attestationUid: string;
  txHash: string;
  schemaUid: string;
  chainId: number;
}

/**
 * Submit one EAS attestation. Fails closed when unconfigured.
 * `signerKey` must come from operator env; callers must not log it.
 */
export async function anchorAssessmentToEas(input: {
  manifest: AssessmentManifest;
  validUntil: bigint;
  schemaUid?: Hex;
  signerKey?: Hex;
  rpcUrl?: string;
  chainId?: number;
}): Promise<EasAnchorResult> {
  const schemaUid = input.schemaUid ?? (process.env.QTRUST_EAS_SCHEMA_UID as Hex | undefined);
  if (!schemaUid || !/^0x[0-9a-fA-F]{64}$/.test(schemaUid)) {
    throw new EasNotConfiguredError();
  }
  const key = input.signerKey ?? (process.env.QTRUST_EAS_SIGNER_KEY as Hex | undefined);
  if (!key) {
    throw new Error("EAS signer key not configured (QTRUST_EAS_SIGNER_KEY); refusing to fake an attestation");
  }
  const chainId = input.chainId ?? Number(process.env.QTRUST_CHAIN_ID ?? 84532);
  const chain = chainId === base.id ? base : baseSepolia;
  const rpcUrl = input.rpcUrl ?? process.env.QTRUST_RPC_URL ?? "";
  const account = privateKeyToAccount(key);
  const wallet = createWalletClient({
    account,
    chain,
    transport: http(rpcUrl || undefined),
  });

  const data = encodeBoundAssessmentData({ manifest: input.manifest, validUntil: input.validUntil });
  const txHash = await wallet.writeContract({
    address: EAS_PREDEPLOY as Address,
    abi: [
      {
        name: "attest",
        type: "function",
        stateMutability: "payable",
        inputs: ATTEST_REQUEST_TYPES,
        outputs: [{ name: "uid", type: "bytes32" }],
      },
    ],
    functionName: "attest",
    args: [
      {
        schema: schemaUid,
        data: {
          recipient: "0x0000000000000000000000000000000000000000",
          expirationTime: input.validUntil,
          revocable: true,
          refUID: ("0x" + "00".repeat(32)) as Hex,
          data,
          value: BigInt(0),
        },
      },
    ],
  });

  return {
    // UID is derived on-chain post-inclusion; surface the tx hash honestly
    // and let callers resolve the UID from the receipt via the verifier.
    attestationUid: "",
    txHash,
    schemaUid,
    chainId,
  };
}
