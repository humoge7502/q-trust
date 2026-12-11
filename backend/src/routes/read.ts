
import type { FastifyInstance, FastifyReply } from "fastify";
import {
  getAsset,
  verifyAsset,
  getAssetsByOrg,
  getVendorAttestations,
  getMigrationsByOrg,
  getMigrationProgress,
  getLatestAudit,
  checkProductSupport,
  getMigration,
  getOrgSummary,
} from "../services/verify.js";
import { CHAIN, isValidAddress, isValidBytes32, isZeroAddress, CONTRACTS, publicClient, PLANNER_URL, PLANNER_API_KEY, parsePagination } from "../config.js";
import { requireApiKey } from "../middleware/auth.js"; // REG-18: prevent unauthenticated compute amplification
import { fetchWithRetry } from "../services/upstream.js";
import {
  embeddedPlannerEnabled,
  planEmbedded,
  planObjectiveEmbedded,
  plannerErrorResponse,
  plannerHealth,
} from "../services/planner-embedded.js";
import { evidenceStore, verifyChain } from "../services/evidence-store.js";
import { scanHistoryStore } from "../services/scan-history-store.js";
import {
  certificationIssuerIdentity,
  certificationPolicySummary,
} from "../services/certification.js";
import {
  RevocationAnchorAbi,
  PolicyCommitmentAbi,
  SchemaRegistryAbi,
  TrustAnchorRegistryAbi,
} from "../lib/abis.js";

function validateDid(did: string, reply: FastifyReply): string | undefined {
  if (!isValidAddress(did)) {
    reply.status(400).send({ error: "Invalid DID format (expected 0x-prefixed 42-char hex address)" });
    return undefined;
  }
  return did;
}

export async function registerReadRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/assets/:id", async (request, reply) => {
    const id = (request.params as { id: string }).id;
    if (!isValidBytes32(id)) {
      return reply.status(400).send({ error: "Invalid asset ID format (expected 0x-prefixed 66-char hex)" });
    }
    const asset = await getAsset(id);
    if (!asset) return reply.status(404).send({ error: "Asset not found" });
    return asset;
  });

  app.get("/v1/assets/:id/verify", async (request, reply) => {
    try {
      return await verifyAsset((request.params as { id: string }).id);
    } catch (err) {
      request.log.warn({ err }, "asset verify failed");
      return reply.status(400).send({ error: "Verification failed — check asset ID format" });
    }
  });

  app.get("/v1/orgs/:did/summary", async (request, reply) => {
    const did = validateDid((request.params as { did: string }).did, reply);
    if (!did) return;
    try {
      return await getOrgSummary(did as `0x${string}`);
    } catch (err) {
      request.log.warn({ err }, "org summary failed");
      return reply.status(400).send({ error: "Failed to load organization summary" });
    }
  });

  app.get("/v1/orgs/:did/assets", async (request, reply) => {
    const did = validateDid((request.params as { did: string }).did, reply);
    if (!did) return;
    const pageParams = parsePagination(request.query);
    if (!pageParams) return reply.status(400).send({ error: "offset must be a non-negative integer and limit must be 1-200" });
    const page = await getAssetsByOrg(did as `0x${string}`, pageParams.offset, pageParams.limit);
    return { org: did, ...page };
  });

  app.get("/v1/orgs/:did/migrations", async (request, reply) => {
    const did = validateDid((request.params as { did: string }).did, reply);
    if (!did) return;
    const pageParams = parsePagination(request.query);
    if (!pageParams) return reply.status(400).send({ error: "offset must be a non-negative integer and limit must be 1-200" });
    const [progress, migrations, latestAudit] = await Promise.all([
      getMigrationProgress(did as `0x${string}`),
      getMigrationsByOrg(did as `0x${string}`, pageParams.offset, pageParams.limit),
      getLatestAudit(did as `0x${string}`),
    ]);
    return { org: did, progress, migrations, latest_audit: latestAudit };
  });

  app.get("/v1/orgs/:did/audit", async (request, reply) => {
    const did = validateDid((request.params as { did: string }).did, reply);
    if (!did) return;
    return getLatestAudit(did as `0x${string}`);
  });

  app.get("/v1/migrations/:id", async (request, reply) => {
    try {
      const migration = await getMigration((request.params as { id: string }).id);
      if (!migration) return reply.status(404).send({ error: "Migration not found" });
      return migration;
    } catch (err) {
      request.log.warn({ err }, "migration fetch failed");
      return reply.status(400).send({ error: "Failed to load migration" });
    }
  });

  app.get("/v1/vendors/:did/attestations", async (request, reply) => {
    const did = validateDid((request.params as { did: string }).did, reply);
    if (!did) return;
    const pageParams = parsePagination(request.query);
    if (!pageParams) return reply.status(400).send({ error: "offset must be a non-negative integer and limit must be 1-200" });
    const page = await getVendorAttestations(did as `0x${string}`, pageParams.offset, pageParams.limit);
    return { vendor: did, ...page };
  });

  app.get("/v1/products/:id/support", async (request, reply) => {
    const q = request.query as { version?: string; algorithm?: string };
    const productId = (request.params as { id: string }).id;
    if (!q.version || !q.algorithm) {
      return reply.status(400).send({ error: "version and algorithm query params required" });
    }
    return checkProductSupport(productId, q.version, q.algorithm);
  });

  app.post("/v1/plans", { preHandler: requireApiKey }, async (request, reply) => {
    const body = request.body as { cbom?: Record<string, unknown>; deadline?: string };
    if (!body.cbom || !Array.isArray((body.cbom as any).assets) || !(body.cbom as any).assets.length) {
      return reply.status(400).send({ error: "cbom.assets (non-empty array) is required" });
    }
    const payload = { cbom: body.cbom, deadline: body.deadline ?? null };

    // Hosted/serverless deployments run the ONNX planner in-process. The
    // operator tunnel and Python planner are self-hosted conveniences.
    if (!embeddedPlannerEnabled()) {
      try {
        // The planner is reached through a quick tunnel that drops connections at
        // the edge intermittently; retrying a tunnel-level failure keeps a blip
        // from surfacing as "planner unavailable" in the dashboard.
        const res = await fetchWithRetry(`${PLANNER_URL}/plan`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(PLANNER_API_KEY ? { "x-api-key": PLANNER_API_KEY } : {}),
          },
          body: JSON.stringify(payload),
        }, {
          attempts: 3,
          timeoutMs: 45_000,
          onRetry: ({ attempt, status }) =>
            request.log.warn({ attempt, status }, "Planner proxy retrying after tunnel failure"),
        });
        if (res.ok) return res.json();
        request.log.warn({ status: res.status }, "Planner service rejected plan request");
        // R6 fix: a planner 429 carries Retry-After that the UI can honor.
        // Mapping it to a bare 422 hid backpressure as a validation error.
        if (res.status === 429) {
          const retryAfter = res.headers.get("retry-after");
          if (retryAfter) reply.header("retry-after", retryAfter);
          return reply.status(429).send({ error: "Planner service rate-limited — retry after the indicated delay" });
        }
        if (res.status < 500) {
          return reply.status(422).send({ error: "Planner service rejected the request" });
        }
        request.log.warn("Remote planner unhealthy — falling back to embedded ONNX planner");
      } catch (err) {
        request.log.warn({ err }, "Remote planner unreachable — falling back to embedded ONNX planner");
      }
    }

    try {
      return await planEmbedded(payload);
    } catch (err) {
      request.log.error({ err }, "Embedded planner failed");
      const mapped = plannerErrorResponse(err);
      return reply.status(mapped.status).send(mapped.body);
    }
  });

  app.post("/v1/plan/objective", { preHandler: requireApiKey }, async (request, reply) => {
    const body = request.body as {
      cbom?: Record<string, unknown>;
      deps?: unknown;
      beam_width?: number;
      daily_rate?: number;
    };
    if (!body?.cbom || !Array.isArray((body.cbom as any).assets) || !(body.cbom as any).assets.length) {
      return reply.status(400).send({ error: "cbom.assets (non-empty array) is required" });
    }
    const payload = {
      cbom: body.cbom,
      deps: body.deps,
      beam_width: body.beam_width,
      daily_rate: body.daily_rate,
    };

    if (!embeddedPlannerEnabled() && !body.deps && body.daily_rate === undefined) {
      try {
        const res = await fetchWithRetry(`${PLANNER_URL}/v1/plan/objective`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(PLANNER_API_KEY ? { "x-api-key": PLANNER_API_KEY } : {}),
          },
          body: JSON.stringify({ cbom: body.cbom, beam_width: body.beam_width ?? 64 }),
        }, { attempts: 2, timeoutMs: 25_000 });
        if (res.ok) return res.json();
      } catch {
        // Fall through to embedded objective solver
      }
    }

    try {
      return await planObjectiveEmbedded(payload);
    } catch (err) {
      request.log.error({ err }, "Embedded objective planner failed");
      const mapped = plannerErrorResponse(err);
      return reply.status(mapped.status).send(mapped.body);
    }
  });

  app.get("/v1/trust-ledger", {
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
  }, async () => {
    const contractEntries = Object.entries(CONTRACTS).map(([name, address]) => ({
      name,
      address,
      configured: !isZeroAddress(address),
    }));
    const configuredCount = contractEntries.filter((c) => c.configured).length;

    let issuer: Record<string, unknown> | null = null;
    try {
      issuer = certificationIssuerIdentity() as unknown as Record<string, unknown>;
    } catch {
      issuer = null;
    }

    let evidenceChain: {
      mode: string;
      length: number;
      valid: boolean;
      reason: string | null;
      latest_entries: unknown[];
    } = {
      mode: evidenceStore.mode,
      length: 0,
      valid: true,
      reason: null,
      latest_entries: [],
    };
    try {
      const entries = await evidenceStore.list();
      const check = verifyChain(entries);
      evidenceChain = {
        mode: evidenceStore.mode,
        length: entries.length,
        valid: check.valid,
        reason: check.reason ?? null,
        latest_entries: entries.slice(-20).reverse(),
      };
    } catch {
      evidenceChain.valid = false;
      evidenceChain.reason = "evidence_store_unavailable";
    }

    let scanStats = { totalScans: 0, totalFindings: 0, persistent: scanHistoryStore.mode === "postgres" };
    try {
      const s = await scanHistoryStore.stats();
      scanStats = {
        totalScans: s.totalScans,
        totalFindings: s.totalFindings,
        persistent: scanHistoryStore.mode === "postgres",
      };
    } catch {
      // keep zero defaults if store is unreachable
    }

    const explorerUrl = CHAIN.blockExplorers?.default?.url ?? "https://sepolia.basescan.org";

    return {
      chain: {
        id: CHAIN.id,
        name: CHAIN.name,
        explorer_url: explorerUrl,
      },
      contracts: {
        total_protocol_contracts: 11,
        app_wired_contracts: contractEntries.length,
        configured_count: configuredCount,
        registries: contractEntries,
      },
      issuer,
      policies: certificationPolicySummary(),
      evidence_chain: evidenceChain,
      scan_stats: scanStats,
      timestamp: new Date().toISOString(),
    };
  });

  // Public, cheap model liveness. Loads (and SHA-256 verifies) the ONNX session
  // on first call so a broken model ships as an alert, not a failed plan.
  app.get("/v1/planner/health", async (_request, reply) => {
    const health = await plannerHealth();
    if (health.status !== "ok") reply.status(503);
    return { mode: embeddedPlannerEnabled() ? "embedded" : "remote", ...health };
  });

  // R1 fix: the planner is stateless — it exposes POST /plan, POST
  // /plan/deadline and POST /rl/plan, but never implemented GET /plans/:did.
  // Proxying to it returned the planner's bare 404 verbatim, so this route
  // could never return data. Retired with 410 + a migration hint instead of
  // a misleading upstream passthrough. Use POST /v1/plans for fresh plans.
  app.get("/v1/plans/:did", { preHandler: requireApiKey }, async (request, reply) => {
    request.log.warn(
      { did: (request.params as { did: string }).did },
      "retired GET /v1/plans/:did called",
    );
    return reply.status(410).send({
      error: "GET /v1/plans/:did is retired — the planner is stateless and stores no plans",
      code: "plans_lookup_retired",
      hint: "POST /v1/plans with { cbom, deadline } to compute a fresh plan",
    });
  });

  app.get("/v1/revocation/:issuer", async (request, reply) => {
    const issuer = (request.params as { issuer: string }).issuer;
    if (!issuer.startsWith("0x") || issuer.length !== 42) {
      return reply.status(400).send({ error: "Invalid issuer address" });
    }
    if (isZeroAddress(CONTRACTS.revocationAnchor)) {
      return { issuer, current_root: null, configured: false, note: "RevocationAnchor contract not configured" };
    }
    try {
      const root = await publicClient.readContract({
        address: CONTRACTS.revocationAnchor,
        abi: RevocationAnchorAbi,
        functionName: "getRevocationRoot",
        args: [issuer as `0x${string}`],
      });
      return { issuer, current_root: root, configured: true };
    } catch {
      return { issuer, current_root: "0x" + "0".repeat(64), configured: true, note: "Issuer not registered or query failed" };
    }
  });

  app.get("/v1/policies/:policyId/versions/:version", async (request, reply) => {
    const { policyId, version } = request.params as { policyId: string; version: string };
    if (isZeroAddress(CONTRACTS.policyCommitment)) {
      return { policy_id: policyId, version: Number(version), configured: false, note: "PolicyCommitment contract not configured" };
    }
    try {
      const pv = await publicClient.readContract({
        address: CONTRACTS.policyCommitment,
        abi: PolicyCommitmentAbi,
        functionName: "getPolicyVersion",
        args: [policyId, BigInt(version)],
      });
      return {
        policy_id: pv.policyId,
        version: Number(pv.version),
        policy_hash: pv.policyHash,
        policy_uri: pv.policyURI,
        committed_by: pv.committedBy,
        timestamp: Number(pv.timestamp),
        active: pv.active,
        configured: true,
      };
    } catch {
      return { policy_id: policyId, version: Number(version), configured: true, note: "Policy version not found" };
    }
  });

  app.get("/v1/schemas/:schemaId", async (request, reply) => {
    const schemaId = (request.params as { schemaId: string }).schemaId;
    if (isZeroAddress(CONTRACTS.schemaRegistry)) {
      return { schema_id: schemaId, configured: false, note: "SchemaRegistry contract not configured" };
    }
    try {
      const entry = await publicClient.readContract({
        address: CONTRACTS.schemaRegistry,
        abi: SchemaRegistryAbi,
        functionName: "getSchemaEntry",
        args: [schemaId],
      });
      if (!entry.exists) {
        return { schema_id: schemaId, configured: true, exists: false };
      }
      const sv = await publicClient.readContract({
        address: CONTRACTS.schemaRegistry,
        abi: SchemaRegistryAbi,
        functionName: "getSchema",
        args: [schemaId, entry.latestVersion],
      });
      return {
        schema_id: sv.schemaId,
        version: Number(sv.version),
        schema_hash: sv.schemaHash,
        schema_uri: sv.schemaURI,
        schema_type: sv.schemaType,
        registered_by: sv.registeredBy,
        timestamp: Number(sv.timestamp),
        active: sv.active,
        configured: true,
      };
    } catch {
      return { schema_id: schemaId, configured: true, note: "Schema not found or query failed" };
    }
  });

  app.get("/v1/trust-anchors/:issuer", async (request, reply) => {
    const issuer = (request.params as { issuer: string }).issuer;
    if (!issuer.startsWith("0x") || issuer.length !== 42) {
      return reply.status(400).send({ error: "Invalid issuer address" });
    }
    if (isZeroAddress(CONTRACTS.trustAnchorRegistry)) {
      return { issuer, accredited: false, configured: false, note: "TrustAnchorRegistry contract not configured" };
    }
    try {
      const result = await publicClient.readContract({
        address: CONTRACTS.trustAnchorRegistry,
        abi: TrustAnchorRegistryAbi,
        functionName: "isIssuerAccredited",
        args: [issuer as `0x${string}`],
      });
      return { issuer, accredited: result, configured: true };
    } catch {
      return { issuer, accredited: false, configured: true, note: "Issuer not found or query failed" };
    }
  });

  // legacy aliases
  app.get("/assets/:id", async (request, reply) => {
    reply.header("Deprecation", "true");
    reply.header("Sunset", "2026-12-31");
    reply.header("Link", `</v1/assets/${(request.params as { id: string }).id}>; rel="successor-version"`);
    const asset = await getAsset((request.params as { id: string }).id);
    if (!asset) return reply.status(404).send({ error: "Asset not found" });
    return asset;
  });

  app.get("/migration/progress/:org", async (request, reply) => {
    reply.header("Deprecation", "true");
    reply.header("Sunset", "2026-12-31");
    return getMigrationProgress((request.params as { org: string }).org as `0x${string}`);
  });
}
