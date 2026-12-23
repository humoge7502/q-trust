import { Type } from "@sinclair/typebox";
import type { FastifyInstance } from "fastify";
import { identifyAlgorithmsBatch } from "../services/crypto-identifier.js";
import { evaluatePostQuantumReadiness, type AssetRiskInput } from "../services/pqc-readiness.js";
import { trackAnalytics } from "../services/analytics.js";

const IdentifyBodySchema = Type.Object(
  {
    items: Type.Array(
      Type.Object(
        {
          algorithm: Type.String({ minLength: 1, maxLength: 128 }),
          keySize: Type.Optional(Type.Union([Type.Integer({ minimum: 1, maximum: 65536 }), Type.Null()])),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 500 },
    ),
  },
  { additionalProperties: false },
);

const ReadinessBodySchema = Type.Object(
  {
    crqcHorizonYears: Type.Optional(Type.Number({ minimum: 1, maximum: 30 })),
    defaultDataShelfLifeYears: Type.Optional(Type.Number({ minimum: 0, maximum: 50 })),
    assets: Type.Array(
      Type.Object(
        {
          id: Type.Optional(Type.String({ maxLength: 128 })),
          name: Type.String({ minLength: 1, maxLength: 200 }),
          algorithm: Type.String({ minLength: 1, maxLength: 128 }),
          keySize: Type.Optional(Type.Union([Type.Integer({ minimum: 1, maximum: 65536 }), Type.Null()])),
          criticality: Type.Optional(Type.String({ maxLength: 32 })),
          direct: Type.Optional(Type.Boolean()),
          internetFacing: Type.Optional(Type.Boolean()),
          dataShelfLifeYears: Type.Optional(Type.Number({ minimum: 0, maximum: 50 })),
          estimatedMigrationDays: Type.Optional(Type.Integer({ minimum: 0, maximum: 3650 })),
          location: Type.Optional(Type.String({ maxLength: 260 })),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 1000 },
    ),
  },
  { additionalProperties: false },
);

/**
 * Stage 1 — Core Cybersecurity Engine HTTP routes.
 *
 * Stateless compute routes (matching /v1/risk/score and /v1/compliance/evaluate):
 *  - POST /v1/engine/identify       — Cryptographic algorithm identification
 *  - POST /v1/engine/readiness      — Post-quantum readiness scoring & HNDL evaluation
 *  - POST /v1/engine/risk-analysis  — Prioritized migration risk analysis & wave planning
 */
export async function registerEngineRoutes(app: FastifyInstance): Promise<void> {
  app.post("/v1/engine/identify", {
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    schema: {
      tags: ["engine"],
      summary: "Identify and normalize cryptographic algorithms against NIST/CNSA 2.0 taxonomy",
      body: IdentifyBodySchema,
    },
  }, async (request) => {
    const { items } = request.body as { items: Array<{ algorithm: string; keySize?: number | null }> };
    return identifyAlgorithmsBatch(items);
  });

  app.post("/v1/engine/readiness", {
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    schema: {
      tags: ["engine"],
      summary: "Compute Post-Quantum Readiness Score, HNDL index, and compliance posture",
      body: ReadinessBodySchema,
    },
  }, async (request) => {
    const body = request.body as {
      assets: AssetRiskInput[];
      crqcHorizonYears?: number;
      defaultDataShelfLifeYears?: number;
    };
    const report = evaluatePostQuantumReadiness(body);
    trackAnalytics(request.log, "readiness_report_generated", {
      asset_count: body.assets.length,
      readiness_bucket: report.grade,
      horizon_years: body.crqcHorizonYears ?? null,
    });
    return report;
  });

  app.post("/v1/engine/risk-analysis", {
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    schema: {
      tags: ["engine"],
      summary: "Run Mosca-theorem migration risk analysis and generate Wave 1/2/3 remediation plan",
      body: ReadinessBodySchema,
    },
  }, async (request) => {
    const body = request.body as {
      assets: AssetRiskInput[];
      crqcHorizonYears?: number;
      defaultDataShelfLifeYears?: number;
    };
    const report = evaluatePostQuantumReadiness(body);
    return {
      readinessScore: report.readinessScore,
      grade: report.grade,
      hndlExposureIndex: report.hndlExposureIndex,
      estimatedTotalEffortDays: report.estimatedTotalEffortDays,
      waves: report.waves,
      riskItems: report.riskItems,
      timestamp: report.timestamp,
    };
  });
}
