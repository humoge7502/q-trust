import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const { checkOpenApiDrift, mergeOpenApi } = await import("../scripts/openapi-merge.mjs");

const HEALTH_PATH = [
  "  /health:",
  "    get:",
  "      operationId: getHealth",
  "      responses:",
  '        "200":',
  "          description: ok",
].join("\n");

function document(paths: string): string {
  return [
    "openapi: 3.0.3",
    "info:",
    "  title: Fixture API",
    '  version: "1.0.0"',
    "paths:",
    paths,
    "",
  ].join("\n");
}

const LIVE_SPEC = {
  paths: {
    "/health": {
      get: {
        operationId: "getHealth",
        responses: { "200": { description: "ok" } },
      },
    },
  },
};

describe("QT-93 OpenAPI drift gate", () => {
  it("passes when every documented operation matches the live route table", () => {
    const result = checkOpenApiDrift(document(HEALTH_PATH), LIVE_SPEC);
    expect(result).toEqual({ ok: true, added: [], removed: [], unexpected: [] });
  });

  it("fails a deliberate mismatch: removes a documented operation", () => {
    const legacyPath = [
      "  /v1/legacy:",
      "    get:",
      "      operationId: getLegacy",
      "      responses:",
      '        "200":',
      "          description: legacy",
    ].join("\n");
    const result = checkOpenApiDrift(
      document(`${HEALTH_PATH}\n${legacyPath}`),
      LIVE_SPEC,
    );
    expect(result.ok).toBe(false);
    expect(result.removed).toEqual(["GET /v1/legacy"]);
    expect(result.unexpected).toContain("removed: GET /v1/legacy");
  });

  it("fails a deliberate mismatch: adds an undocumented live operation", () => {
    const live = {
      paths: {
        ...LIVE_SPEC.paths,
        "/v1/new": {
          post: {
            operationId: "createNew",
            responses: { "200": { description: "ok" } },
          },
        },
      },
    };
    const result = checkOpenApiDrift(document(HEALTH_PATH), live);
    expect(result.ok).toBe(false);
    expect(result.added).toEqual(["POST /v1/new"]);
    expect(result.unexpected).toContain("added: POST /v1/new");
  });

  it("fails a deliberate schema-metadata mismatch: changes a live operationId", () => {
    const live = {
      paths: {
        "/health": {
          get: {
            operationId: "renamedHealth",
            responses: { "200": { description: "ok" } },
          },
        },
      },
    };
    const result = checkOpenApiDrift(document(HEALTH_PATH), live);
    expect(result.ok).toBe(false);
    expect(result.unexpected).toContain(
      "operationId: GET /health (documented getHealth, live renamedHealth)",
    );
  });

  it("generates a path for every live operation with unique operationIds", () => {
    const live = {
      paths: {
        ...LIVE_SPEC.paths,
        "/v1/new": {
          post: { responses: { "200": { description: "ok" } } },
        },
      },
    };
    const { yaml } = mergeOpenApi("{}", live);
    const generated = parse(yaml) as {
      paths: Record<string, Record<string, { operationId?: string }>>;
    };
    const ids = Object.values(generated.paths).flatMap((operations) =>
      Object.values(operations).map((operation) => operation.operationId ?? ""),
    );
    expect(ids).toHaveLength(2);
    expect(ids.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(2);
  });
});
