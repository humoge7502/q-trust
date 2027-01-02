import fs from "node:fs";
import { fileURLToPath } from "node:url";
import {
  checkOpenApiDrift,
  checkRequestSchemaContract,
  checkResponseSchemaContract,
  mergeOpenApi,
} from "./openapi-merge.mjs";

process.env.NODE_ENV ??= "test";
process.env.QTRUST_SERVERLESS ??= "1";
process.env.QTRUST_STANDALONE ??= "0";
process.env.QTRUST_RATE_LIMIT_MAX ??= "0";
process.env.QTRUST_TENANT_PERSISTENCE ??= "0";

const { buildServer } = await import("../src/server.js");

const openapiPath = fileURLToPath(new URL("../openapi.yaml", import.meta.url));
const schemaBaselinePath = fileURLToPath(
  new URL("../openapi-schema-baseline.json", import.meta.url),
);
const responseSchemaBaselinePath = fileURLToPath(
  new URL("../openapi-response-schema-baseline.json", import.meta.url),
);
const existing = fs.readFileSync(openapiPath, "utf8");
const server = await buildServer();
await server.ready();
const liveSpec = server.swagger() as Parameters<typeof mergeOpenApi>[1];
await server.close();

function readSchemaBaseline(path: string = schemaBaselinePath): Record<string, string> {
  try {
    const parsed = JSON.parse(fs.readFileSync(path, "utf8")) as {
      known?: Record<string, string>;
    };
    return parsed.known ?? {};
  } catch {
    return {};
  }
}

if (process.argv.includes("--update-schema-baseline")) {
  const contract = checkRequestSchemaContract(existing, liveSpec, {});
  const known = Object.fromEntries(
    contract.drifts.map((drift) => [drift.operation, drift.digest]),
  );
  fs.writeFileSync(
    schemaBaselinePath,
    `${JSON.stringify({ version: 1, known }, null, 2)}\n`,
    "utf8",
  );
  console.log(
    `Updated openapi-schema-baseline.json: pinned ${contract.drifts.length} pre-existing request-schema gaps.`,
  );
} else if (process.argv.includes("--update-response-baseline")) {
  const contract = checkResponseSchemaContract(existing, liveSpec, {});
  const known = Object.fromEntries(
    contract.drifts.map((drift) => [drift.operation, drift.digest]),
  );
  fs.writeFileSync(
    responseSchemaBaselinePath,
    `${JSON.stringify({ version: 1, known }, null, 2)}\n`,
    "utf8",
  );
  console.log(
    `Updated openapi-response-schema-baseline.json: pinned ${contract.drifts.length} pre-existing response-schema gaps.`,
  );
} else if (process.argv.includes("--check")) {
  const result = checkOpenApiDrift(existing, liveSpec);
  let failed = false;
  if (!result.ok) {
    console.error("openapi.yaml route table is out of date with the live Fastify routes:");
    for (const mismatch of result.unexpected) console.error(`  ${mismatch}`);
    console.error(
      "Regenerate with npm run openapi:generate after the pending schema integrations land, " +
        "or document the changed operation.",
    );
    failed = true;
  } else {
    console.log("openapi.yaml matches the live Fastify route table (route-table drift only).");
  }
  const baseline = readSchemaBaseline();
  const contract = checkRequestSchemaContract(existing, liveSpec, baseline);
  if (!contract.ok) {
    if (contract.newDrifts.length > 0) {
      console.error("openapi.yaml request-schema contract drift (new or changed):");
      for (const drift of contract.newDrifts) {
        console.error(`  ${drift.operation} (${drift.digest})`);
      }
    }
    if (contract.staleBaseline.length > 0) {
      console.error(
        "openapi-schema-baseline.json has stale entries; remove them so the ratchet can shrink:",
      );
      for (const operation of contract.staleBaseline) console.error(`  ${operation}`);
    }
    failed = true;
  } else {
    console.log(
      `openapi.yaml request-schema contract matches (baseline-pinned pre-existing gaps: ${contract.drifts.length}).`,
    );
  }
  const responseBaseline = readSchemaBaseline(responseSchemaBaselinePath);
  const responseContract = checkResponseSchemaContract(existing, liveSpec, responseBaseline);
  if (!responseContract.ok) {
    if (responseContract.newDrifts.length > 0) {
      console.error("openapi.yaml response-schema contract drift (new or changed):");
      for (const drift of responseContract.newDrifts) {
        console.error(`  ${drift.operation} (${drift.digest})`);
      }
    }
    if (responseContract.staleBaseline.length > 0) {
      console.error(
        "openapi-response-schema-baseline.json has stale entries; remove them so the ratchet can shrink:",
      );
      for (const operation of responseContract.staleBaseline) console.error(`  ${operation}`);
    }
    failed = true;
  } else {
    console.log(
      `openapi.yaml response-schema contract matches (baseline-pinned pre-existing gaps: ${responseContract.drifts.length}).`,
    );
  }
  if (failed) process.exitCode = 1;
} else {
  const { yaml, added, removed } = mergeOpenApi(existing, liveSpec);
  fs.writeFileSync(openapiPath, yaml, "utf8");
  console.log(`Updated openapi.yaml: added ${added.length}, removed ${removed.length} operations.`);
}
