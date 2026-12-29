import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { mergeOpenApi } from "./openapi-merge.mjs";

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

const { yaml, added, removed } = mergeOpenApi(existing, liveSpec);
if (process.argv.includes("--check")) {
  if (yaml !== existing) {
    console.error(
      `openapi.yaml is out of date. Added: ${added.length}, removed: ${removed.length}. ` +
        "Run npm run openapi:generate.",
    );
    process.exitCode = 1;
  } else {
    console.log("openapi.yaml matches the live Fastify route table.");
  }
} else {
  fs.writeFileSync(openapiPath, yaml, "utf8");
  console.log(`Updated openapi.yaml: added ${added.length}, removed ${removed.length} operations.`);
}
