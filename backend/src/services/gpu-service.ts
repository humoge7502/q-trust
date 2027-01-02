import { spawn, type ChildProcess } from "node:child_process";
import { PythonSaturatedError, withPythonSlot } from "./python-limiter.js";
import { subprocessEnv } from "./subprocess-env.js";
import { fileURLToPath } from "node:url";
import * as dotenv from "dotenv";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { requireApiKey } from "../middleware/auth.js";
import { requireScope } from "../middleware/scopes.js";
import { enforceUsageQuota } from "../middleware/metering.js";
import { PLANNER_API_KEY, PLANNER_URL } from "../config.js";
import {
  SideChannelAnalyzeSchema,
  AnomalyScoreSchema,
  RLPlanSchema,
} from "../schemas/index.js";
import {
  embeddedPlannerEnabled,
  plannerErrorResponse,
  rlPlanEmbedded,
} from "./planner-embedded.js";

dotenv.config({ quiet: true });

const GPU_BRIDGE = process.env.QTRUST_GPU_BRIDGE ||
  fileURLToPath(new URL("../../scripts/gpu_bridge.py", import.meta.url));

// QT-82: the bridge only needs model/allowlist configuration — never the
// backend's secret/DB/API-key environment.
const GPU_BRIDGE_ENV_KEYS = [
  "QTRUST_MODEL_PATH",
  "QTRUST_MODEL_PATH_V3",
  "QTRUST_MODEL_PATH_DDP",
  "QTRUST_PLANNER_MODEL_REAL",
  "QTRUST_PLANNER_MODEL",
  "QTRUST_SIDE_CHANNEL_MODEL",
  "QTRUST_ANOMALY_MODEL",
  "QTRUST_SIDE_CHANNEL_ALLOWED_COMMANDS",
] as const;

const STATUS_CACHE_TTL_MS = 60_000;
let cachedStatus: { at: number; data: GpuStatus } | null = null;

interface GpuStatus {
  available: boolean;
  device_name: string | null;
  memory_total_gb: number | null;
  models_loaded: string[];
}

function gpuEnabled(): boolean {
  return process.env.QTRUST_GPU_ENABLED === "true";
}

/**
 * Parse the operator-owned real side-channel command allowlist.
 *
 * The value is JSON because comma-separated command strings cannot represent
 * arguments unambiguously. Each entry is an exact argv prefix, for example:
 * [["/opt/pqc/ml_dsa_sign", "input.hex"]]. The bridge appends its generated
 * input as the final argument after this exact request is authorized.
 */
function allowedSideChannelCommands(): string[][] {
  const raw = process.env.QTRUST_SIDE_CHANNEL_ALLOWED_COMMANDS;
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (command): command is string[] =>
        Array.isArray(command) &&
        command.length > 0 &&
        command.length <= 8 &&
        command.every((part) => typeof part === "string" && part.length > 0 && part.length <= 256),
    );
  } catch {
    return [];
  }
}

function isAllowedSideChannelCommand(command: string[]): boolean {
  return allowedSideChannelCommands().some(
    (allowed) => allowed.length === command.length && allowed.every((part, i) => part === command[i]),
  );
}

interface BridgeResult {
  code: number;
  payload: Record<string, unknown>;
}

// P2-11: persistent daemon — warm models, single process, multiplexed JSON lines
// Keeps one python3 gpu_bridge.py daemon alive and pipelines requests over its stdin/stdout
let daemonProc: ChildProcess | null = null;
const MAX_BRIDGE_OUTPUT_BYTES = 1024 * 1024;
interface DaemonPending {
  resolve: (r: BridgeResult) => void;
  timer: NodeJS.Timeout;
  timedOut: boolean;
}
const daemonPending = new Map<string, DaemonPending>();
let daemonNextId = 0;
let daemonBuf = "";
let daemonStderrBytes = 0;
let daemonTermination: string | null = null;

function terminateDaemon(proc: ChildProcess, reason: string): void {
  if (daemonProc !== proc || daemonTermination !== null) return;
  daemonTermination = reason;
  try {
    proc.kill("SIGKILL");
  } catch {
    // Already exited; the close handler settles every pending request.
  }
}

function ensureDaemon(): ChildProcess | null {
  if (daemonProc) {
    // A terminating daemon must close before a replacement is spawned so its
    // pending requests can still be settled by the close handler.
    if (daemonTermination !== null || daemonProc.killed || daemonProc.exitCode !== null) return null;
    return daemonProc;
  }
  // Spawn daemon; if it fails, caller falls back to per-request spawn
  try {
    const proc = spawn(process.env.QTRUST_INSPECTOR_PYTHON || "python3", [GPU_BRIDGE, "daemon"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: subprocessEnv({ forward: GPU_BRIDGE_ENV_KEYS }),
    });
    daemonProc = proc;
    daemonBuf = "";
    daemonStderrBytes = 0;
    daemonTermination = null;
    proc.stdout?.on("data", (d: Buffer | string) => {
      if (daemonProc !== proc || daemonTermination !== null) return;
      daemonBuf += typeof d === "string" ? d : d.toString("utf8");
      if (Buffer.byteLength(daemonBuf, "utf8") > MAX_BRIDGE_OUTPUT_BYTES) {
        daemonBuf = "";
        terminateDaemon(proc, "daemon_output_limit");
        return;
      }
      let idx: number;
      while ((idx = daemonBuf.indexOf("\n")) !== -1) {
        const line = daemonBuf.slice(0, idx).trim();
        daemonBuf = daemonBuf.slice(idx + 1);
        if (!line) continue;
        try {
          const msg = JSON.parse(line) as { id: string; code: number; result: Record<string, unknown> };
          const pending = daemonPending.get(msg.id);
          if (pending && !pending.timedOut) {
            clearTimeout(pending.timer);
            daemonPending.delete(msg.id);
            pending.resolve({ code: msg.code, payload: msg.result });
          }
        } catch {
          // ignore parse errors on daemon channel
        }
      }
    });
    proc.stderr?.on("data", (d: Buffer | string) => {
      if (daemonProc !== proc || daemonTermination !== null) return;
      const text = typeof d === "string" ? d : d.toString("utf8");
      daemonStderrBytes += Buffer.byteLength(text, "utf8");
      if (daemonStderrBytes > MAX_BRIDGE_OUTPUT_BYTES) {
        terminateDaemon(proc, "daemon_output_limit");
        return;
      }
      if (text.trim()) console.error(`[gpu-daemon] ${text.trim().slice(0, 500)}`);
    });
    proc.stdin?.on?.("error", () => {
      if (daemonProc === proc) terminateDaemon(proc, "daemon_write_failed");
    });
    proc.on("error", () => {
      if (daemonProc === proc) terminateDaemon(proc, "daemon_spawn_failed");
    });
    proc.on("close", () => {
      if (daemonProc !== proc) return;
      const reason = daemonTermination ?? "daemon_closed";
      // Settle every pending request only after the child has closed. A
      // timed-out operation reports its own timeout; all others report why the
      // shared daemon terminated.
      for (const [, p] of daemonPending) {
        clearTimeout(p.timer);
        p.resolve({
          code: -1,
          payload: { error: p.timedOut ? "daemon_timeout" : reason },
        });
      }
      daemonPending.clear();
      daemonBuf = "";
      daemonStderrBytes = 0;
      daemonProc = null;
      daemonTermination = null;
    });
    return proc;
  } catch {
    return null;
  }
}

function runBridgeViaDaemon(
  subcommand: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
): Promise<BridgeResult | null> {
  const proc = ensureDaemon();
  if (!proc || !proc.stdin || daemonTermination !== null) return Promise.resolve(null);
  return new Promise((resolve) => {
    const id = String(++daemonNextId);
    const timer = setTimeout(() => {
      const pending = daemonPending.get(id);
      if (!pending) return;
      pending.timedOut = true;
      // Keep the pending entry (and therefore the Python slot) until the close
      // handler runs. A timed-out daemon can no longer be trusted, so SIGKILL
      // it; every other pending request is settled by the same close handler.
      terminateDaemon(proc, "daemon_terminated");
    }, timeoutMs);
    daemonPending.set(id, { resolve, timer, timedOut: false });
    try {
      proc.stdin!.write(JSON.stringify({ id, cmd: subcommand, payload }) + "\n");
    } catch {
      clearTimeout(timer);
      daemonPending.delete(id);
      terminateDaemon(proc, "daemon_write_failed");
      resolve(null);
    }
  });
}

/**
 * Run the python bridge, preferring the warm daemon (P2-11 persistent service)
 * and falling back to per-request spawn if the daemon is unavailable.
 * Request data never touches argv or interpolated source strings.
 * Daemon is opt-in via QTRUST_GPU_DAEMON=true (warm models, multiplexed);
 * tests and simple dev setups keep the per-request spawn path.
 */
async function runBridge(
  subcommand: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
): Promise<BridgeResult> {
  try {
    // Prefer daemon for side-channel/anomaly/quantum where model load matters.
    // QT-82: daemon requests share the same bounded Python worker pool as
    // one-shot spawns — previously they bypassed the limiter entirely.
    if (process.env.QTRUST_GPU_DAEMON === "true") {
      const viaDaemon = await withPythonSlot(() =>
        runBridgeViaDaemon(subcommand, payload, timeoutMs),
      );
      if (viaDaemon !== null) return viaDaemon;
    }
    // Fallback: per-request spawn (used for status or when the daemon is disabled).
    // QT-21: shares the global Python worker cap; saturation reports
    // bridge_saturated (routes map to 503 + Retry-After via the thrown error).
    return await withPythonSlot(() => spawnBridgeOnce(subcommand, payload, timeoutMs));
  } catch (err) {
    if (err instanceof PythonSaturatedError) {
      // QT-21: callers map code -2 to 503 + Retry-After.
      return { code: -2, payload: { error: "bridge_saturated", retry_after: err.retryAfterSeconds } };
    }
    throw err;
  }
}

function spawnBridgeOnce(
  subcommand: string,
  payload: Record<string, unknown>,
  timeoutMs: number,
): Promise<BridgeResult> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = spawn(process.env.QTRUST_INSPECTOR_PYTHON || "python3", [GPU_BRIDGE, subcommand], {
        stdio: ["pipe", "pipe", "pipe"],
        env: subprocessEnv({ forward: GPU_BRIDGE_ENV_KEYS }),
      });
    } catch (err) {
      resolve({
        code: -1,
        payload: { error: `bridge_spawn_failed: ${err instanceof Error ? err.message : String(err)}` },
      });
      return;
    }
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let outputBytes = 0;
    let timedOut = false;
    let outputExceeded = false;
    let spawnError: Error | null = null;
    let settled = false;
    const settle = (result: BridgeResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const terminateChild = (): void => {
      try {
        child.kill("SIGKILL");
      } catch {
        // The close handler still runs (or has already settled the request).
      }
    };
    const timer = setTimeout(() => {
      if (settled) return;
      timedOut = true;
      terminateChild();
    }, timeoutMs);

    child.stdout?.on("data", (d: Buffer | string) => {
      if (settled || timedOut || outputExceeded || spawnError) return;
      const chunk = typeof d === "string" ? Buffer.from(d, "utf8") : d;
      outputBytes += chunk.length;
      if (outputBytes > MAX_BRIDGE_OUTPUT_BYTES) {
        outputExceeded = true;
        stdoutChunks.length = 0;
        stderrChunks.length = 0;
        terminateChild();
        return;
      }
      stdoutChunks.push(chunk);
    });
    child.stderr?.on("data", (d: Buffer | string) => {
      if (settled || timedOut || outputExceeded || spawnError) return;
      const chunk = typeof d === "string" ? Buffer.from(d, "utf8") : d;
      outputBytes += chunk.length;
      if (outputBytes > MAX_BRIDGE_OUTPUT_BYTES) {
        outputExceeded = true;
        stdoutChunks.length = 0;
        stderrChunks.length = 0;
        terminateChild();
        return;
      }
      stderrChunks.push(chunk);
    });
    child.stdin?.on?.("error", () => {
      // EPIPE and similar stream errors are reflected by the child's close;
      // the timeout still guarantees bounded completion if it never closes.
    });
    child.on("error", (err) => {
      spawnError = err;
      terminateChild();
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (spawnError) {
        settle({ code: -1, payload: { error: `bridge_spawn_failed: ${spawnError.message}` } });
        return;
      }
      if (timedOut) {
        settle({ code: -1, payload: { error: "bridge_timeout" } });
        return;
      }
      if (outputExceeded) {
        settle({ code: -1, payload: { error: "bridge_output_limit" } });
        return;
      }
      let parsed: Record<string, unknown>;
      try {
        parsed = JSON.parse(Buffer.concat(stdoutChunks).toString("utf8").trim());
      } catch {
        parsed = { error: "bridge_invalid_output" };
      }
      const stderr = Buffer.concat(stderrChunks).toString("utf8");
      if (stderr.trim()) console.error(`[gpu-bridge] ${subcommand}: ${stderr.trim().slice(0, 500)}`);
      settle({ code: code ?? -1, payload: parsed });
    });

    if (!child.stdin) {
      spawnError = new Error("stdin unavailable");
      terminateChild();
      return;
    }
    try {
      child.stdin.write(JSON.stringify(payload));
      child.stdin.end();
    } catch (err) {
      spawnError = err instanceof Error ? err : new Error(String(err));
      terminateChild();
    }
  });
}

function fail(reply: FastifyReply, code: number, body: Record<string, unknown>) {
  return reply.code(code).send(body);
}

export async function registerGPURoutes(server: FastifyInstance): Promise<void> {
  // Auth gate for every /v1/gpu/* route (audit B-1: side-channel analyze was an
  // unauthenticated RCE when QTRUST_GPU_ENABLED=true).
  server.addHook("preHandler", requireApiKey);
  // QT-72/QT-80: local and hosted-proxy GPU routes share the same scope
  // contract (tenant keys need scan:write; operator/dev-open stay unrestricted).
  server.addHook("preHandler", requireScope("scan:write"));
  // QT-70: meter every compute route while leaving the status probe unmetered.
  server.addHook("preHandler", async (request, reply) => {
    const path = request.url.split("?")[0] ?? "";
    if (path.startsWith("/v1/gpu/") && path !== "/v1/gpu/status") {
      return enforceUsageQuota("scans")(request, reply);
    }
    return undefined;
  });
  server.get("/v1/gpu/status", {
    schema: { tags: ["gpu"], summary: "GPU availability and model info" },
    async handler() {
      const now = Date.now();
      if (cachedStatus && now - cachedStatus.at < STATUS_CACHE_TTL_MS) {
        return { ...cachedStatus.data, gpu_enabled: gpuEnabled() };
      }
      const { payload } = await runBridge("status", {}, 10_000);
      const data: GpuStatus = {
        available: payload.available === true,
        device_name: (payload.device_name as string) ?? null,
        memory_total_gb: (payload.memory_total_gb as number) ?? null,
        models_loaded: Array.isArray(payload.models_loaded) ? (payload.models_loaded as string[]) : [],
      };
      cachedStatus = { at: now, data };
      return { ...data, gpu_enabled: gpuEnabled() };
    },
  });

  server.post("/v1/gpu/side-channel/analyze", {
    schema: {
      tags: ["gpu"],
      summary: "Analyze a PQC implementation for timing side-channel leakage",
      body: SideChannelAnalyzeSchema,
    },
    config: { rateLimit: { max: 15, timeWindow: "1 minute" } },
    async handler(request: FastifyRequest<{ Body: SideChannelBody }>, reply: FastifyReply) {
      if (!gpuEnabled()) return fail(reply, 503, { error: "GPU features disabled" });
      const b = request.body;
      const payload: Record<string, unknown> = { n_traces: b.n_traces ?? 10_000 };
      if (b.simulated === false) {
        if (!Array.isArray(b.implementation_cmd) || b.implementation_cmd.length === 0) {
          return fail(reply, 400, { error: "implementation_cmd required when simulated=false" });
        }
        if (!isAllowedSideChannelCommand(b.implementation_cmd)) {
          if (allowedSideChannelCommands().length === 0) {
            return fail(reply, 503, {
              error: "real side-channel analysis is not configured",
            });
          }
          return fail(reply, 403, {
            error: "implementation command is not allowlisted",
          });
        }
        payload.simulated = false;
        payload.implementation_cmd = b.implementation_cmd;
      } else {
        payload.simulated = true;
        payload.leakage_prob = b.leakage_prob ?? 0;
      }
      const started = Date.now();
      const { code, payload: result } = await runBridge(
        "side-channel",
        payload,
        b.simulated === false ? 300_000 : 120_000,
      );
      request.log.info({ op: "side_channel", ms: Date.now() - started }, "gpu analysis done");
      if (code === -2) {
        reply.header("retry-after", String(result.retry_after ?? 5));
        return fail(reply, 503, { error: "gpu_worker_saturated", code: "gpu_saturated" });
      }
      if (code === 3) {
        return fail(reply, 409, {
          error: "side_channel_detector_untrained",
          hint: "train via inspector or set QTRUST_SIDE_CHANNEL_MODEL",
        });
      }
      if (code !== 0 || result.error) {
        return fail(reply, 502, { error: "analysis_failed" });
      }
      return result;
    },
  });

  server.post("/v1/gpu/anomaly/score", {
    schema: {
      tags: ["gpu"],
      summary: "Score a CBOM for anomalies (VAE reconstruction error)",
      body: AnomalyScoreSchema,
    },
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    async handler(request: FastifyRequest<{ Body: { cbom: Record<string, unknown> } }>, reply: FastifyReply) {
      if (!gpuEnabled()) return fail(reply, 503, { error: "GPU features disabled" });
      const { code, payload: result } = await runBridge("anomaly", { cbom: request.body.cbom }, 60_000);
      if (code === -2) {
        reply.header("retry-after", String(result.retry_after ?? 5));
        return fail(reply, 503, { error: "gpu_worker_saturated", code: "gpu_saturated" });
      }
      if (code === 3) {
        return fail(reply, 409, {
          error: "anomaly_detector_untrained",
          hint: "train the VAE first or set QTRUST_ANOMALY_MODEL",
        });
      }
      if (code !== 0 || result.error) {
        return fail(reply, 502, { error: "anomaly_scoring_failed" });
      }
      return result;
    },
  });

  server.get("/v1/gpu/quantum/estimate/:bits", {
    schema: {
      tags: ["gpu"],
      summary: "Estimate quantum resources needed to break RSA-n",
      params: {
        type: "object",
        required: ["bits"],
        properties: { bits: { type: "integer", minimum: 512, maximum: 16384 } },
      },
    },
    async handler(
      request: FastifyRequest<{ Params: { bits: string } }>,
      reply: FastifyReply,
    ) {
      if (!gpuEnabled()) return fail(reply, 503, { error: "GPU features disabled" });
      const bits = Number.parseInt(request.params.bits, 10);
      if (!Number.isInteger(bits) || bits < 512 || bits > 16384) {
        return fail(reply, 400, { error: "bits must be an integer between 512 and 16384" });
      }
      const { code, payload: result } = await runBridge("quantum-estimate", { bits }, 15_000);
      if (code === -2) {
        reply.header("retry-after", String(result.retry_after ?? 5));
        return fail(reply, 503, { error: "gpu_worker_saturated", code: "gpu_saturated" });
      }
      if (code !== 0 || result.error) {
        return fail(reply, 502, { error: "quantum_estimation_failed" });
      }
      return result;
    },
  });

  server.post("/v1/gpu/rl/plan", {
    schema: {
      tags: ["gpu"],
      summary: "RL-based migration plan (proxied to planner microservice; not GPU-gated)",
      body: RLPlanSchema,
    },
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    async handler(request: FastifyRequest<{ Body: { cbom: Record<string, unknown> } }>, reply: FastifyReply) {
      if (!embeddedPlannerEnabled()) {
        try {
          const resp = await fetch(`${PLANNER_URL}/rl/plan`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              // Planner HIGH-1: forward shared key to authenticated planner.
              ...(PLANNER_API_KEY ? { "x-api-key": PLANNER_API_KEY } : {}),
            },
            body: JSON.stringify(request.body),
            signal: AbortSignal.timeout(30_000),
          });
          if (resp.ok) return (await resp.json()) as Record<string, unknown>;
          request.log.warn({ status: resp.status }, "Remote RL planner rejected request — trying embedded");
        } catch (err) {
          request.log.warn({ err }, "Remote RL planner unreachable — trying embedded");
        }
      }
      try {
        return await rlPlanEmbedded({ cbom: request.body.cbom });
      } catch (err) {
        request.log.error(err);
        const mapped = plannerErrorResponse(err);
        return fail(reply, mapped.status, mapped.body);
      }
    },
  });
}

interface SideChannelBody {
  simulated?: boolean;
  leakage_prob?: number;
  implementation_cmd?: string[];
  n_traces?: number;
}
