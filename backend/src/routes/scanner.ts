import { execFile } from "node:child_process";
import { promises as fsp } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Type } from "@sinclair/typebox";
import type { FastifyBaseLogger, FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { PACKAGE_VERSION } from "../config.js";
import { isUnboundOperatorKey, requireApiKey, requireOperatorKey } from "../middleware/auth.js";
import {
  anchorConfigured,
  readLatestAnchor,
  type AnchorHead,
} from "../services/evidence-anchor.js";
import { enforceUsageQuota } from "../middleware/metering.js";
import { PythonSaturatedError, withPythonSlot } from "../services/python-limiter.js";
import { subprocessEnv } from "../services/subprocess-env.js";
import { RepoScanError, scanGithubRepo } from "../services/repo-scan.js";
import { MAX_SNIPPET_BYTES, scanCodeSnippet } from "../services/snippet-scan.js";
import {
  assertEvidencePayloadBounds,
  computeIntegrityHash,
  evidenceStore,
  EvidencePayloadTooLargeError,
  EvidenceQuotaExceededError,
  LEGACY_LEDGER_VERSION,
  matchedIntegrityHash,
  projectLedgerEntryForPublic,
  verifyStoreBatched,
  verifyChainCached,
  type LedgerEntry,
} from "../services/evidence-store.js";
import {
  ScanHistoryOperationConflictError,
  appendScanHistory,
  hashScanTarget,
  resolveScanOperationIdentity,
  scanOperationPrincipal,
  scanHistoryStore,
  type ScanHistoryEntry,
  type ScanOperationIdentity,
} from "../services/scan-history-store.js";
import {
  ScanRequestSchema,
  ScanFullRequestSchema,
  ScanRepoRequestSchema,
  ScanRepoResponseSchema,
  ScanSnippetRequestSchema,
  ScanSnippetResponseSchema,
  ScanResponseSchema,
  ErrorResponseSchema,
  RiskScoreSchema,
  ScoredFindingsResponseSchema,
  ComplianceEvaluateSchema,
  ComplianceEvaluateResponseSchema,
  EvidenceCreateSchema,
  EvidenceCreateResponseSchema,
  EvidenceErrorResponseSchema,
  EvidenceVerifySchema,
} from "../schemas/index.js";

import type { InspectorFinding } from "../services/scanner-scoring.js";
export type { InspectorFinding, ScoredFinding } from "../services/scanner-scoring.js";
import {
  classifyRisk,
  computeRiskFinding,
  evaluateCNSACompliance,
  evaluateNISTCompliance,
} from "../services/scanner-scoring.js";

const scanResponseSchemas = {
  200: ScanResponseSchema,
  400: ErrorResponseSchema,
  403: ErrorResponseSchema,
  503: ErrorResponseSchema,
};

interface InspectorResult {
  findings?: InspectorFinding[];
  error?: string;
}

const execFileAsync = promisify(execFile);

const INSPECTOR_SCRIPT = fileURLToPath(new URL("../../scripts/run_inspector.py", import.meta.url));

/**
 * Execute the real Python inspector and parse its JSON output.
 * Fails loudly (throws) — callers must NEVER substitute fabricated findings.
 */
async function runInspector(args: string[]): Promise<InspectorResult> {
  const pythonBin = process.env.QTRUST_INSPECTOR_PYTHON || "python3";
  const script = process.env.QTRUST_INSPECTOR_SCRIPT || INSPECTOR_SCRIPT;
  // QT-21: bounded global Python concurrency — one subprocess per request
  // previously had no cap; saturation yields 503 + Retry-After at the route.
  return withPythonSlot(async () => {
    const { stdout } = await execFileAsync(pythonBin, [script, ...args], {
      timeout: 60_000,
      maxBuffer: 16 * 1024 * 1024,
      // QT-82: don't inherit backend secrets; SIGKILL guarantees a timed-out
      // executor cannot linger past the callback/slot release.
      killSignal: "SIGKILL",
      env: subprocessEnv({ forward: ["QTRUST_INSPECTOR_PATH"] }),
    });
    const parsed: unknown = JSON.parse(stdout);
    return parsed as InspectorResult;
  });
}

/** Validate a scan directory against SSRF/path-traversal abuse. Throws on invalid input. */
export async function validateScanDirectory(rawDir: string): Promise<string> {
  if (!path.isAbsolute(rawDir)) {
    throw Object.assign(new Error("directory must be an absolute path"), { statusCode: 400 });
  }
  const allowedRootsRaw = process.env.QTRUST_SCAN_ALLOWED_ROOTS;
  if (!allowedRootsRaw && process.env.NODE_ENV === "production") {
    // Fail closed: in production an unset allowlist would let any caller scan
    // arbitrary absolute paths on this host.
    throw Object.assign(
      new Error("QTRUST_SCAN_ALLOWED_ROOTS must be configured in production"),
      { statusCode: 503 },
    );
  }

  // String-level normalization only — no filesystem call touches the
  // caller-supplied path until it has passed the allowed-roots guard below.
  const normalized = path.resolve(rawDir);
  /** CodeQL-recognized containment guard: the canonical path.relative idiom. */
  const isInsideRoot = (candidate: string, root: string): boolean => {
    const rel = path.relative(root, candidate);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  };
  let roots: string[] = [];
  if (allowedRootsRaw) {
    roots = await Promise.all(
      allowedRootsRaw
        .split(",")
        .map((r) => r.trim())
        .filter(Boolean)
        .map(async (root) => {
          if (!path.isAbsolute(root)) {
            throw Object.assign(
              new Error("QTRUST_SCAN_ALLOWED_ROOTS must contain only absolute paths"),
              { statusCode: 503 },
            );
          }
          try {
            const rootPath = await fsp.realpath(path.resolve(root));
            const rootStat = await fsp.stat(rootPath);
            if (!rootStat.isDirectory()) throw new Error("not a directory");
            return rootPath;
          } catch {
            throw Object.assign(
              new Error("QTRUST_SCAN_ALLOWED_ROOTS contains a missing or invalid directory"),
              { statusCode: 503 },
            );
          }
        }),
    );
    if (!roots.some((root) => isInsideRoot(normalized, root))) {
      throw Object.assign(
        new Error("directory is outside the configured scan roots"),
        { statusCode: 403 },
      );
    }
  }

  // The path is inside an allowed root: now resolve symlinks/.. segments and
  // re-check, so a symlink inside an allowed root cannot point outside it.
  let resolved: string;
  try {
    resolved = await fsp.realpath(normalized);
  } catch {
    throw Object.assign(new Error("directory does not exist"), { statusCode: 400 });
  }
  const stat = await fsp.stat(resolved).catch(() => null);
  if (!stat?.isDirectory()) {
    throw Object.assign(new Error("path is not a directory"), { statusCode: 400 });
  }
  if (roots.length > 0 && !roots.some((root) => isInsideRoot(resolved, root))) {
    throw Object.assign(
      new Error("directory is outside the configured scan roots"),
      { statusCode: 403 },
    );
  }
  return resolved;
}


/**
 * Transient history failures must never fail the scan that produced them;
 * reusing an operation id for a different request must be rejected.
 */
async function recordScan(
  log: FastifyBaseLogger,
  entry: ScanHistoryEntry,
  operation?: ScanOperationIdentity,
): Promise<void> {
  try {
    await appendScanHistory(
      entry,
      2_000,
      operation
        ? {
            operationId: operation.operationId,
            operationNamespace: operation.operationNamespace,
            requestHash: operation.requestHash,
          }
        : undefined,
    );
  } catch (err) {
    if (err instanceof ScanHistoryOperationConflictError) throw err;
    log.warn({ err }, "scan history append failed");
  }
}

/**
 * QT-105: namespace a forwarded operation id by the verified principal,
 * method, path and canonical request body. The proxy generates the raw id and
 * forwards it to this same backend. A caller-supplied id is never allowed to
 * collide with another principal's history or with a different request.
 */
function requestedScanOperation(request: FastifyRequest): ScanOperationIdentity | undefined {
  const raw = request.headers["x-qtrust-operation-id"];
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 200) return undefined;
  const path = request.url.split("?")[0] ?? request.url;
  return resolveScanOperationIdentity(
    scanOperationPrincipal(request.operatorAuth),
    request.method,
    path,
    raw,
    request.body,
  );
}

/**
 * Reject reuse of an operation id for a different canonical request before
 * the scan and its quota are consumed. A same-request retry is allowed
 * through and the append below becomes an idempotent no-op.
 */
async function guardScanOperation(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<unknown> {
  const operation = requestedScanOperation(request);
  if (!operation) return undefined;
  try {
    const state = await scanHistoryStore.checkOperation(operation);
    if (state === "conflict") {
      return reply.code(409).send({
        error: new ScanHistoryOperationConflictError().message,
        code: "scan_operation_conflict",
      });
    }
  } catch (err) {
    request.log.warn({ err }, "scan operation conflict check failed");
  }
  return undefined;
}

/** Return a stable label without disclosing the host filesystem layout. */
function publicScanTarget(resolvedPath: string): string {
  return `scan-${hashScanTarget(resolvedPath)}`;
}

export async function registerScannerRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/health", () => {
    // QT-15: report the real package version (was a stale "1.0.0" literal).
    return { status: "ok", version: PACKAGE_VERSION, services: { scanner: true, risk: true, compliance: true } };
  });

  app.post("/v1/scan/source", {
    preHandler: [requireApiKey, requireOperatorKey, guardScanOperation, enforceUsageQuota("scans")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: { body: ScanRequestSchema, response: scanResponseSchemas },
  }, async (request, reply) => {
    const { directory } = request.body as { directory: string };
    let resolvedDir: string;
    try {
      resolvedDir = await validateScanDirectory(directory);
    } catch (err) {
      const statusCode = (err as { statusCode?: number }).statusCode;
      reply.code(statusCode === 403 || statusCode === 503 ? statusCode : 400);
      return { error: (err as Error).message };
    }
    let result: InspectorResult;
    try {
      result = await runInspector(["--scan-type", "source", "--path", resolvedDir]);
    } catch (err) {
      // REG-15: internal inspector stderr/raw error strings are logged, but
      // never returned to the caller — only a generic 503.
      if (err instanceof PythonSaturatedError) {
        reply.header("retry-after", String(err.retryAfterSeconds));
        reply.code(503);
        return { error: err.message, code: "scanner_saturated" };
      }
      request.log.error(err, "Inspector scan failed");
      reply.code(503);
      return { error: "Cryptographic scanner unavailable or failed" };
    }
    if (result?.error) {
      reply.code(503);
      return { error: "Cryptographic scanner failed" };
    }
    const findings = Array.isArray(result.findings) ? result.findings : [];
    const timestamp = new Date().toISOString();
    await recordScan(request.log, { targetHash: hashScanTarget(resolvedDir), type: "source", timestamp, count: findings.length }, requestedScanOperation(request));
    return { directory: publicScanTarget(resolvedDir), findings, scanType: "source", timestamp };
  });

  app.post("/v1/scan/manifests", {
    preHandler: [requireApiKey, requireOperatorKey, guardScanOperation, enforceUsageQuota("scans")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: { body: ScanRequestSchema, response: scanResponseSchemas },
  }, async (request, reply) => {
    const { directory } = request.body as { directory: string };
    let resolvedDir: string;
    try {
      resolvedDir = await validateScanDirectory(directory);
    } catch (err) {
      const statusCode = (err as { statusCode?: number }).statusCode;
      reply.code(statusCode === 403 || statusCode === 503 ? statusCode : 400);
      return { error: (err as Error).message };
    }
    let result: InspectorResult;
    try {
      result = await runInspector(["--scan-type", "manifests", "--path", resolvedDir]);
    } catch (err) {
      // REG-15: internal inspector stderr/raw error strings are logged, but
      // never returned to the caller — only a generic 503.
      if (err instanceof PythonSaturatedError) {
        reply.header("retry-after", String(err.retryAfterSeconds));
        reply.code(503);
        return { error: err.message, code: "scanner_saturated" };
      }
      request.log.error(err, "Inspector scan failed");
      reply.code(503);
      return { error: "Cryptographic scanner unavailable or failed" };
    }
    if (result?.error) {
      reply.code(503);
      return { error: "Cryptographic scanner failed" };
    }
    const findings = Array.isArray(result.findings) ? result.findings : [];
    const timestamp = new Date().toISOString();
    await recordScan(request.log, { targetHash: hashScanTarget(resolvedDir), type: "manifests", timestamp, count: findings.length }, requestedScanOperation(request));
    return { directory: publicScanTarget(resolvedDir), findings, scanType: "manifests", timestamp };
  });

  app.post("/v1/scan/full", {
    preHandler: [requireApiKey, requireOperatorKey, guardScanOperation, enforceUsageQuota("scans")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: { body: ScanFullRequestSchema, response: scanResponseSchemas },
  }, async (request, reply) => {
    const { target, includeSource = true, includeManifests = true } = request.body as {
      target: string;
      includeSource?: boolean;
      includeManifests?: boolean;
    };
    if (!includeSource && !includeManifests) {
      reply.code(400);
      return { error: "at least one of includeSource or includeManifests must be true" };
    }
    let resolvedTarget: string;
    try {
      resolvedTarget = await validateScanDirectory(target);
    } catch (err) {
      const statusCode = (err as { statusCode?: number }).statusCode;
      reply.code(statusCode === 403 || statusCode === 503 ? statusCode : 400);
      return { error: (err as Error).message };
    }
    const scanType =
      includeSource && includeManifests ? "full" : includeSource ? "source" : "manifests";
    let result: InspectorResult;
    try {
      result = await runInspector(["--scan-type", scanType, "--path", resolvedTarget]);
    } catch (err) {
      // REG-15: internal inspector stderr/raw error strings are logged, but
      // never returned to the caller — only a generic 503.
      if (err instanceof PythonSaturatedError) {
        reply.header("retry-after", String(err.retryAfterSeconds));
        reply.code(503);
        return { error: err.message, code: "scanner_saturated" };
      }
      request.log.error(err, "Inspector scan failed");
      reply.code(503);
      return { error: "Cryptographic scanner unavailable or failed" };
    }
    if (result?.error) {
      reply.code(503);
      return { error: "Cryptographic scanner failed" };
    }
    const allFindings = Array.isArray(result.findings) ? result.findings : [];
    const timestamp = new Date().toISOString();
    await recordScan(request.log, { targetHash: hashScanTarget(resolvedTarget), type: "full", timestamp, count: allFindings.length }, requestedScanOperation(request));
    return { target: publicScanTarget(resolvedTarget), findings: allFindings, scanType: "full", timestamp };
  });

  app.post("/v1/scan/repo", {
    preHandler: [requireApiKey, guardScanOperation, enforceUsageQuota("scans")],
    config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    schema: {
      body: ScanRepoRequestSchema,
      response: {
        200: ScanRepoResponseSchema,
        400: ErrorResponseSchema,
        404: ErrorResponseSchema,
        413: ErrorResponseSchema,
        422: ErrorResponseSchema,
        502: ErrorResponseSchema,
        503: ErrorResponseSchema,
      },
    },
  }, async (request, reply) => {
    const { repo, ref, scanType = "full" } = request.body as {
      repo: string;
      ref?: string;
      scanType?: "source" | "manifests" | "full";
    };
    try {
      const result = await scanGithubRepo({ repo, ref, scanType, log: request.log });
      const timestamp = new Date().toISOString();
      await recordScan(request.log, {
        targetHash: hashScanTarget(`repo:${result.repo}`),
        type: scanType,
        timestamp,
        count: result.findings.length,
      }, requestedScanOperation(request));
      return {
        repo: result.repo,
        ...(result.ref ? { ref: result.ref } : {}),
        commitSha: result.commitSha,
        manifest: result.manifest,
        findings: result.findings,
        scanType,
        ...(result.filesScanned !== undefined ? { filesScanned: result.filesScanned } : {}),
        ...(result.detector ? { detector: result.detector } : {}),
        timestamp,
      };
    } catch (err) {
      if (err instanceof RepoScanError) {
        request.log.warn({ err, statusCode: err.statusCode }, "Repository scan failed");
        reply.code(err.statusCode);
        return { error: err.message };
      }
      request.log.error(err, "Repository scan failed unexpectedly");
      reply.code(503);
      return { error: "Cryptographic scanner unavailable or failed" };
    }
  });

  app.post("/v1/scan/snippet", {
    preHandler: [requireApiKey, guardScanOperation, enforceUsageQuota("scans")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: {
      body: ScanSnippetRequestSchema,
      response: {
        200: ScanSnippetResponseSchema,
        400: ErrorResponseSchema,
        413: ErrorResponseSchema,
      },
    },
  }, async (request, reply) => {
    const { code, filename, language } = request.body as {
      code: string;
      filename?: string;
      language?: string;
    };
    if (Buffer.byteLength(code, "utf8") > MAX_SNIPPET_BYTES) {
      reply.code(413);
      return { error: `code snippet exceeds ${MAX_SNIPPET_BYTES} byte limit` };
    }
    const result = scanCodeSnippet({ code, filename, language });
    await recordScan(request.log, {
      targetHash: hashScanTarget(result.target),
      type: "snippet",
      timestamp: result.timestamp,
      count: result.findings.length,
    }, requestedScanOperation(request));
    return result;
  });

  app.post("/v1/risk/score", {
    // Audit G-8 (2026-12-12): public-compute routes previously relied solely
    // on the global 120/min limiter. A 60/min per-route ceiling matches the
    // F5 pattern applied to keyed routes and bounds CPU per endpoint.
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    schema: { body: RiskScoreSchema, response: { 200: ScoredFindingsResponseSchema } },
  }, (request) => {
    const { findings } = request.body as { findings: InspectorFinding[] };
    const scored = findings.map(computeRiskFinding);
    return { findings: scored };
  });

  app.post("/v1/risk/summary", {
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    schema: {
      body: RiskScoreSchema,
      response: {
        200: Type.Object({
          totalFindings: Type.Integer(),
          critical: Type.Integer(),
          high: Type.Integer(),
          medium: Type.Integer(),
          low: Type.Integer(),
          none: Type.Integer(),
          averageRiskScore: Type.Integer(),
          overallRiskLevel: Type.String(),
        }),
      },
    },
  }, (request) => {
    const { findings } = request.body as { findings: InspectorFinding[] };
    const scored = findings.map(computeRiskFinding);
    const critical = scored.filter((f) => f.riskLevel === "CRITICAL").length;
    const high = scored.filter((f) => f.riskLevel === "HIGH").length;
    const medium = scored.filter((f) => f.riskLevel === "MEDIUM").length;
    const low = scored.filter((f) => f.riskLevel === "LOW").length;
    const none = scored.filter((f) => f.riskLevel === "NONE").length;
    const totalScore = scored.reduce((sum, f) => sum + f.riskScore, 0);
    const averageScore = scored.length > 0 ? Math.round(totalScore / scored.length) : 0;
    return {
      totalFindings: scored.length,
      critical,
      high,
      medium,
      low,
      none,
      averageRiskScore: averageScore,
      overallRiskLevel: classifyRisk(averageScore),
    };
  });

  app.post("/v1/compliance/evaluate", {
    preHandler: [requireApiKey, enforceUsageQuota("reports")],
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    schema: {
      body: ComplianceEvaluateSchema,
      response: {
        200: ComplianceEvaluateResponseSchema,
        400: Type.Object({ error: Type.String(), code: Type.String() }),
      },
    },
  }, async (request, reply) => {
    const { findings, framework } = request.body as { findings: InspectorFinding[]; framework: string };
    const normalizedFramework = framework.toUpperCase();
    if (normalizedFramework !== "NIST" && normalizedFramework !== "CNSA") {
      return reply.code(400).send({
        error: "framework must be NIST or CNSA",
        code: "invalid_framework",
      });
    }
    const evaluator =
      normalizedFramework === "CNSA" ? evaluateCNSACompliance : evaluateNISTCompliance;
    const results = findings.map((f) => ({
      ...f,
      compliance: evaluator(f),
    }));
    const compliant = results.filter((r) => r.compliance.compliant).length;
    const nonCompliant = results.length - compliant;
    return { framework: normalizedFramework, results, compliant, nonCompliant, total: results.length };
  });

  app.post("/v1/compliance/full-report", {
    preHandler: [requireApiKey, enforceUsageQuota("reports")],
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    schema: { body: RiskScoreSchema },
  }, (request) => {
    const { findings } = request.body as { findings: InspectorFinding[] };
    const frameworks = ["NIST", "CNSA"];
    const reports: Record<string, any> = {};
    for (const fw of frameworks) {
      const evaluator = fw === "CNSA" ? evaluateCNSACompliance : evaluateNISTCompliance;
      const results = findings.map((f) => ({ ...f, compliance: evaluator(f) }));
      const compliant = results.filter((r) => r.compliance.compliant).length;
      reports[fw] = {
        framework: fw,
        results,
        compliant,
        nonCompliant: results.length - compliant,
        total: results.length,
        complianceScore: results.length > 0 ? Math.round((compliant / results.length) * 100) : 100,
      };
    }
    return { reports, timestamp: new Date().toISOString() };
  });

  app.post("/v1/evidence/create", {
    // Appends to the shared SHA-256 chain, so it must not be anonymous or
    // unbounded. Storage is Postgres when configured, JSONL for local dev.
    preHandler: requireApiKey,
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: {
      body: EvidenceCreateSchema,
      response: {
        200: EvidenceCreateResponseSchema,
        413: EvidenceErrorResponseSchema,
        429: EvidenceErrorResponseSchema,
        503: ErrorResponseSchema,
      },
    },
  }, async (request, reply) => {
    const { scanResultHash, scanTarget, findingsCount, riskSummary } = request.body as {
      scanResultHash: string;
      scanTarget: string;
      findingsCount: number;
      riskSummary: object;
    };
    try {
      // QT-05: record the appending credential's org binding (when scoped)
      // so entries are attributable per tenant. Public reads never expose
      // raw entry data (see projectLedgerEntryForPublic); operator-key
      // appends carry no orgDid and remain attributable to the operator.
      const org = request.operatorAuth?.org;
      const orgId = org ? (org.kind === "address" ? org.address : org.did) : null;
      const ledger = await evidenceStore.append({
        scanResultHash,
        scanTarget,
        findingsCount,
        riskSummary,
        ...(orgId ? { orgDid: orgId } : {}),
        timestamp: new Date().toISOString(),
      }, { orgId });
      return { ledger };
    } catch (err) {
      if (err instanceof EvidencePayloadTooLargeError) {
        return reply.code(413).send({
          error: err.message,
          code: err.code,
        });
      }
      if (err instanceof EvidenceQuotaExceededError) {
        return reply.code(429).send({
          error: err.message,
          code: err.code,
          scope: err.scope,
          limit: err.limit,
        });
      }
      request.log.error({ err }, "evidence ledger append failed");
      return reply.code(503).send({
        error: "evidence ledger storage is unavailable",
        code: "evidence_store_unavailable",
      });
    }
  });

  app.post("/v1/evidence/verify", {
    // F5: a self-consistent entry triggers a full-chain re-hash. Throttle
    // per route well below the global budget so chain growth cannot be
    // turned into anonymous CPU/DB amplification.
    config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    schema: { body: EvidenceVerifySchema },
  }, async (request, reply) => {
    const { ledger } = request.body as {
      ledger: Partial<LedgerEntry> & { data: unknown; integrityHash: string };
    };
    if (typeof ledger.previousHash !== "string" || typeof ledger.chainIndex !== "number") {
      return {
        valid: false,
        reason: "malformed_entry",
        detail: "Ledger entry is missing chain metadata (previousHash/chainIndex)",
        expectedHash: null,
        providedHash: ledger.integrityHash,
      };
    }
    // Past the guard, previousHash/chainIndex are known strings/numbers.
    // `version` is included in the current integrity hash (and the legacy 1.0
    // formula is accepted only under the 1.0 marker). It is optional in the
    // verify schema for older clients, so default to the legacy marker — a
    // current-version entry always carries its version and hashes with it.
    const entry: Omit<LedgerEntry, "integrityHash"> = {
      version: typeof ledger.version === "string" ? ledger.version : LEGACY_LEDGER_VERSION,
      data: ledger.data,
      previousHash: ledger.previousHash,
      chainIndex: ledger.chainIndex,
    };
    try {
      assertEvidencePayloadBounds(entry.data);
    } catch (err) {
      if (err instanceof EvidencePayloadTooLargeError) {
        return reply.code(413).send({
          valid: false,
          reason: "payload_too_large",
          detail: err.message,
        });
      }
      throw err;
    }

    // 1. Re-compute the submitted entry's own integrity hash (supports legacy
    //    1.0 entries whose stored hash predates `version` being hashed).
    const recomputed = matchedIntegrityHash(entry, ledger.integrityHash);
    if (recomputed === null) {
      return {
        valid: false,
        reason: "integrity_hash_mismatch",
        expectedHash: computeIntegrityHash(entry),
        providedHash: ledger.integrityHash,
      };
    }

    let verified: Awaited<ReturnType<typeof evidenceStore.verifyBatched>>;
    let known: LedgerEntry | null;
    try {
      // 2. Validate the whole chain (tamper detection across history). With
      //    Postgres this is the shared chain, so a ledger issued by any
      //    instance verifies here — the old per-process array could not.
      verified = await verifyStoreBatched(evidenceStore);
      // 3. Confirm this entry still matches the chain record at its index.
      known = await evidenceStore.find(ledger.chainIndex);
    } catch (err) {
      request.log.error({ err }, "evidence ledger read failed");
      return reply.code(503).send({
        error: "evidence ledger storage is unavailable",
        code: "evidence_store_unavailable",
      });
    }

    const chainCheck = verified;
    if (!chainCheck.valid) {
      return {
        valid: false,
        reason: `chain_broken_at_index_${chainCheck.failedIndex}`,
        detail: chainCheck.reason,
      };
    }

    // QT-20/QT-59: verify the newest anchor published to EvidenceRegistry
    // against the fixed verified snapshot. The chain may have advanced since
    // that anchor was written, so require the anchored index to be at or below
    // the snapshot head and its hash to match the retained entry at that index
    // — not exact equality with the current head. Only enforced when the
    // registry is configured, but once configured a missing, ahead-of-local,
    // unretained or mismatched anchor fails closed: a DB-level principal can
    // rewrite the tail and recompute the chain, and only an externally
    // witnessed head can tell that apart from an intact one.
    //
    // QT-60 sequencing: the anchored entry must be looked up inside this fixed
    // verified snapshot (<= verifiedThroughIndex), never against rows appended
    // after the snapshot. An anchor ahead of the snapshot fails closed and is
    // retried on the next verification pass.
    let anchorMeta: {
      anchored_through_index: number;
      anchored_head_hash: string;
      unanchored_entries: number;
      fully_anchored: boolean;
      anchor_freshness: "current" | "unanchored_tail";
    } | null = null;
    if (anchorConfigured()) {
      let anchor: AnchorHead | null = null;
      try {
        anchor = await readLatestAnchor();
      } catch (err) {
        request.log.error({ err }, "evidence anchor read failed");
        return { valid: false, reason: "evidence_anchor_unavailable" };
      }
      if (!anchor) {
        return {
          valid: false,
          reason: "chain_head_not_anchored",
          detail: "No anchor has been published for the evidence chain head",
        };
      }
      const localHead = verified.head;
      const anchorWithinSnapshot =
        localHead !== null &&
        Number.isSafeInteger(anchor.chainIndex) &&
        anchor.chainIndex >= 0 &&
        verified.verifiedThroughIndex !== null &&
        anchor.chainIndex <= verified.verifiedThroughIndex;
      let anchoredEntry: LedgerEntry | null | undefined;
      if (anchorWithinSnapshot) {
        try {
          anchoredEntry = await evidenceStore.find(anchor.chainIndex);
        } catch (err) {
          request.log.error({ err }, "evidence anchor entry read failed");
          return reply.code(503).send({
            error: "evidence ledger storage is unavailable",
            code: "evidence_store_unavailable",
          });
        }
      }
      if (
        !localHead ||
        !Number.isSafeInteger(anchor.chainIndex) ||
        anchor.chainIndex < 0 ||
        anchor.chainIndex > localHead.chainIndex ||
        !anchoredEntry ||
        anchor.integrityHash !== anchoredEntry.integrityHash
      ) {
        let detail: string;
        if (!localHead) {
          detail = "The local chain has no entries to verify against the published anchor";
        } else if (!Number.isSafeInteger(anchor.chainIndex) || anchor.chainIndex < 0) {
          detail = "The published anchor index is invalid";
        } else if (anchor.chainIndex > localHead.chainIndex) {
          detail = "The published anchor is ahead of the local chain";
        } else if (
          verified.verifiedThroughIndex === null ||
          anchor.chainIndex > verified.verifiedThroughIndex
        ) {
          detail = "The published anchor is ahead of the verified snapshot";
        } else if (!anchoredEntry) {
          detail = "The published anchor index is not retained by the local chain";
        } else {
          detail = "The published anchor does not match the local chain at its index";
        }
        return {
          valid: false,
          reason: "chain_head_mismatch",
          detail,
        };
      }
      const unanchoredEntries = localHead.chainIndex - anchor.chainIndex;
      anchorMeta = {
        anchored_through_index: anchor.chainIndex,
        anchored_head_hash: anchor.integrityHash,
        unanchored_entries: unanchoredEntries,
        fully_anchored: unanchoredEntries === 0,
        anchor_freshness: unanchoredEntries === 0 ? "current" : "unanchored_tail",
      };
    }

    if (verified.verifiedThroughIndex === null) {
      return {
        valid: false,
        reason: "unknown_chain_index",
        detail: `No ledger entry exists in the verified snapshot at chainIndex ${ledger.chainIndex}`,
        snapshotThroughIndex: verified.snapshotThroughIndex,
        verifiedThroughIndex: verified.verifiedThroughIndex,
      };
    }
    if (ledger.chainIndex > verified.verifiedThroughIndex) {
      return {
        valid: false,
        reason: "entry_outside_verified_snapshot",
        detail: `Ledger entry chainIndex ${ledger.chainIndex} is beyond the verified snapshot through ${verified.verifiedThroughIndex}`,
        snapshotThroughIndex: verified.snapshotThroughIndex,
        verifiedThroughIndex: verified.verifiedThroughIndex,
      };
    }

    if (known && known.integrityHash !== ledger.integrityHash) {
      return {
        valid: false,
        reason: "entry_not_in_chain",
        detail: "Entry does not match the chain record at its index",
      };
    }
    if (!known) {
      return {
        valid: false,
        reason: "unknown_chain_index",
        detail: `No ledger entry exists at chainIndex ${ledger.chainIndex}`,
      };
    }

    return {
      valid: true,
      expectedHash: recomputed,
      providedHash: ledger.integrityHash,
      chainLength: verified.chainLength,
      snapshotThroughIndex: verified.snapshotThroughIndex,
      verifiedThroughIndex: verified.verifiedThroughIndex,
      ...(anchorMeta ?? {}),
    };
  });

  app.get("/v1/evidence/ledger", {
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
  }, async (request, reply) => {
    const query = request.query as { limit?: string };
    const parsedLimit = Number.parseInt(query.limit ?? "50", 10);
    const limit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 200) : 50;
    try {
      // QT-05: this is a public-read surface over a GLOBAL chain whose entry
      // data contains other tenants' scan targets and risk summaries. The
      // default view is a hash/count projection; only an unbound operator
      // key (full-admin credential) receives complete entry data. Reads are
      // paginated (listRecent) and chain verification is cached by
      // (count, head) instead of re-hashing the whole chain per request.
      const presented = request.headers["x-api-key"];
      const fullView = isUnboundOperatorKey(typeof presented === "string" ? presented : undefined);
      const [recent, check] = await Promise.all([
        evidenceStore.listRecent(limit),
        verifyChainCached(),
      ]);
      const ordered = [...recent].reverse();
      return {
        mode: evidenceStore.mode,
        view: fullView ? "operator" : "public",
        valid: check.valid,
        reason: check.reason ?? null,
        failedIndex: check.failedIndex ?? null,
        chainLength: check.chainLength,
        entries: fullView ? ordered : ordered.map(projectLedgerEntryForPublic),
        timestamp: new Date().toISOString(),
      };
    } catch (err) {
      request.log.error({ err }, "evidence ledger list failed");
      return reply.code(503).send({
        error: "evidence ledger storage is unavailable",
        code: "evidence_store_unavailable",
      });
    }
  });

  app.post("/v1/roadmap/generate", {
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    schema: { body: RiskScoreSchema },
  }, async (request) => {
    const { findings, dailyRate } = request.body as { findings: InspectorFinding[]; dailyRate?: number };
    // QT-14: schema enforces >=0; this guard keeps the handler honest even
    // if reached without schema validation (bare-app registrations).
    const rate = typeof dailyRate === "number" && Number.isFinite(dailyRate) && dailyRate > 0 ? dailyRate : 1500;
    const scored = findings.map(computeRiskFinding);
    const broken = scored.filter((f) => f.riskLevel === "CRITICAL");
    const weakened = scored.filter((f) => f.riskLevel === "HIGH");
    const medium = scored.filter((f) => f.riskLevel === "MEDIUM");
    const safe = scored.filter((f) => f.riskLevel === "NONE" || f.riskLevel === "LOW");

    // QT-109: an empty phase has no work to plan, so it must contribute zero
    // days and zero cost. Previously Math.max(1, ...) gave every empty phase
    // at least one day, so even an already-safe inventory produced cost.
    const phaseDays = (count: number, daysPerFinding: number): number =>
      count === 0 ? 0 : Math.max(1, count * daysPerFinding);

    const phases = [
      {
        phase: 1,
        title: "Critical: Replace Broken Cryptography",
        findings: broken,
        estimatedDays: phaseDays(broken.length, 3),
        priority: "CRITICAL",
      },
      {
        phase: 2,
        title: "High: Strengthen Weakened Algorithms",
        findings: weakened,
        estimatedDays: phaseDays(weakened.length, 2),
        priority: "HIGH",
      },
      {
        // R2 fix: MEDIUM findings (typically WEAKENED penalty 25 + HNDL
        // exposure) were silently dropped while summary.totalFindings still
        // counted them. They get their own review phase between HIGH and LOW.
        phase: 3,
        title: "Medium: Review Weakened Cryptography",
        findings: medium,
        estimatedDays: phaseDays(medium.length, 1),
        priority: "MEDIUM",
      },
      {
        phase: 4,
        title: "Standard: Validate Safe Algorithms",
        findings: safe,
        estimatedDays: phaseDays(safe.length, 0.5),
        priority: "LOW",
      },
    ];
    const totalDays = phases.reduce((sum, p) => sum + p.estimatedDays, 0);
    const totalCost = totalDays * rate;
    return {
      phases,
      summary: {
        totalFindings: scored.length,
        totalDays,
        totalCost,
        dailyRate: rate,
        completionDate: new Date(Date.now() + totalDays * 86400000).toISOString(),
      },
    };
  });

  app.get("/v1/stats", {
    // Audit M-7: only keyed target hashes are stored, never the absolute
    // resolved filesystem paths of scanned directories.
    //
    // QT-104: scan history is deployment-wide (it carries no org ownership),
    // so an org-bound tenant key must not read it. requireApiKey resolves the
    // credential, then requireOperatorKey refuses tenant credentials with 403.
    preHandler: [requireApiKey, requireOperatorKey],
  }, async (request, reply) => {
    let totals: { totalScans: number; totalFindings: number };
    let retention: {
      maxEntries: number;
      rollingWindow: boolean;
      oldestEntryAt: string | null;
    };
    let scanHistory: ScanHistoryEntry[];
    try {
      [totals, retention, scanHistory] = await Promise.all([
        scanHistoryStore.stats(),
        scanHistoryStore.retention(),
        scanHistoryStore.list(500),
      ]);
    } catch (err) {
      request.log.error({ err }, "scan history read failed");
      reply.code(503);
      return { error: "scan history storage is unavailable", code: "scan_history_unavailable" };
    }
    // QT-15: riskLevels/complianceScores used to be fabricated constants
    // (all-zero / 100) — scan history stores only per-scan finding counts,
    // so honest per-severity or per-framework aggregates cannot be derived
    // here. Removed rather than reported as real metrics.
    //
    // QT-104: rows older than `retention.maxEntries` are pruned, so these
    // counters describe the RETAINED window, not lifetime totals. They are
    // named and labelled accordingly; `retention` states the bound and the
    // oldest retained timestamp.
    return {
      // QT-104 compatibility: totalScans/totalFindings were part of the public
      // stats contract (the production canary depends on totalScans). Keep
      // them as aliases for the retained-window counters; retention and the
      // retained* names make their bounded meaning explicit.
      totalScans: totals.totalScans,
      totalFindings: totals.totalFindings,
      retainedScans: totals.totalScans,
      retainedFindings: totals.totalFindings,
      scope: "deployment",
      retention,
      historyPersistent: scanHistoryStore.mode === "postgres",
      scanHistory,
      timestamp: new Date().toISOString(),
    };
  });
}
