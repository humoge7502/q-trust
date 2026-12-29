import { Type } from "@sinclair/typebox";
import type { FastifyInstance } from "fastify";
import { requireApiKey } from "../middleware/auth.js";
import { requireScope } from "../middleware/scopes.js";
import { enforceUsageQuota } from "../middleware/metering.js";
import {
  analyzeDependenciesForMigration,
  classifyWithCodeBert,
  generateCodeMigrationAssist,
  generateMigrationRecommendations,
} from "../services/ai-migration.js";
import { DependencyScanRequestSchema } from "../schemas/dependencies.js";
import type { ManifestInput } from "../services/dependency-discovery.js";
import { trackAnalytics } from "../services/analytics.js";

const CodeBertClassifyBody = Type.Object(
  {
    code: Type.String({ minLength: 1, maxLength: 65536 }),
    filename: Type.Optional(Type.String({ minLength: 1, maxLength: 260 })),
    language: Type.Optional(Type.String({ minLength: 1, maxLength: 40 })),
  },
  { additionalProperties: false },
);

const RecommendationsBody = Type.Object(
  {
    assets: Type.Array(
      Type.Object(
        {
          name: Type.String({ minLength: 1, maxLength: 200 }),
          algorithm: Type.String({ minLength: 1, maxLength: 128 }),
          ecosystem: Type.Optional(Type.String({ maxLength: 40 })),
          keySize: Type.Optional(Type.Union([Type.Integer({ minimum: 1, maximum: 65536 }), Type.Null()])),
          direct: Type.Optional(Type.Boolean()),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 500 },
    ),
  },
  { additionalProperties: false },
);

const CodeAssistBody = Type.Object(
  {
    code: Type.String({ minLength: 1, maxLength: 32768 }),
    language: Type.String({ minLength: 1, maxLength: 40 }),
    targetStandard: Type.Optional(
      Type.Union([
        Type.Literal("FIPS-203"),
        Type.Literal("FIPS-204"),
        Type.Literal("CNSA-2.0"),
      ]),
    ),
  },
  { additionalProperties: false },
);

/**
 * Stage 2 — AI Migration Intelligence Routes.
 *
 *  - POST /v1/ai/codebert/classify     — Live CodeBERTa v4 classification (+ honest fallback)
 *  - POST /v1/ai/dependencies/analyze  — Blast-radius & transitive supply-chain analysis
 *  - POST /v1/ai/recommendations       — Automated PQC migration recommendations
 *  - POST /v1/ai/migrate/assist        — Language-specific code-level migration patches & diffs
 */
export async function registerAiMigrationRoutes(app: FastifyInstance): Promise<void> {
  app.post("/v1/ai/codebert/classify", {
    preHandler: [requireApiKey, requireScope("scan:write"), enforceUsageQuota("ai_queries")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: {
      tags: ["ai-migration"],
      summary: "Classify source code for cryptographic usage via CodeBERTa v4",
      body: CodeBertClassifyBody,
    },
  }, async (request) => {
    const body = request.body as { code: string; filename?: string; language?: string };
    return classifyWithCodeBert(body);
  });

  app.post("/v1/ai/dependencies/analyze", {
    preHandler: [requireApiKey, requireScope("scan:write"), enforceUsageQuota("ai_queries")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: {
      tags: ["ai-migration"],
      summary: "Analyze dependency manifests for cryptographic blast radius and transitive risk",
      body: DependencyScanRequestSchema,
    },
  }, async (request) => {
    const body = request.body as { files: ManifestInput[]; projectName?: string };
    return analyzeDependenciesForMigration(body);
  });

  app.post("/v1/ai/recommendations", {
    preHandler: [requireApiKey, requireScope("scan:write"), enforceUsageQuota("ai_queries")],
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    schema: {
      tags: ["ai-migration"],
      summary: "Generate prioritized NIST FIPS 203/204/205 migration recommendations",
      body: RecommendationsBody,
    },
  }, async (request) => {
    const { assets } = request.body as {
      assets: Array<{
        name: string;
        algorithm: string;
        ecosystem?: string;
        keySize?: number | null;
        direct?: boolean;
      }>;
    };
    return {
      recommendations: generateMigrationRecommendations(assets),
      timestamp: new Date().toISOString(),
    };
  });

  app.post("/v1/ai/migrate/assist", {
    preHandler: [requireApiKey, requireScope("scan:write"), enforceUsageQuota("ai_queries")],
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    schema: {
      tags: ["ai-migration"],
      summary: "Generate language-specific before/after PQC code migration patches and unified diffs",
      body: CodeAssistBody,
    },
  }, async (request) => {
    const startedAt = Date.now();
    const body = request.body as {
      code: string;
      language: string;
      targetStandard?: "FIPS-203" | "FIPS-204" | "CNSA-2.0";
    };
    const result = generateCodeMigrationAssist(body);
    trackAnalytics(request.log, "ai_assist_requested", {
      language: result.language,
      detector_engine: "deterministic-pattern-ast",
      inference_ran: false,
      duration_ms: Date.now() - startedAt,
    });
    return result;
  });
}
