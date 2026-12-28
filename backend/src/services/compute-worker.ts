import { parentPort } from "node:worker_threads";
import {
  runPqcBenchmarkSuite,
  runPqcVerifyDemo,
  type PqcLabAlgorithm,
} from "./pqc-lab.js";
import {
  planEmbedded,
  planObjectiveEmbedded,
  rlPlanEmbedded,
  type PlannerPayload,
} from "./planner-embedded.js";

type VerifyParams = {
  algorithm: PqcLabAlgorithm;
  message?: string;
  tamperTest?: boolean;
};

type WorkerRequest =
  | { id: number; task: "pqc-benchmark"; message?: string }
  | { id: number; task: "pqc-verify"; params: VerifyParams }
  | { id: number; task: "plan-embed" | "plan-rl"; payload: PlannerPayload }
  | {
      id: number;
      task: "plan-objective";
      payload: PlannerPayload & { beam_width?: number; daily_rate?: number };
    };

type WorkerResponse =
  | { id: number; ok: true; result: unknown }
  | { id: number; ok: false; error: { name: string; message: string } };

const port = parentPort;
if (!port) throw new Error("compute-worker must run inside a worker thread");

port.on("message", async (request: WorkerRequest) => {
  try {
    let result: unknown;
    switch (request.task) {
      case "pqc-benchmark":
        result = runPqcBenchmarkSuite(request.message);
        break;
      case "pqc-verify":
        result = runPqcVerifyDemo(request.params);
        break;
      case "plan-embed":
        result = await planEmbedded(request.payload);
        break;
      case "plan-rl":
        result = await rlPlanEmbedded(request.payload);
        break;
      case "plan-objective":
        result = await planObjectiveEmbedded(request.payload);
        break;
    }
    const response: WorkerResponse = { id: request.id, ok: true, result };
    port.postMessage(response);
  } catch (err) {
    const response: WorkerResponse = {
      id: request.id,
      ok: false,
      error: {
        name: err instanceof Error ? err.name : "Error",
        message: err instanceof Error ? err.message : String(err),
      },
    };
    port.postMessage(response);
  }
});
