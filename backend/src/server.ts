
import fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import swagger from "@fastify/swagger";
import swaggerUi from "@fastify/swagger-ui";
import { TypeBoxTypeProvider } from "@fastify/type-provider-typebox";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import * as dotenv from "dotenv";
import { Redis } from "ioredis";
import { configuredSharedRedisUrl } from "./services/shared-redis.js";
import { startIndexer, stopIndexer, pool as pgPool } from "./services/indexer.js";
import { verifyRpcChainIds } from "./services/rpc-pool.js";
import { fetchWithRetry } from "./services/upstream.js";
import { randomUUID } from "node:crypto";
import {
  ScanHistoryOperationConflictError,
  appendScanHistory,
  hashScanTarget,
  resolveScanOperationIdentity,
  scanOperationPrincipal,
} from "./services/scan-history-store.js";
import { registerScannerRoutes } from "./routes/scanner.js";
import { registerDependencyRoutes } from "./routes/dependencies.js";
import { registerEngineRoutes } from "./routes/engine.js";
import { registerAiMigrationRoutes } from "./routes/ai-migration.js";
import { registerEnterpriseRoutes } from "./routes/enterprise.js";
import { registerBillingRoutes } from "./routes/billing.js";
import { registerRelayRoutes } from "./routes/relay.js";
import { registerGPURoutes } from "./services/gpu-service.js";
import { registerHealthRoutes } from "./routes/health.js";
import { registerReadRoutes } from "./routes/read.js";
import { registerWriteRoutes } from "./routes/write.js";
import { registerCertifyRoutes } from "./routes/certify.js";
import { registerAssuranceRoutes } from "./routes/assurance.js";
import { registerWebhookRoutes } from "./routes/webhooks.js";
import { startOutboxWorker, stopOutboxWorker } from "./services/webhook.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { gracefulShutdown, presentedKeyBucketForRateLimit, requireApiKey } from "./middleware/auth.js";
import {
  applyProxiedRouteGuards,
  isMeteredProxiedRoute,
} from "./middleware/scanner-proxy-guards.js";
import { meteredOrgId } from "./middleware/metering.js";
import {
  PROXY_ACCOUNTING_SECRET_ENV,
  createProxyAccountingToken,
} from "./services/proxy-accounting.js";
import { initSentry, registerSentryHooks } from "./plugins/sentry.js";
import { registerJsonBodyParser } from "./plugins/json-body-parser.js";
import { registerMetrics } from "./plugins/metrics.js";
import { registerAuditLog } from "./plugins/audit.js";
import { securityEventSink } from "./services/security-events.js";
import { CORS_ORIGINS, allContractsConfigured } from "./config.js";
import { assertEnterpriseConfig } from "./services/enterprise-config.js";
import { assertRuntimeConfig } from "./services/runtime-config.js";
import { TenantPersistenceConflictError, tenantStore } from "./services/tenant-store.js";
import { verifyAccessToken } from "./services/enterprise-auth.js";
import { resolveRateLimitMax } from "./services/rate-limit-config.js";
import { installErrorHandler } from "./services/error-handler.js";

dotenv.config({ quiet: true });
initSentry();

function readPackageVersion(): string {
  try {
    return (JSON.parse(readFileSync(fileURLToPath(new URL("../package.json", import.meta.url)), "utf8")) as { version: string }).version;
  } catch {
    // Serverless bundles may not trace package.json; the version is only used
    // for API metadata, so a missing file must not take the process down.
    return process.env.QTRUST_VERSION ?? "0.0.0";
  }
}

const PACKAGE_VERSION: string = readPackageVersion();

/**
 * QT-04: resolve how much of the proxy chain Fastify may trust.
 *
 * Without this the TCP peer is `request.ip`, so when the API sits behind a
 * tunnel or an edge proxy (Cloudflare, Vercel, nginx) every caller in the
 * world collapses into one address: unrelated customers share a rate-limit
 * bucket and one noisy client earns a 429 for everybody else.
 *
 * The default is `false`. Trusting a forwarded header on a directly
 * reachable socket lets any client spoof `X-Forwarded-For` and mint itself a
 * fresh bucket per request, so operators opt in and say how far to trust:
 *   QTRUST_TRUST_PROXY=1           the whole chain (only when the port itself
 *                                  is not directly reachable)
 *   QTRUST_TRUST_PROXY=2           that many hops from the socket
 *   QTRUST_TRUST_PROXY=10.0.0.0/8  proxy-addr source list (CIDRs/addresses)
 */
export function resolveTrustProxy(): boolean | number | string {
  // Vercel terminates TLS itself and the lambda port is not publicly
  // reachable, so the forwarded chain is the only usable client address there.
  if (process.env.VERCEL) return true;
  const raw = (process.env.QTRUST_TRUST_PROXY ?? "").trim();
  if (!raw || raw === "0" || raw.toLowerCase() === "false") return false;
  if (raw === "1" || raw.toLowerCase() === "true") return true;
  const hops = Number(raw);
  if (Number.isInteger(hops) && hops > 0) return hops;
  // Anything else is a proxy-addr source list (CIDRs / bare addresses).
  return raw;
}

/**
 * QT-04: the rate-limit bucket key.
 *
 * Three components, all required:
 *   address  — the caller, once trust-proxy is configured correctly above
 *   route    — the REGISTERED ROUTE PATTERN, never the literal path
 *   bucket   — the presented credential's stable bucket (presentedKeyBucket)
 *
 * The route component is the security fix. Keying on the literal path gave
 * every value of a path parameter its own bucket, so `/v1/assets/0xaaa…` and
 * `/v1/assets/0xbbb…` never shared a counter and a per-route limit could be
 * walked around indefinitely, one parameter value at a time.
 * `request.routeOptions.url` is the pattern Fastify matched
 * (`/v1/assets/:id`), so every value collapses into the limit the route
 * actually declares.
 *
 * Unmatched requests (404s) have no pattern; they fall back to the path so a
 * probe of random URLs is still counted somewhere rather than sharing one
 * global bucket with legitimate traffic.
 */
function verifiedBearerBucket(request: FastifyRequest): string | null {
  const authorization = request.headers.authorization;
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) return null;
  const token = authorization.slice("Bearer ".length).trim();
  if (!token) return null;
  try {
    // Signature, issuer, expiry and the process-local revocation set are
    // verified synchronously on the request hot path. Shared-Redis revocation
    // is still enforced by the route auth preHandler; this bucket only needs a
    // trustworthy, stable identity, never the raw token.
    const claims = verifyAccessToken(token);
    if (
      !claims ||
      typeof claims.orgId !== "string" ||
      claims.orgId.length === 0 ||
      typeof claims.sub !== "string" ||
      claims.sub.length === 0
    ) {
      return null;
    }
    return `jwt:${claims.orgId}:${claims.sub}`;
  } catch {
    return null;
  }
}

export async function rateLimitKey(request: FastifyRequest): Promise<string> {
  const pattern = request.routeOptions?.url;
  const route =
    typeof pattern === "string" && pattern.length > 0
      ? pattern
      : (request.url.split("?")[0] ?? request.url);
  const apiBucket = await presentedKeyBucketForRateLimit(request);
  const credentialBucket =
    apiBucket !== "anon" && apiBucket !== "k?"
      ? apiBucket
      : (verifiedBearerBucket(request) ?? apiBucket);
  return `${request.ip}:${route}:${credentialBucket}`;
}

/**
 * Serverless hosts (Vercel) set VERCEL=1. In that mode the module only builds
 * the Fastify app; it never binds a port or starts the background indexer.
 * The same applies when QTRUST_SERVERLESS=1 is set explicitly.
 */
const IS_SERVERLESS = Boolean(process.env.VERCEL) || process.env.QTRUST_SERVERLESS === "1";

/** QT-80: hosted scanner proxy body cap (matches the server JSON bodyLimit). */
const MAX_HOSTED_PROXY_BODY_BYTES = 1 * 1024 * 1024;

let redisClient: Redis | null = null;
let processHandlersInstalled = false;

/**
 * Build (but do not start) the Q-Trust API.
 *
 * Extracted from the previous top-level script so serverless entrypoints can
 * reuse the exact same plugin/route graph. Standalone `node dist/server.js`
 * still builds and starts the HTTP listener plus the on-chain indexer.
 */
export async function buildServer(): Promise<FastifyInstance> {
  // Fail closed in every runtime path (standalone and serverless): production
  // must inject real JWT/KMS/webhook secrets before any route is registered.
  assertEnterpriseConfig();
  // QT-76: malformed limits/RPC/provider/indexer settings fail at boot rather
  // than during a request or background worker.
  assertRuntimeConfig();
  // ajv coerceTypes:false — Mission 3 Phase 7: Fastify's default scalar
  // coercion silently turns `code: 42` into "42" before schema validation,
  // so mistyped JSON is scanned instead of rejected. Strict types at the
  // boundary; full suite verifies no route depended on coercion.
  const server = fastify({
    // QT-36: structured logger redacts credential-bearing headers/paths
    // before they reach stdout/log aggregation (pino redact).
    logger: {
      redact: {
        paths: [
          "req.headers.authorization",
          "req.headers['x-api-key']",
          "req.headers['x-qtrust-api-key']",
          "req.headers['x-qtrust-session']",
          "req.headers.cookie",
          "req.headers['x-qtrust-proxy-accounting']",
          "res.headers['set-cookie']",
          "headers.authorization",
          "headers['x-api-key']",
        ],
        censor: "[redacted]",
      },
    },
    bodyLimit: 1 * 1024 * 1024,
    // QT-51: removeAdditional:false — Fastify's AJV default silently strips
    // properties a schema forbids with additionalProperties:false. That made an
    // "unknown body fields are rejected" requirement unenforceable: the
    // handler never sees the field and cannot refuse it. With removal off an
    // unknown property is a validation error (400) instead of a silent drop.
    ajv: { customOptions: { coerceTypes: false, removeAdditional: false } },
    // QT-04: behind a tunnel/edge proxy the socket peer is the proxy, so
    // request.ip is identical for every caller unless the forwarded chain is
    // trusted. Off by default — see resolveTrustProxy().
    //
    // The cast covers a gap in Fastify's published typings: fastify.d.ts:152
    // declares trustProxy as boolean | string | string[], but the runtime
    // hands the value to proxy-addr, whose compileTrust() handles
    // `typeof val === "number"` as "trust this many hops" (Fastify documents
    // the integer form). Without the cast the options object stops matching
    // the plain-HTTP overload and TypeScript resolves the call to the
    // Http2SecureServer overload, which poisons the instance type for every
    // register*Routes() call below.
    trustProxy: resolveTrustProxy() as boolean | string | string[],
  }).withTypeProvider<TypeBoxTypeProvider>();

  installErrorHandler(server);

  // QT-79: keep Fastify's secure JSON parsing (__proto__ / constructor
  // poisoning rejected) and retain exact raw bytes only for the billing
  // webhook, which signs the bytes the provider sent.
  registerJsonBodyParser(server);

  // F-06 durability: hydrate the in-memory TenantStore from the PostgreSQL
  // snapshot when a database is configured, and flush state changes before a
  // response is sent so a restart does not lose tenant data.
  // QT-98: fail startup when persistence hydration rejects (for example a
  // privileged DB role or a failed normalized RLS check). Continuing in-memory
  // would acknowledge tenant writes that are not durable and could fall back to
  // the global cross-tenant snapshot.
  if (await tenantStore.hydrateFromPostgres()) {
    server.log.info("TenantStore hydrated from PostgreSQL snapshot");
  }
  // False positive: @fastify/rate-limit is registered globally below for every
  // route (120 req/min default); this hook persists internal tenant state and
  // is not a user-facing route handler.
  // codeql[js/missing-rate-limiting]
  server.addHook("onSend", async (request, reply, payload) => {
    // QT-77: liveness must not wait on tenant persistence. /health is the
    // container probe and must answer even when Postgres is slow or down.
    if (request.url.split("?")[0] === "/health") return payload;
    try {
      await tenantStore.flush();
    } catch (err) {
      if (err instanceof TenantPersistenceConflictError) {
        server.log.error(
          { err, expectedVersion: err.expectedVersion, actualVersion: err.actualVersion },
          "TenantStore snapshot conflict — refusing to overwrite newer state; rehydrate required",
        );
      } else {
        server.log.warn({ err }, "TenantStore flush failed (state not yet durable)");
      }
      // QT-47: a rejected flush means the resulting state could not be
      // confirmed durable. The handler already changed in-memory state and a
      // later request can flush it, so this outcome is ambiguous: do not tell
      // the client to retry blindly, since that can duplicate the effect. Only
      // replace a successful mutation response; preserve reads and
      // pre-existing errors.
      const status = reply.statusCode;
      const acknowledgedWrite =
        request.method !== "GET" && request.method !== "HEAD" && status >= 200 && status < 300;
      if (acknowledgedWrite) {
        const body = JSON.stringify({
          error: "state_not_durable",
          message:
            "The request was processed, but the outcome is ambiguous: the resulting state could not be confirmed durable. Verify the resource before retrying; do not retry automatically.",
        });
        reply.code(503).type("application/json; charset=utf-8");
        return body;
      }
    }
    return payload;
  });
  // False positive: global rate limiting is registered below; onClose is a
  // lifecycle hook, not a route handler.
  // codeql[js/missing-rate-limiting]
  server.addHook("onClose", async () => {
    try {
      await tenantStore.flush();
    } catch {
      // best-effort on shutdown
    }
    try {
      await securityEventSink.close();
    } catch {
      // best-effort on shutdown
    }
  });

  if (!processHandlersInstalled) {
    processHandlersInstalled = true;
    process.on("unhandledRejection", (reason) => {
      // QT-33: a swallowed rejection hides corrupt state. Standalone exits
      // fail-fast (same as uncaughtException below) so the supervisor can
      // restart cleanly; a serverless instance only logs — exiting would
      // turn one handler-scoped rejection into a cold-start outage.
      if (!IS_SERVERLESS) {
        server.log.error({ err: reason }, "Unhandled promise rejection — exiting");
        process.exit(1);
      }
      server.log.error({ err: reason }, "Unhandled promise rejection — keeping process alive");
    });
    if (!IS_SERVERLESS) {
      process.on("uncaughtException", (err) => {
        server.log.error({ err }, "Uncaught exception — exiting");
        process.exit(1);
      });
    }
  }

  const redisUrl = configuredSharedRedisUrl();
  let redis: Redis | null = null;
  if (redisUrl) {
    try {
      redis = new Redis(redisUrl, {
        lazyConnect: true,
        connectTimeout: 2_000,
        maxRetriesPerRequest: 1,
        enableOfflineQueue: false,
        retryStrategy: (attempt) => Math.min(attempt * 250, 5_000),
      });
      // ioredis emits connection errors asynchronously; always attach a
      // listener so a transient Redis outage cannot become an uncaught error.
      redis.on("error", (err) => {
        server.log.warn({ err }, "Redis unavailable");
      });
      redis.connect().catch(() => {
        server.log.warn("Redis unavailable at startup; Redis-backed features will retry on demand");
      });
    } catch (err) {
      server.log.warn({ err }, "Redis client initialization failed");
      redis = null;
    }
  }
  redisClient = redis;
  if (!redis && process.env.NODE_ENV === "production") {
    server.log.warn(
      "Redis is not configured (QTRUST_REDIS_URL): rate limiting, billing webhook replay protection and JWT revocation use process-local state — single-instance deployments only",
    );
  }

  // REG-14: API returns JSON, not HTML — CSP false is intentional for /docs Swagger UI.
  // Frontend (Next.js) enforces strict CSP via next.config.js (QTRUST-014).
  await server.register(helmet, { contentSecurityPolicy: false, hsts: { maxAge: 15552000 } });
  server.register(cors, { origin: CORS_ORIGINS.includes("*") ? true : CORS_ORIGINS, methods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"] });

  const rateLimitMax = resolveRateLimitMax(process.env);
  const rateLimitOptions = {
    max: rateLimitMax,
    timeWindow: "1 minute",
    // Per-route buckets. The default key is the caller IP only, which made
    // every request from the shared tunnel count against the lowest route
    // limit (scan was 30/min): ordinary page reads and health checks could
    // exhaust the scan budget and trigger 429 storms through the tunnel.
    // The credential is the third component, so a caller presenting a key is
    // counted on its own and never starved by (or pooled with) anonymous
    // traffic from the same address.
    //
    // QT-04: the middle component is the REGISTERED ROUTE PATTERN, not the
    // literal request path. Keying on the path let a caller mint a fresh
    // bucket for every value of a path parameter — /v1/assets/0xaaa… and
    // /v1/assets/0xbbb… were unrelated buckets, so a per-route limit could be
    // bypassed indefinitely by walking the parameter. The plugin passes only
    // the request to this generator and inherits it into every per-route
    // limit, so this one definition covers the whole surface.
    keyGenerator: (request: FastifyRequest) => rateLimitKey(request),
    // Redis is shared across API replicas when explicitly configured. A Redis
    // storage error must never silently disable abuse protection, so limiter
    // errors fail closed in every environment. The Redis client's error
    // listener logs the underlying failure.
    ...(redis ? {
      redis,
      skipOnError: false,
    } : {}),
  };
  if (rateLimitMax === 0) {
    server.register(rateLimit, { global: false });
  } else {
    server.register(rateLimit, rateLimitOptions);
  }

  registerSentryHooks(server);
  registerMetrics(server);
  registerAuditLog(server);

  await server.register(swagger, {
    openapi: { info: { title: "Q-Trust API", version: PACKAGE_VERSION, description: "Q-Trust supply-chain verification API." }, servers: [{ url: process.env.QTRUST_PUBLIC_URL ?? "http://localhost:3001" }] },
  });
  await server.register(swaggerUi, { routePrefix: "/docs" });

  // REG-18: /docs (Swagger UI) and the raw OpenAPI JSON map the whole API
  // surface for anyone — in production they are gated behind the same API-key
  // middleware. Set QTRUST_DOCS_PUBLIC=true to publish the reference instead
  // (the frontend header links to it); local dev stays open either way.
  const docsPublic = process.env.QTRUST_DOCS_PUBLIC === "true";
  if (process.env.NODE_ENV === "production" && !docsPublic) {
    server.addHook("onRequest", async (request, reply) => {
      const url = request.url.split("?")[0];
      if (url === "/docs" || url.startsWith("/docs/") || url === "/documentation" || url.startsWith("/documentation/")) {
        const verdict = await requireApiKey(request, reply);
        if (verdict !== undefined) return reply;
      }
    });
  }

  // Hosted deployments keep the Python inspector and the ML model server on
  // the operator machine. When QTRUST_SCANNER_PROXY_URL is set, the scanner
  // and GPU routes are transparently forwarded there (the caller's API key is
  // preserved so the upstream enforces the same policy). The evidence ledger
  // is NOT proxied: it lives in Postgres and runs in-process on every
  // instance, so a ledger created anywhere verifies everywhere.
  //
  // Guard: only proxy from a hosted runtime. The local Docker API shares the
  // same .env (which carries the public tunnel URL for the Vercel deploy), so
  // without this check the local API would forward /v1/scan/* to its own
  // public tunnel and loop back into itself until the rate limiter stops it.
  const isHostedRuntime =
    process.env.QTRUST_SERVERLESS === "1" || Boolean(process.env.VERCEL);
  const scannerProxy = isHostedRuntime
    ? (process.env.QTRUST_SCANNER_PROXY_URL ?? "").replace(/\/$/, "")
    : "";
  if (scannerProxy) {
    server.addHook("preHandler", async (request, reply) => {
      const path = request.url.split("?")[0] ?? "";
      // QT-80: only registered host-compute routes are proxied, and the same
      // auth/authorization/quota guards as local mode run BEFORE forwarding.
      // In-process routes (repo/snippet/dependency discovery) and unknown
      // paths fall through to normal local routing.
      if (!(await applyProxiedRouteGuards(request, reply))) return;
      if (reply.sent) return reply;
      const rawBody = (request as FastifyRequest & { rawBody?: string }).rawBody;
      const bodyToForward =
        rawBody !== undefined
          ? rawBody
          : request.body === undefined
            ? undefined
            : JSON.stringify(request.body);
      if (
        bodyToForward !== undefined &&
        Buffer.byteLength(bodyToForward, "utf8") > MAX_HOSTED_PROXY_BODY_BYTES
      ) {
        return reply.code(413).send({
          error: "Request body too large for the hosted scanner proxy",
          code: "payload_too_large",
        });
      }
      // QT-80: metering happens only at the upstream route. This token is a
      // signed operation identity (never a quota bypass) shared across all
      // retry attempts of this one inbound request.
      const meteredRoute = isMeteredProxiedRoute(request);
      const meteredOrg = meteredRoute ? meteredOrgId(request) : null;
      let accountingToken: string | undefined;
      if (meteredOrg) {
        const secret = process.env[PROXY_ACCOUNTING_SECRET_ENV]?.trim() ?? "";
        if (secret) {
          accountingToken = createProxyAccountingToken(
            {
              orgId: meteredOrg,
              metric: "scans",
              method: request.method,
              url: request.url,
              body: request.body,
              keyFingerprint: request.operatorAuth?.keyFingerprint ?? "",
            },
            secret,
          );
        }
      }
      // QT-105: authenticate before deriving the operation namespace. The
      // upstream still re-validates the same credential, but the hosted layer
      // must not use anything from an unverified caller as an idempotency
      // scope, and must not forward a caller-chosen operation id.
      const verdict = await requireApiKey(request, reply);
      if (verdict !== undefined) return reply;
      try {
        const headers: Record<string, string> = { "content-type": "application/json", accept: "application/json" };
        // Forward every credential header the backend can authenticate from.
        // Never forward cookies or arbitrary client headers.
        for (const name of ["x-api-key", "authorization", "x-qtrust-session", "x-qtrust-api-key"]) {
          const value = request.headers[name];
          if (typeof value === "string" && value) headers[name] = value;
        }
        // QT-105: one operation id per INBOUND request, generated before the
        // retry loop. Every tunnel retry of this request therefore shares it,
        // so a scan the origin applied but whose response was lost cannot add
        // a second history row when the retry succeeds.
        const rawOperationId = randomUUID();
        // The upstream is the operator-side instance of this same backend, and
        // it records its own history row. Forwarding the server-generated raw
        // id lets both layers derive the same principal-scoped key and
        // converge on one row when they share the Postgres store. Any
        // client-supplied value is overwritten, never trusted.
        headers["x-qtrust-operation-id"] = rawOperationId;
        const operation = resolveScanOperationIdentity(
          scanOperationPrincipal(request.operatorAuth),
          request.method,
          path,
          rawOperationId,
          request.body,
        );
        // Always server-generated; any caller-supplied value was never copied
        // above and is therefore ignored. The header name is the literal wire
        // name of PROXY_ACCOUNTING_HEADER (asserted by the QT-80 integration
        // tests): a literal property lets static analysis prove the key is
        // constant instead of seeing a computed write.
        const upstreamHeaders: Record<string, string> = accountingToken
          ? { ...headers, "x-qtrust-proxy-accounting": accountingToken }
          : headers;
        const upstream = await fetchWithRetry(`${scannerProxy}${request.url}`, {
          method: request.method,
          headers: upstreamHeaders,
          body: bodyToForward,
        }, {
          // Without a shared accounting secret an ambiguous tunnel failure
          // cannot be retried safely for a metered tenant request: the
          // upstream may already have charged once. Single-attempt keeps the
          // at-most-once charging guarantee; direct backend calls are
          // unaffected. With the secret, signed operation ids make retries
          // idempotent.
          attempts: meteredOrg && !accountingToken ? 1 : 3,
          timeoutMs: 45_000,
          onRetry: ({ attempt, status }) =>
            server.log.warn({ attempt, status, path }, "Scanner proxy retrying after tunnel failure"),
        });
        const body = Buffer.from(await upstream.arrayBuffer());
        const upstreamType = upstream.headers.get("content-type") ?? "";
        // A dead quick tunnel answers 502/530 with a Cloudflare HTML page. Pass
        // that through and the browser renders "Error 1033" inside the scanner;
        // report a typed outage instead so the UI can show a retry state.
        const tunnelDown =
          (upstream.status >= 520 && upstream.status <= 530) ||
          upstream.status === 502 || upstream.status === 503 || upstream.status === 504 ||
          (upstream.status !== 200 && upstreamType.includes("text/html"));
        if (tunnelDown) {
          server.log.warn({ status: upstream.status, type: upstreamType }, "Scanner proxy upstream unavailable");
          return reply.code(503).send({
            error: "Local compute bridge is offline — the scanner and GPU routes run on the operator machine and its tunnel is not reachable right now.",
            code: "scanner_unavailable",
            upstream_status: upstream.status,
          });
        }
        // Proxied scans never reach the in-process route body, so record them
        // here; otherwise /v1/stats would only count the scans that run on
        // this instance and the production totals would undercount.
        if (request.method === "POST" && path.startsWith("/v1/scan/") && upstream.status === 200) {
          try {
            const parsed = JSON.parse(body.toString("utf8")) as { findings?: unknown };
            const findings = Array.isArray(parsed?.findings) ? parsed.findings.length : 0;
            const target = (request.body as { target?: unknown; directory?: unknown } | undefined)?.target
              ?? (request.body as { directory?: unknown } | undefined)?.directory;
            await appendScanHistory({
              targetHash: hashScanTarget(typeof target === "string" ? target : path),
              type: path.slice("/v1/scan/".length),
              timestamp: new Date().toISOString(),
              count: findings,
            }, 2_000, {
              operationId: operation.operationId,
              operationNamespace: operation.operationNamespace,
              requestHash: operation.requestHash,
            });
          } catch (err) {
            if (err instanceof ScanHistoryOperationConflictError) {
              return reply.code(409).send({
                error: err.message,
                code: "scan_operation_conflict",
              });
            }
            server.log.warn({ err, path }, "proxied scan history append failed");
          }
        }
        reply
          .code(upstream.status)
          .header("content-type", upstreamType || "application/json")
          .send(body);
        return reply;
      } catch (err) {
        server.log.warn({ err }, "Scanner proxy unavailable");
        return reply.code(503).send({ error: "Scanner backend unavailable", code: "scanner_unavailable" });
      }
    });
  }

  // Route plugins — each is a Fastify plugin with its own schemas and per-route limits.
  await registerHealthRoutes(server);
  await registerReadRoutes(server);
  await registerWriteRoutes(server);
  await registerCertifyRoutes(server);
  await registerAssuranceRoutes(server);
  await registerRelayRoutes(server);
  registerScannerRoutes(server);
  await registerDependencyRoutes(server);
  await registerEngineRoutes(server);
  await registerAiMigrationRoutes(server);
  await registerEnterpriseRoutes(server);
  await registerBillingRoutes(server);
  await server.register(registerGPURoutes);
  await registerWebhookRoutes(server, redis);
  await registerAuthRoutes(server);

  return server;
}

const isStandalone = !IS_SERVERLESS && process.env.QTRUST_STANDALONE !== "0";

if (isStandalone) {
  const start = async () => {
    assertEnterpriseConfig();
    const server = await buildServer();
    try {
      if (process.env.NODE_ENV === "production" && !process.env.QTRUST_SCAN_ALLOWED_ROOTS) {
        server.log.error("Refusing to start: QTRUST_SCAN_ALLOWED_ROOTS is required in production");
        process.exit(1);
      }
      const chainChecks = await verifyRpcChainIds();
      const mismatched = chainChecks.filter((check) => check.mismatched);
      for (const check of mismatched) {
        server.log.error(
          { endpoint: check.endpoint, found: check.chainId, expected: check.expectedChainId },
          "RPC endpoint chain ID mismatch — endpoint disabled",
        );
      }
      if (chainChecks.length > 0 && mismatched.length === chainChecks.length) {
        throw new Error(
          `All configured RPC endpoints report a chain ID other than ${chainChecks[0]!.expectedChainId}`,
        );
      }
      await startIndexer();
      startOutboxWorker({ resetStopping: true });
      if (!allContractsConfigured()) {
        server.log.warn(
          "Contract addresses are NOT configured (0x0). On-chain read/write and the indexer are DISABLED — scans/plans still work against local data. Run deploy-contracts.ps1 or set the QTRUST_*_ADDRESS env vars to enable on-chain features."
        );
      }
      // QT-33: register shutdown handlers BEFORE listen()/startIndexer() so
      // a signal arriving during startup also closes cleanly instead of
      // leaving a half-bound listener.
      gracefulShutdown(server, "SIGTERM", async () => {
        await stopIndexer();
        await stopOutboxWorker();

        if (redisClient) { try { await redisClient.quit(); } catch {} }
        if (pgPool) { await pgPool.end(); }
      });
      await server.listen({ port: Number(process.env.PORT) || 3001, host: "0.0.0.0" });
      server.log.info({ address: server.server.address() }, "Server listening");
    } catch (err) { server.log.error(err); process.exit(1); }
  };
  await start();
}

// The Vercel project carries the Fastify framework preset, whose lambda wraps
// this module and requires a default function/server export (it receives no
// traffic — routes send /api/* to api/index.mjs — but an invalid export fails
// the whole deployment at boot). Under serverless the IS_SERVERLESS guard
// above keeps this module from ever binding a port.
export default buildServer;
