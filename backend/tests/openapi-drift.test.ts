import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

process.env.NODE_ENV ??= "test";
process.env.QTRUST_SERVERLESS ??= "1";
process.env.QTRUST_STANDALONE ??= "0";
process.env.QTRUST_RATE_LIMIT_MAX ??= "0";
process.env.QTRUST_TENANT_PERSISTENCE ??= "0";

const { buildServer } = await import("../src/server.js");
const { mergeOpenApi } = await import("../scripts/openapi-merge.mjs");

const openapiPath = fileURLToPath(new URL("../openapi.yaml", import.meta.url));
let server: Awaited<ReturnType<typeof buildServer>>;
let liveSpec: Parameters<typeof mergeOpenApi>[1];

beforeAll(async () => {
  server = await buildServer();
  await server.ready();
  liveSpec = server.swagger() as Parameters<typeof mergeOpenApi>[1];
});

afterAll(async () => {
  await server.close();
});

describe("QT-93 generated OpenAPI drift", () => {
  it("openapi.yaml exactly matches the live registered route table", () => {
    const existing = readFileSync(openapiPath, "utf8");
    const { yaml, added, removed } = mergeOpenApi(existing, liveSpec);
    expect(added).toEqual([]);
    expect(removed).toEqual([]);
    expect(yaml).toBe(existing);
  });

  it("has a document for every live path and unique operationIds", () => {
    const { yaml } = mergeOpenApi("{}", liveSpec);
    expect(yaml).toContain("paths:");
    const generated = parse(yaml) as {
      paths: Record<string, Record<string, { operationId?: string }>>;
    };
    let totalOperations = 0;
    const ids: string[] = [];
    for (const operations of Object.values(generated.paths)) {
      for (const operation of Object.values(operations)) {
        totalOperations += 1;
        if (operation.operationId) ids.push(operation.operationId);
      }
    }
    expect(ids).toHaveLength(totalOperations);
    expect(new Set(ids).size).toBe(totalOperations);
  });
});
