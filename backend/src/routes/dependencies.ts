import type { FastifyInstance } from "fastify";
import { requireApiKey } from "../middleware/auth.js";
import { requireScope } from "../middleware/scopes.js";
import { enforceUsageQuota } from "../middleware/metering.js";
import { appendScanHistory, hashScanTarget } from "../services/scan-history-store.js";
import {
  discoverDependencies,
  MAX_DEPENDENCY_BUNDLE_BYTES,
  MAX_DEPENDENCY_FILES,
  MAX_SINGLE_MANIFEST_BYTES,
  SUPPORTED_MANIFEST_SPECS,
  type ManifestInput,
} from "../services/dependency-discovery.js";
import {
  DependencyScanRequestSchema,
  DependencyScanResponseSchema,
  SupportedEcosystemsResponseSchema,
} from "../schemas/dependencies.js";
import { ErrorResponseSchema } from "../schemas/index.js";
import { trackAnalytics } from "../services/analytics.js";

/**
 * Dependency discovery routes (Stage 1 â€” Core Cybersecurity Engine).
 *
 * - POST /v1/scan/dependencies            (requireApiKey, 30 req/min)
 * - GET  /v1/scan/dependencies/ecosystems (public metadata)
 */
export async function registerDependencyRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/scan/dependencies/ecosystems", {
    schema: {
      tags: ["scanner"],
      summary: "List supported dependency manifest ecosystems and payload limits",
      response: {
        200: SupportedEcosystemsResponseSchema,
      },
    },
  }, async () => ({
    ecosystems: SUPPORTED_MANIFEST_SPECS.map((spec) => ({
      ecosystem: spec.ecosystem,
      files: [...spec.files],
      transitiveSupport: spec.transitiveSupport,
    })),
    limits: {
      maxFiles: MAX_DEPENDENCY_FILES,
      maxSingleFileBytes: MAX_SINGLE_MANIFEST_BYTES,
      maxTotalBytes: MAX_DEPENDENCY_BUNDLE_BYTES,
    },
  }));

  app.post("/v1/scan/dependencies", {
    preHandler: [requireApiKey, requireScope("scan:write"), enforceUsageQuota("scans")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: {
      tags: ["scanner"],
      summary: "Discover cryptographic dependencies and generate a CycloneDX 1.6 CBOM from manifest/lockfile payloads",
      body: DependencyScanRequestSchema,
      response: {
        200: DependencyScanResponseSchema,
        400: ErrorResponseSchema,
        413: ErrorResponseSchema,
      },
    },
  }, async (request, reply) => {
    const { files, projectName } = request.body as {
      files: ManifestInput[];
      projectName?: string;
    };

    let totalBytes = 0;
    for (const file of files) {
      const size = Buffer.byteLength(file.content, "utf8");
      if (size > MAX_SINGLE_MANIFEST_BYTES) {
        reply.code(413);
        return { error: `Manifest '${file.filename}' exceeds ${MAX_SINGLE_MANIFEST_BYTES} byte limit` };
      }
      totalBytes += size;
    }
    if (totalBytes > MAX_DEPENDENCY_BUNDLE_BYTES) {
      reply.code(413);
      return { error: `Total manifest payload exceeds ${MAX_DEPENDENCY_BUNDLE_BYTES} byte limit` };
    }

    const startedAt = Date.now();
    let result;
    try {
      result = discoverDependencies({ files, projectName });
    } catch (err) {
      reply.code(400);
      return { error: (err as Error).message };
    }

    trackAnalytics(request.log, "dependency_scan_completed", {
      ecosystems_count: Object.keys(result.summary.byEcosystem ?? {}).length,
      crypto_dep_count: result.summary.cryptographicDependencies,
      quantum_vulnerable_count: result.summary.quantumVulnerableCount,
      duration_ms: Date.now() - startedAt,
    });

    try {
      await appendScanHistory({
        targetHash: hashScanTarget(result.target),
        type: "dependencies",
        timestamp: result.timestamp,
        count: result.findings.length,
      });
    } catch (err) {
      request.log.warn({ err }, "dependency scan history append failed");
    }

    return result;
  });
}

