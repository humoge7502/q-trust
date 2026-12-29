import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { checkOpenApiDrift, mergeOpenApi } from "./openapi-merge.mjs";

process.env.NODE_ENV ??= "test";
process.env.QTRUST_SERVERLESS ??= "1";
process.env.QTRUST_STANDALONE ??= "0";
process.env.QTRUST_RATE_LIMIT_MAX ??= "0";
process.env.QTRUST_TENANT_PERSISTENCE ??= "0";

const { buildServer } = await import("../src/server.js");

const openapiPath = fileURLToPath(new URL("../openapi.yaml", import.meta.url));
const existing = fs.readFileSync(openapiPath, "utf8");
const server = await buildServer();
await server.ready();
const liveSpec = server.swagger() as Parameters<typeof mergeOpenApi>[1];
await server.close();

if (process.argv.includes("--check")) {
  const result = checkOpenApiDrift(existing, liveSpec);
  if (!result.ok) {
    console.error("openapi.yaml is out of date with the live Fastify route table:");
    for (const mismatch of result.unexpected) console.error(`  ${mismatch}`);
    console.error(
      "Regenerate with npm run openapi:generate after the pending schema integrations land, " +
        "or document the changed operation.",
    );
    process.exitCode = 1;
  } else {
    console.log("openapi.yaml matches the live Fastify route table.");
  }
} else {
  const { yaml, added, removed } = mergeOpenApi(existing, liveSpec);
  fs.writeFileSync(openapiPath, yaml, "utf8");
  console.log(`Updated openapi.yaml: added ${added.length}, removed ${removed.length} operations.`);
}
