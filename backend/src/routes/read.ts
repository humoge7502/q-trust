
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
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
  verifyTransactionHash,
} from "../services/verify.js";
import { CHAIN, isValidAddress, isValidBytes32, isZeroAddress, CONTRACTS, PROTOCOL_CONTRACT_COUNT, PLANNER_URL, PLANNER_API_KEY, parsePagination } from "../config.js";
import { requireApiKey } from "../middleware/auth.js"; // REG-18: prevent unauthenticated compute amplification
import { enforceUsageQuota } from "../middleware/metering.js";
import { fetchWithRetry } from "../services/upstream.js";
import {
  embeddedPlannerEnabled,
  planEmbedded,
  planObjectiveEmbedded,
  plannerErrorResponse,
  plannerHealth,
} from "../services/planner-embedded.js";
import type { PqcLabAlgorithm } from "../services/pqc-lab.js";
import {
  PqcQueueFullError,
  PqcTaskTimeoutError,
  runPqcBenchmarkOffThread,
  runPqcVerifyDemoOffThread,
} from "../services/pqc-worker-pool.js";
import { buildPassportFromScan, getOrgPassport, type PassportAssetInput } from "../services/passport.js";
import { generateMigrationAdvice, type AdvisorFindingInput } from "../services/advisor.js";
import { evidenceStore, projectLedgerEntryForPublic, verifyChainCached } from "../services/evidence-store.js";
import {
  AdviseSchema,
  PassportCreateSchema,
  PlanRequestSchema,
  PqcVerifySchema,
} from "../schemas/index.js";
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
import { sanitizeErrorForLog } from "../services/error-sanitizer.js";
import { getPublicClient } from "../services/rpc-pool.js";
import { ChainReadUnavailableError, readChainWithFreshness } from "../services/chain-read.js";

const publicClient = getPublicClient();

function validateDid(did: string, reply: FastifyReply): string | undefined {
  if (!isValidAddress(did)) {
    reply.status(400).send({ error: "Invalid DID format (expected 0x-prefixed 42-char hex address)" });
    return undefined;
  }
  return did;
}

function pqcComputeErrorReply(err: unknown, reply: FastifyReply): FastifyReply | undefined {
  if (err instanceof PqcQueueFullError) {
    return reply.code(503).send({
      error: "PQC compute queue is busy; retry shortly",
      code: "pqc_compute_busy",
    });
  }
  if (err instanceof PqcTaskTimeoutError) {
    return reply.code(504).send({
      error: "PQC compute task exceeded its execution deadline; retry",
      code: "pqc_compute_timeout",
    });
  }
  return undefined;
}

function sendReadFailure(
  request: FastifyRequest,
  reply: FastifyReply,
  err: unknown,
  fallbackMessage: string,
): unknown {
  if (err instanceof ChainReadUnavailableError) {
    request.log.warn({ err: sanitizeErrorForLog(err) }, "Blockchain read unavailable");
    return reply.code(503).send({ error: err.message, code: err.code });
  }
  request.log.warn({ err: sanitizeErrorForLog(err) }, fallbackMessage);
  return reply.code(400).send({ error: fallbackMessage });
}

export async function registerReadRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/assets/:id", async (request, reply) => {
    const id = (request.params as { id: string }).id;
    if (!isValidBytes32(id)) {
      return reply.status(400).send({ error: "Invalid asset ID format (expected 0x-prefixed 66-char hex)" });
    }
    // Audit G-9 (2026-12-12): without a configured registry the chain call
    // targets the 0x0 sentinel and 500s with a viem internals dump. Report
    // the real condition (service unavailable: contracts not configured) —
    // matches the revocation/policy/schema guards below.
    if (isZeroAddress(CONTRACTS.assetRegistry)) {
      return reply.status(503).send({
        error: "Asset registry is not configured on this deployment",
        code: "contracts_not_configured",
      });
    }
    try {
      const asset = await getAsset(id);
      if (!asset) return reply.status(404).send({ error: "Asset not found" });
      return asset;
    } catch (err) {
      return sendReadFailure(request, reply, err, "Asset lookup failed");
    }
  });

  app.get("/v1/assets/:id/verify", async (request, reply) => {
    try {
      return await verifyAsset((request.params as { id: string }).id);
    } catch (err) {
      request.log.warn({ err: sanitizeErrorForLog(err) }, "asset verify failed");
      return reply.status(400).send({ error: "Verification failed — check asset ID format" });
    }
  });

  app.get("/v1/tx/:hash", {
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
  }, async (request, reply) => {
    const hash = (request.params as { hash: string }).hash;
    if (!isValidBytes32(hash)) {
      return reply.status(400).send({ error: "Invalid transaction hash format (expected 0x-prefixed 64 hex chars)" });
    }
    try {
      const res = await verifyTransactionHash(hash);
      if (!res.found) {
        return reply.status(404).send({ error: "Transaction receipt not found on configured chain", tx: res });
      }
      return res;
    } catch (err) {
      request.log.warn({ err: sanitizeErrorForLog(err) }, "tx verification failed");
      return reply.status(503).send({ error: "Blockchain RPC unavailable while verifying transaction" });
    }
  });

  app.get("/v1/passport/:did", {
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
  }, async (request, reply) => {
    const did = validateDid((request.params as { did: string }).did, reply);
    if (!did) return;
    try {
      return await getOrgPassport(did as `0x${string}`);
    } catch (err) {
      request.log.warn({ err: sanitizeErrorForLog(err) }, "on-chain passport lookup failed");
      return reply.status(503).send({ error: "Failed to build on-chain passport from configured chain" });
    }
  });

  app.post("/v1/passport", {
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    schema: { body: PassportCreateSchema },
  }, async (request) => {
    const body = request.body as {
      project_name?: string;
      org_did?: string | null;
      cbom_hash?: string;
      assets: PassportAssetInput[];
    };
    const passport = buildPassportFromScan({
      project_name: body.project_name,
      org_did: body.org_did ?? null,
      cbom_hash: body.cbom_hash,
      assets: body.assets,
    });
    // QT-44: make the trust level unmissable in-machine — this response is
    // built from caller-supplied assets and anchored nowhere; it is NOT a
    // signed platform attestation (contrast GET /v1/passport/:did, whose
    // verified counts come from chain reads).
    return {
      ...passport,
      signed: false,
      verified: false,
      verification_status: "unsigned_unverified",
      trust_note:
        "Unsigned passport computed from caller-supplied assets. Treat readiness metrics as self-reported until assets are anchored on-chain.",
    };
  });

  app.get("/v1/pqc/benchmark", {
    preHandler: [requireApiKey, enforceUsageQuota("ai_queries")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
  }, async (request, reply) => {
    const q = request.query as { message?: string };
    const message = typeof q.message === "string" && q.message.length <= 2048 ? q.message : undefined;
    try {
      return await runPqcBenchmarkOffThread(message);
    } catch (err) {
      const handled = pqcComputeErrorReply(err, reply);
      if (handled) return handled;
      throw err;
    }
  });

  const ALLOWED_PQC_LAB_ALGORITHMS = new Set<PqcLabAlgorithm>([
    "Ed25519",
    "ECDSA-P256",
    "ML-KEM-512",
    "ML-KEM-768",
    "ML-KEM-1024",
    "ML-DSA-44",
    "ML-DSA-65",
    "ML-DSA-87",
    "SLH-DSA-SHA2-128f",
  ]);

  app.post("/v1/pqc/verify", {
    preHandler: [requireApiKey, enforceUsageQuota("ai_queries")],
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    schema: { body: PqcVerifySchema },
  }, async (request, reply) => {
    const body = request.body as { algorithm?: string; message?: string; tamperTest?: boolean };
    if (!body?.algorithm || !ALLOWED_PQC_LAB_ALGORITHMS.has(body.algorithm as PqcLabAlgorithm)) {
      return reply.status(400).send({
        error: "Unsupported algorithm; choose ML-KEM-512/768/1024, ML-DSA-44/65/87, SLH-DSA-SHA2-128f, Ed25519, or ECDSA-P256",
      });
    }
    if (body.message && body.message.length > 4096) {
      return reply.status(400).send({ error: "message must be <= 4096 characters" });
    }
    try {
      return await runPqcVerifyDemoOffThread({
        algorithm: body.algorithm as PqcLabAlgorithm,
        message: body.message,
        tamperTest: body.tamperTest,
      });
    } catch (err) {
      const handled = pqcComputeErrorReply(err, reply);
      if (handled) return handled;
      throw err;
    }
  });

  app.post("/v1/advise", {
    preHandler: [requireApiKey, enforceUsageQuota("ai_queries")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: { body: AdviseSchema },
  }, async (request) => {
    const body = request.body as {
      assets: AdvisorFindingInput[];
      deps?: { edges?: Array<[number, number]> };
    };
    return generateMigrationAdvice({
      assets: body.assets,
      deps: body.deps,
    });
  });

  app.get("/v1/orgs/:did/summary", async (request, reply) => {
    const did = validateDid((request.params as { did: string }).did, reply);
    if (!did) return;
    try {
      return await getOrgSummary(did as `0x${string}`);
    } catch (err) {
      return sendReadFailure(request, reply, err, "Failed to load organization summary");
    }
  });

  app.get("/v1/orgs/:did/assets", async (request, reply) => {
    const did = validateDid((request.params as { did: string }).did, reply);
    if (!did) return;
    // Audit G-9: same unconfigured-registry guard as /v1/assets/:id.
    if (isZeroAddress(CONTRACTS.assetRegistry)) {
      return reply.status(503).send({
        error: "Asset registry is not configured on this deployment",
        code: "contracts_not_configured",
      });
    }
    const pageParams = parsePagination(request.query);
    if (!pageParams) return reply.status(400).send({ error: "offset must be a non-negative integer and limit must be 1-200" });
    try {
      const page = await getAssetsByOrg(did as `0x${string}`, pageParams.offset, pageParams.limit);
      return { org: did, ...page };
    } catch (err) {
      return sendReadFailure(request, reply, err, "Failed to load organization assets");
    }
  });

  app.get("/v1/orgs/:did/migrations", async (request, reply) => {
    const did = validateDid((request.params as { did: string }).did, reply);
    if (!did) return;
    const pageParams = parsePagination(request.query);
    if (!pageParams) return reply.status(400).send({ error: "offset must be a non-negative integer and limit must be 1-200" });
    try {
      const [progress, migrations, latestAudit] = await Promise.all([
        getMigrationProgress(did as `0x${string}`),
        getMigrationsByOrg(did as `0x${string}`, pageParams.offset, pageParams.limit),
        getLatestAudit(did as `0x${string}`),
      ]);
      return { org: did, progress, migrations, latest_audit: latestAudit };
    } catch (err) {
      return sendReadFailure(request, reply, err, "Failed to load organization migrations");
    }
  });

  app.get("/v1/orgs/:did/audit", async (request, reply) => {
    const did = validateDid((request.params as { did: string }).did, reply);
    if (!did) return;
    try {
      return await getLatestAudit(did as `0x${string}`);
    } catch (err) {
      return sendReadFailure(request, reply, err, "Failed to load the latest audit");
    }
  });

  app.get("/v1/migrations/:id", async (request, reply) => {
    try {
      const migration = await getMigration((request.params as { id: string }).id);
      if (!migration) return reply.status(404).send({ error: "Migration not found" });
      return migration;
    } catch (err) {
      return sendReadFailure(request, reply, err, "Failed to load migration");
    }
  });

  app.get("/v1/vendors/:did/attestations", async (request, reply) => {
    const did = validateDid((request.params as { did: string }).did, reply);
    if (!did) return;
    const pageParams = parsePagination(request.query);
    if (!pageParams) return reply.status(400).send({ error: "offset must be a non-negative integer and limit must be 1-200" });
    try {
      const page = await getVendorAttestations(did as `0x${string}`, pageParams.offset, pageParams.limit);
      return { vendor: did, ...page };
    } catch (err) {
      return sendReadFailure(request, reply, err, "Failed to load vendor attestations");
    }
  });

  app.get("/v1/products/:id/support", async (request, reply) => {
    const q = request.query as { version?: string; algorithm?: string };
    const productId = (request.params as { id: string }).id;
    if (!q.version || !q.algorithm) {
      return reply.status(400).send({ error: "version and algorithm query params required" });
    }
    return checkProductSupport(productId, q.version, q.algorithm);
  });

  app.post("/v1/plans", {
    preHandler: [requireApiKey, enforceUsageQuota("reports")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: { body: PlanRequestSchema },
  }, async (request, reply) => {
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
        request.log.warn(
          { err: sanitizeErrorForLog(err) },
          "Remote planner unreachable — falling back to embedded ONNX planner",
        );
      }
    }

    try {
      return await planEmbedded(payload);
    } catch (err) {
      request.log.error({ err: sanitizeErrorForLog(err) }, "Embedded planner failed");
      const mapped = plannerErrorResponse(err);
      return reply.status(mapped.status).send(mapped.body);
    }
  });

  app.post("/v1/plan/objective", {
    preHandler: requireApiKey,
    config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
  }, async (request, reply) => {
    const body = request.body as {
      cbom?: Record<string, unknown>;
      deps?: unknown;
      beam_width?: number;
      daily_rate?: number;
    };
    if (!body?.cbom || !Array.isArray((body.cbom as any).assets) || !(body.cbom as any).assets.length) {
      return reply.status(400).send({ error: "cbom.assets (non-empty array) is required" });
    }
    // QT-14: numeric inputs must be finite — NaN/negative daily_rate or
    // beam_width previously flowed into cost computations unchecked.
    if (body.daily_rate !== undefined && (!Number.isFinite(body.daily_rate) || body.daily_rate < 0)) {
      return reply.status(400).send({ error: "daily_rate must be a non-negative finite number" });
    }
    if (body.beam_width !== undefined && (!Number.isFinite(body.beam_width) || body.beam_width < 1)) {
      return reply.status(400).send({ error: "beam_width must be a positive finite number" });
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
      request.log.error({ err: sanitizeErrorForLog(err) }, "Embedded objective planner failed");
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
      // QT-05: public snapshot — paginated tail read + cached verification,
      // and latest_entries is the hash/count projection (never raw entry
      // data with other tenants' scan targets / risk summaries).
      const [recent, check] = await Promise.all([
        evidenceStore.listRecent(20),
        verifyChainCached(),
      ]);
      evidenceChain = {
        mode: evidenceStore.mode,
        length: check.chainLength,
        valid: check.valid,
        reason: check.reason ?? null,
        latest_entries: [...recent].reverse().map(projectLedgerEntryForPublic),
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
        total_protocol_contracts: PROTOCOL_CONTRACT_COUNT,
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
    const outcome = await readChainWithFreshness((blockNumber) =>
      publicClient.readContract({
        address: CONTRACTS.revocationAnchor,
        abi: RevocationAnchorAbi,
        functionName: "getIssuer",
        args: [issuer as `0x${string}`],
        blockNumber,
      }),
    );
    if (!outcome.ok) {
      request.log.warn({ chainRead: outcome.kind }, "Revocation read failed");
      if (outcome.kind === "contract_revert" && outcome.errorName === "IssuerNotRegistered") {
        return reply.status(404).send({
          issuer,
          error: "Issuer not registered",
          code: "issuer_not_registered",
        });
      }
      return reply.status(503).send({
        error: "Blockchain read unavailable",
        code: "chain_read_unavailable",
      });
    }
    return {
      issuer,
      current_root: outcome.value.currentRoot,
      configured: true,
      as_of_block: outcome.asOfBlock,
    };
  });

  app.get("/v1/policies/:policyId/versions/:version", async (request, reply) => {
    const { policyId, version } = request.params as { policyId: string; version: string };
    if (isZeroAddress(CONTRACTS.policyCommitment)) {
      return { policy_id: policyId, version: Number(version), configured: false, note: "PolicyCommitment contract not configured" };
    }
    const versionNumber = Number(version);
    if (!/^\d+$/.test(version) || !Number.isSafeInteger(versionNumber)) {
      return reply.status(400).send({ error: "version must be a non-negative integer" });
    }
    const versionBigInt = BigInt(version);
    const outcome = await readChainWithFreshness((blockNumber) =>
      publicClient.readContract({
        address: CONTRACTS.policyCommitment,
        abi: PolicyCommitmentAbi,
        functionName: "getPolicyVersion",
        args: [policyId, versionBigInt],
        blockNumber,
      }),
    );
    if (!outcome.ok) {
      request.log.warn({ chainRead: outcome.kind }, "Policy version read failed");
      if (outcome.kind === "contract_revert" && outcome.errorName === "PolicyNotFound") {
        return reply.status(404).send({
          policy_id: policyId,
          version: versionNumber,
          error: "Policy version not found",
          code: "policy_not_found",
        });
      }
      return reply.status(503).send({
        error: "Blockchain read unavailable",
        code: "chain_read_unavailable",
      });
    }
    const pv = outcome.value;
    return {
      policy_id: pv.policyId,
      version: Number(pv.version),
      policy_hash: pv.policyHash,
      policy_uri: pv.policyURI,
      committed_by: pv.committedBy,
      timestamp: Number(pv.timestamp),
      active: pv.active,
      configured: true,
      as_of_block: outcome.asOfBlock,
    };
  });

  app.get("/v1/schemas/:schemaId", async (request, reply) => {
    const schemaId = (request.params as { schemaId: string }).schemaId;
    if (isZeroAddress(CONTRACTS.schemaRegistry)) {
      return { schema_id: schemaId, configured: false, note: "SchemaRegistry contract not configured" };
    }
    const outcome = await readChainWithFreshness(async (blockNumber) => {
      const entry = await publicClient.readContract({
        address: CONTRACTS.schemaRegistry,
        abi: SchemaRegistryAbi,
        functionName: "getSchemaEntry",
        args: [schemaId],
        blockNumber,
      });
      if (!entry.exists) return { found: false as const };
      const sv = await publicClient.readContract({
        address: CONTRACTS.schemaRegistry,
        abi: SchemaRegistryAbi,
        functionName: "getSchema",
        args: [schemaId, entry.latestVersion],
        blockNumber,
      });
      return { found: true as const, sv };
    });
    if (!outcome.ok) {
      request.log.warn({ chainRead: outcome.kind }, "Schema read failed");
      if (outcome.kind === "contract_revert" && outcome.errorName === "SchemaNotFound") {
        return reply.status(404).send({
          schema_id: schemaId,
          configured: true,
          error: "Schema not found",
          code: "schema_not_found",
        });
      }
      return reply.status(503).send({
        error: "Blockchain read unavailable",
        code: "chain_read_unavailable",
      });
    }
    if (!outcome.value.found) {
      return reply.status(404).send({
        schema_id: schemaId,
        configured: true,
        exists: false,
        error: "Schema not found",
        code: "schema_not_found",
        as_of_block: outcome.asOfBlock,
      });
    }
    const sv = outcome.value.sv;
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
      as_of_block: outcome.asOfBlock,
    };
  });

  app.get("/v1/trust-anchors/:issuer", async (request, reply) => {
    const issuer = (request.params as { issuer: string }).issuer;
    if (!issuer.startsWith("0x") || issuer.length !== 42) {
      return reply.status(400).send({ error: "Invalid issuer address" });
    }
    if (isZeroAddress(CONTRACTS.trustAnchorRegistry)) {
      return { issuer, accredited: false, configured: false, note: "TrustAnchorRegistry contract not configured" };
    }
    const outcome = await readChainWithFreshness((blockNumber) =>
      publicClient.readContract({
        address: CONTRACTS.trustAnchorRegistry,
        abi: TrustAnchorRegistryAbi,
        functionName: "isIssuerAccredited",
        args: [issuer as `0x${string}`],
        blockNumber,
      }),
    );
    if (!outcome.ok) {
      request.log.warn({ chainRead: outcome.kind }, "Trust-anchor read failed");
      return reply.status(503).send({
        error: "Blockchain read unavailable",
        code: "chain_read_unavailable",
      });
    }
    return {
      issuer,
      accredited: outcome.value,
      configured: true,
      as_of_block: outcome.asOfBlock,
    };
  });

  // legacy aliases
  app.get("/assets/:id", async (request, reply) => {
    reply.header("Deprecation", "true");
    reply.header("Sunset", "2026-12-31");
    reply.header("Link", `</v1/assets/${(request.params as { id: string }).id}>; rel="successor-version"`);
    // Audit G-9: same unconfigured-registry guard as the /v1 route.
    if (isZeroAddress(CONTRACTS.assetRegistry)) {
      return reply.status(503).send({
        error: "Asset registry is not configured on this deployment",
        code: "contracts_not_configured",
      });
    }
    try {
      const asset = await getAsset((request.params as { id: string }).id);
      if (!asset) return reply.status(404).send({ error: "Asset not found" });
      return asset;
    } catch (err) {
      return sendReadFailure(request, reply, err, "Asset lookup failed");
    }
  });

  app.get("/migration/progress/:org", async (request, reply) => {
    reply.header("Deprecation", "true");
    reply.header("Sunset", "2026-12-31");
    try {
      return await getMigrationProgress((request.params as { org: string }).org as `0x${string}`);
    } catch (err) {
      return sendReadFailure(request, reply, err, "Failed to load migration progress");
    }
  });
}
