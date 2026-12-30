import { describe, expect, it } from "vitest";
import { parse } from "yaml";

const { checkOpenApiDrift, checkRequestSchemaContract, checkResponseSchemaContract, mergeOpenApi } =
  await import("../scripts/openapi-merge.mjs");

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

const SCHEMA_DOC = [
  "openapi: 3.0.3",
  "info:",
  "  title: Fixture API",
  '  version: "1.0.0"',
  "paths:",
  "  /v1/items:",
  "    post:",
  "      operationId: createItem",
  "      requestBody:",
  "        required: true",
  "        content:",
  "          application/json:",
  "            schema:",
  "              type: object",
  "              required: [name]",
  "              properties:",
  "                name:",
  "                  type: string",
  "                count:",
  "                  type: integer",
  "      responses:",
  '        "200":',
  "          description: ok",
  "components:",
  "  schemas:",
  "    Item:",
  "      type: object",
  "      required: [name]",
  "      properties:",
  "        name: { type: string }",
  "        count: { type: integer }",
  "",
].join("\n");

const LIVE_ITEM = {
  paths: {
    "/v1/items": {
      post: {
        operationId: "createItem",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["name"],
                properties: {
                  name: { type: "string" },
                  count: { type: "integer" },
                },
              },
            },
          },
        },
        responses: { "200": { description: "Default Response" } },
      },
    },
  },
};

describe("QT-93 request-schema contract check", () => {
  it("passes when the documented request schema matches the live shape", () => {
    const result = checkRequestSchemaContract(SCHEMA_DOC, LIVE_ITEM, {});
    expect(result).toEqual({ ok: true, drifts: [], newDrifts: [], staleBaseline: [] });
  });

  it("fails a changed live request schema (new required property) as new drift", () => {
    const live = {
      paths: {
        "/v1/items": {
          post: {
            operationId: "createItem",
            requestBody: {
              required: true,
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["name", "sku"],
                    properties: {
                      name: { type: "string" },
                      count: { type: "integer" },
                      sku: { type: "string" },
                    },
                  },
                },
              },
            },
            responses: { "200": { description: "Default Response" } },
          },
        },
      },
    };
    const result = checkRequestSchemaContract(SCHEMA_DOC, live, {});
    expect(result.ok).toBe(false);
    expect(result.newDrifts.map((drift: { operation: string }) => drift.operation)).toEqual([
      "POST /v1/items",
    ]);
  });

  it("accepts a pre-existing divergence only when pinned by baseline digest", () => {
    const live = structuredClone(LIVE_ITEM);
    live.paths["/v1/items"].post.requestBody.content["application/json"].schema.properties.count.type = "string";
    const first = checkRequestSchemaContract(SCHEMA_DOC, live, {});
    expect(first.ok).toBe(false);
    const digest = first.drifts[0].digest;
    const pinned = checkRequestSchemaContract(SCHEMA_DOC, live, {
      "POST /v1/items": digest,
    });
    expect(pinned.ok).toBe(true);
    const stale = checkRequestSchemaContract(SCHEMA_DOC, live, {
      "POST /v1/items": digest,
      "POST /v1/gone": "0000000000000000",
    });
    expect(stale.ok).toBe(false);
    expect(stale.staleBaseline).toEqual(["POST /v1/gone"]);
  });

  it("resolves documented $ref request schemas against components", () => {
    const refDoc = SCHEMA_DOC.replace(
      [
        "            schema:",
        "              type: object",
        "              required: [name]",
        "              properties:",
        "                name:",
        "                  type: string",
        "                count:",
        "                  type: integer",
      ].join("\n"),
      "            schema: { $ref: '#/components/schemas/Item' }",
    );
    const result = checkRequestSchemaContract(refDoc, LIVE_ITEM, {});
    expect(result.ok).toBe(true);
  });

  it("fails when a live JSON request body is undocumented", () => {
    const noBodyDoc = document(
      ["  /v1/items:", "    post:", "      operationId: createItem", "      responses:", '        "200":', "          description: ok"].join(
        "\n",
      ),
    );
    const result = checkRequestSchemaContract(noBodyDoc, LIVE_ITEM, {});
    expect(result.ok).toBe(false);
    expect(result.drifts[0].operation).toBe("POST /v1/items");
  });
});

const RESPONSE_SCHEMA_DOC = [
  "openapi: 3.0.3",
  "info:",
  "  title: Fixture API",
  '  version: "1.0.0"',
  "paths:",
  "  /v1/items:",
  "    post:",
  "      operationId: createItem",
  "      responses:",
  '        "200":',
  "          description: ok",
  "          content:",
  "            application/json:",
  "              schema:",
  "                $ref: '#/components/schemas/Item'",
  "components:",
  "  schemas:",
  "    Item:",
  "      type: object",
  "      required: [name]",
  "      properties:",
  "        name: { type: string }",
  "        count: { type: integer }",
  "",
].join("\n");

const RESPONSE_LIVE_ITEM = {
  paths: {
    "/v1/items": {
      post: {
        operationId: "createItem",
        responses: {
          "200": {
            description: "Default Response",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["name"],
                  properties: {
                    name: { type: "string" },
                    count: { type: "integer" },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
};

describe("QT-93 response-schema contract check", () => {
  it("passes when a documented $ref response schema matches the live shape", () => {
    const result = checkResponseSchemaContract(RESPONSE_SCHEMA_DOC, RESPONSE_LIVE_ITEM, {});
    expect(result).toEqual({ ok: true, drifts: [], newDrifts: [], staleBaseline: [] });
  });

  it("fails a changed live response schema with the same path and operationId", () => {
    const live = structuredClone(RESPONSE_LIVE_ITEM);
    live.paths["/v1/items"].post.responses["200"].content["application/json"].schema.properties.count.type =
      "string";
    const result = checkResponseSchemaContract(RESPONSE_SCHEMA_DOC, live, {});
    expect(result.ok).toBe(false);
    expect(result.newDrifts).toEqual([
      expect.objectContaining({ operation: "POST /v1/items 200" }),
    ]);
  });

  it("pins pre-existing response drift by digest and rejects stale entries", () => {
    const live = structuredClone(RESPONSE_LIVE_ITEM);
    live.paths["/v1/items"].post.responses["200"].content["application/json"].schema.properties.count.type =
      "string";
    const first = checkResponseSchemaContract(RESPONSE_SCHEMA_DOC, live, {});
    const digest = first.drifts[0].digest;
    const pinned = checkResponseSchemaContract(RESPONSE_SCHEMA_DOC, live, {
      "POST /v1/items 200": digest,
    });
    expect(pinned.ok).toBe(true);
    const stale = checkResponseSchemaContract(RESPONSE_SCHEMA_DOC, live, {
      "POST /v1/items 200": digest,
      "POST /v1/gone 200": "0000000000000000",
    });
    expect(stale.ok).toBe(false);
    expect(stale.staleBaseline).toEqual(["POST /v1/gone 200"]);
  });

  it("fails when a live JSON response schema is undocumented", () => {
    const doc = document(
      [
        "  /v1/items:",
        "    post:",
        "      operationId: createItem",
        "      responses:",
        '        "200":',
        "          description: ok",
      ].join("\n"),
    );
    const result = checkResponseSchemaContract(doc, RESPONSE_LIVE_ITEM, {});
    expect(result.ok).toBe(false);
    expect(result.drifts[0].operation).toBe("POST /v1/items 200");
  });
});
