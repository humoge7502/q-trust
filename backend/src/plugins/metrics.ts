/**
 * Prometheus metrics for the Q-Trust backend.
 *
 * Exposes default Node.js process metrics plus an HTTP request duration
 * histogram labelled by route, method and status code, served at /metrics
 * (deliberately NOT under /v1 so scrapers never hit versioned routes).
 *
 * Dependency-light: prom-client only. The plugin is applied directly to the
 * root Fastify instance (no encapsulation) so hooks cover every route.
 */
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import client from "prom-client";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { requireApiKey, requireOperatorKey } from "../middleware/auth.js"; // REG-18

const registry = new client.Registry();

const REQUEST_START = Symbol("qtrust.requestStart");

let httpDuration: client.Histogram<string> | null = null;
let indexerLag: client.Gauge<string> | null = null;
let indexerDeadLetters: client.Counter<string> | null = null;
let rpcPoolUnhealthy: client.Gauge<string> | null = null;
let rpcPoolTotal: client.Gauge<string> | null = null;
let eventLoopLag: client.Gauge<string> | null = null;
let webhookDeadLetters: client.Gauge<string> | null = null;
let initialized = false;

function ensureCollectors(): void {
  if (initialized) return;
  initialized = true;

  client.collectDefaultMetrics({ register: registry });

  httpDuration = new client.Histogram({
    name: "qtrust_http_request_duration_seconds",
    help: "HTTP request duration in seconds",
    labelNames: ["route", "method", "status"],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
    registers: [registry],
  });

  indexerLag = new client.Gauge({
    name: "indexer_lag_blocks",
    help: "Blocks the indexer cursor is behind chain head (-1 when disabled)",
    registers: [registry],
  });

  indexerDeadLetters = new client.Counter({
    name: "indexer_dead_letters_total",
    help: "Poison events dead-lettered by the indexer, by event stream",
    labelNames: ["spec"],
    registers: [registry],
  });

  rpcPoolUnhealthy = new client.Gauge({
    name: "rpc_pool_unhealthy_endpoints",
    help: "RPC pool endpoints currently in cooldown after transport failures",
    registers: [registry],
  });

  rpcPoolTotal = new client.Gauge({
    name: "rpc_pool_endpoints_total",
    help: "Total configured RPC pool endpoints",
    registers: [registry],
  });

  eventLoopLag = new client.Gauge({
    name: "qtrust_event_loop_lag_seconds",
    help: "Mean event-loop delay observed by monitorEventLoopDelay",
    registers: [registry],
  });

  webhookDeadLetters = new client.Gauge({
    name: "webhook_outbox_dead_letters",
    help: "Webhook outbox rows currently in dead-letter state",
    registers: [registry],
  });
}

/** Report indexer cursor lag in blocks (call each indexing loop). */
export function setIndexerLag(blocks: number): void {
  ensureCollectors();
  indexerLag?.set(blocks);
}

/** Report a dead-lettered poison event for alerting. */
export function incrementIndexerDeadLetters(spec: string): void {
  ensureCollectors();
  indexerDeadLetters?.inc({ spec });
}

/** Report RPC pool health (unhealthy endpoint count vs total). */
export function setRpcPoolHealth(unhealthy: number, total: number): void {
  ensureCollectors();
  rpcPoolUnhealthy?.set(unhealthy);
  rpcPoolTotal?.set(total);
}

/** Report the current number of dead-lettered webhook outbox rows. */
export function setWebhookDeadLetterCount(count: number): void {
  ensureCollectors();
  webhookDeadLetters?.set(count);
}

/** Wire process + HTTP metrics collection and the /metrics endpoint. */
export function registerMetrics(server: FastifyInstance): void {
  ensureCollectors();
  const delayMonitor = monitorEventLoopDelay({ resolution: 20 });
  delayMonitor.enable();
  const updateEventLoopLag = () => {
    if (Number.isFinite(delayMonitor.mean)) {
      eventLoopLag?.set(delayMonitor.mean / 1e9);
    }
    // Publish a bounded sampling window (the interval between reports) instead
    // of a lifetime mean that hides new stalls as uptime grows.
    delayMonitor.reset();
  };
  updateEventLoopLag();
  const lagTimer = setInterval(updateEventLoopLag, 5_000);
  lagTimer.unref?.();
  server.addHook("onClose", async () => {
    clearInterval(lagTimer);
    delayMonitor.disable();
  });

  server.addHook("onRequest", async (request: FastifyRequest) => {
    (request as unknown as Record<symbol, bigint>)[REQUEST_START] = process.hrtime.bigint();
  });

  server.addHook("onResponse", async (request: FastifyRequest, reply: FastifyReply) => {
    const start = (request as unknown as Record<symbol, bigint | undefined>)[REQUEST_START];
    if (!httpDuration || start === undefined) return;
    const seconds = Number(process.hrtime.bigint() - start) / 1e9;
    // routeOptions.url is the registered pattern (e.g. /v1/assets/:id);
    // unmatched paths (404s) report as "unmatched" to bound label cardinality.
    const route = request.routeOptions?.url ?? "unmatched";
    httpDuration
      .labels(route, request.method, String(reply.statusCode))
      .observe(seconds);
  });

  server.get("/metrics", {
    // REG-18: /metrics enumerates internal routes and process details —
    // an unauthenticated recon surface. In production it is gated behind
    // the same API-key middleware as the rest of the API; local dev stays
    // open so Prometheus against a laptop still works out of the box.
    preHandler: [requireApiKey, requireOperatorKey],
  }, async (_request, reply) => {
    reply.header("content-type", registry.contentType);
    return registry.metrics();
  });
}
