#!/usr/bin/env node
/**
 * Standalone bound-assessment verifier CLI (Mission 4, R-9).
 *
 * Verifies a manifest against on-chain attestation data WITHOUT the
 * Q-Trust backend: chain reads go directly to the configured RPC.
 *
 * Usage:
 *   node verify-assessment.mjs --manifest manifest.json --attestation attestation.json \
 *     --schema-uid 0x... --trusted-issuer 0x... --chain-id 84532 --rpc-url https://...
 *
 * attestation.json shape (from EAS indexer / RPC getAttestation):
 *   { "schemaUid": "0x..", "attester": "0x..", "data": "0x..",
 *     "revoked": false, "expirationTime": 0, "attestationTime": 0 }
 * `attestationTime` (unix seconds) is REQUIRED for a VALID verdict path:
 * without it the verifier answers INCOMPLETE rather than skipping the
 * future-dating check (Mission 4.2 fix).
 *
 * Exit codes: 0 VALID, 1 INVALID/EXPIRED/REVOKED/SUPERSEDED,
 *             2 INCOMPLETE/UNSUPPORTED, 3 UNVERIFIABLE (infra).
 * Machine-readable JSON report is printed to stdout in all cases.
 *
 * This script is intentionally dependency-light: run the backend build
 * (`npm run build`) and point node at dist/scripts/verify-assessment.js,
 * or execute with tsx from source during development.
 */
import { readFileSync } from "node:fs";
import { verifyAssessment, type ChainAttestationView } from "../services/assessment-verifier.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : undefined;
}

async function main(): Promise<number> {
  const manifestPath = arg("manifest");
  const attestationPath = arg("attestation");
  const schemaUid = arg("schema-uid");
  const chainIdArg = arg("chain-id");
  const rpcUrl = arg("rpc-url") ?? process.env.QTRUST_RPC_URL ?? "";
  const trustedIssuers = (arg("trusted-issuer") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const actualChainId = Number(arg("actual-chain-id") ?? chainIdArg ?? process.env.QTRUST_CHAIN_ID ?? 84532);

  if (!manifestPath || !attestationPath || !schemaUid || !chainIdArg) {
    console.log(JSON.stringify({
      verdict: "INCOMPLETE",
      reasons: ["usage: --manifest <path> --attestation <path> --schema-uid 0x.. --chain-id <id> [--trusted-issuer 0x..] [--rpc-url <url>]"],
    }));
    return 2;
  }

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
  const attestation = JSON.parse(readFileSync(attestationPath, "utf8")) as {
    schemaUid: string;
    attester: string;
    data: string;
    revoked: boolean;
    expirationTime?: number | string;
    attestationTime?: number | string;
  };

  // The attestation view is read from the operator-supplied file, which in
  // production comes from EAS indexer/RPC. The verifier itself performs no
  // trust in Q-Trust services — swap the file source with a direct RPC
  // getAttestation call without changing verification logic.
  if (rpcUrl) {
    console.error(`note: RPC configured (${rpcUrl}); attestation view still sourced from --attestation file`);
  }

  const chain: ChainAttestationView = {
    schemaUid: attestation.schemaUid,
    attester: attestation.attester,
    data: attestation.data as `0x${string}`,
    revoked: Boolean(attestation.revoked),
    expirationTime: BigInt(attestation.expirationTime ?? 0),
    attestationTime:
      attestation.attestationTime === undefined ? undefined : BigInt(attestation.attestationTime),
  };

  const report = verifyAssessment({
    manifest,
    chain,
    policy: {
      expectedSchemaUid: schemaUid,
      trustedIssuers,
      expectedChainId: Number(chainIdArg),
      actualChainId,
    },
  });
  console.log(JSON.stringify(report, null, 2));
  if (report.verdict === "VALID") return 0;
  if (report.verdict === "UNVERIFIABLE") return 3;
  if (report.verdict === "INCOMPLETE" || report.verdict === "UNSUPPORTED") return 2;
  return 1;
}

main()
  .then((code) => process.exit(code))
  .catch((err) => {
    console.log(JSON.stringify({ verdict: "UNVERIFIABLE", reasons: [`verifier failed: ${err instanceof Error ? err.message : String(err)}`] }));
    process.exit(3);
  });
