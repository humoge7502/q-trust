/**
 * The planner panel is the demo's money path: a visitor must be able to go
 * from landing on /scanner to a rendered, ranked plan without editing JSON.
 * These tests pin the shipped flow — prefilled sample, one click, four rows —
 * and the two failure surfaces (bad JSON, planner down).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PlanningPanel } from "@/components/planning-panel";
import { clearOperatorSession } from "@/lib/operator-session";
import { setOperatorKey } from "@/lib/operator-key";

const PLAN_RESPONSE = {
  planner_mode: "embedded-onnx",
  migration_order: [
    { rank: 1, asset_id: "asset-0002", algorithm: "ECC-P256", criticality: "High", pqc_ready: false, risk_score: 72, migrate_days: 1.5 },
    { rank: 2, asset_id: "asset-0001", algorithm: "RSA-2048", criticality: "Critical", pqc_ready: false, risk_score: 84, migrate_days: 1.5 },
    { rank: 3, asset_id: "asset-0003", algorithm: "AES-256", criticality: "Medium", pqc_ready: true, risk_score: 10, migrate_days: 0 },
    { rank: 4, asset_id: "asset-0004", algorithm: "SHA-256", criticality: "Low", pqc_ready: true, risk_score: 5, migrate_days: 0.5 },
  ],
  schedule: {
    feasible: true,
    days_available: 337,
    total_effort_days: 3.5,
    suggested_daily_rate: 1,
    windows: [
      { asset_id: "asset-0002", start: "2026-10-29", end: "2026-10-30" },
      { asset_id: "asset-0001", start: "2026-10-31", end: "2026-11-01" },
      { asset_id: "asset-0003", start: "2026-11-02", end: "2026-11-02" },
      { asset_id: "asset-0004", start: "2026-11-03", end: "2026-11-03" },
    ],
  },
  total_assets: 4,
};

function mockFetch(status: number, body: unknown) {
  return vi.fn().mockResolvedValue({
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
    clone() {
      return this;
    },
  });
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("PlanningPanel", () => {
  beforeEach(() => vi.restoreAllMocks());
  afterEach(() => {
    clearOperatorSession();
    setOperatorKey(null);
    window.sessionStorage.clear();
    vi.unstubAllGlobals();
  });

  it("ships a prefilled CBOM so one click renders the ranked plan", async () => {
    const fetchMock = mockFetch(200, PLAN_RESPONSE);
    vi.stubGlobal("fetch", fetchMock);

    render(<PlanningPanel />);
    const textarea = screen.getByRole("textbox") as HTMLTextAreaElement;
    expect(JSON.parse(textarea.value).assets).toHaveLength(4);

    fireEvent.click(screen.getByRole("button", { name: "Generate plan" }));

    await waitFor(() => expect(screen.getByTestId("plan-result")).toBeInTheDocument());
    expect(screen.getAllByTestId("plan-row")).toHaveLength(4);
    expect(screen.getByTestId("plan-result").getAttribute("data-planner-mode")).toBe("embedded-onnx");
    expect(screen.getAllByText("RSA-2048").length).toBeGreaterThan(0);

    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/v1/plans");
    expect(JSON.parse(init.body).cbom.assets).toHaveLength(4);
  });

  it("rejects invalid JSON without a network call", async () => {
    const fetchMock = mockFetch(200, {});
    vi.stubGlobal("fetch", fetchMock);

    render(<PlanningPanel />);
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "{not json" } });
    fireEvent.click(screen.getByRole("button", { name: "Generate plan" }));

    await waitFor(() =>
      expect(screen.getByTestId("plan-error").textContent).toContain("not valid JSON"),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("shows retry-safe copy when the planner is down", async () => {
    vi.stubGlobal("fetch", mockFetch(503, { error: "planner_unavailable" }));

    render(<PlanningPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Generate plan" }));

    await waitFor(() =>
      expect(screen.getByTestId("plan-error").textContent).toContain(
        "The planner is temporarily unavailable",
      ),
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  it("renders the Pareto frontier and per-asset why attribution via /v1/plan/objective", async () => {
    const objectiveResponse = {
      objective: "quantum-risk-days (QRD)",
      sim_spec_version: "qrd-sim/1.0",
      honesty_note: "Simulation-grounded ordering.",
      n_assets: 4,
      qrd_optimal: 12.5,
      plans: [
        {
          strategy: "outcome_optimal",
          description: "exact DP",
          total_qrd: 12.5,
          qrd_ratio_vs_optimal: 1.0,
          makespan_days: 3.5,
          schedule: [
            {
              rank: 1,
              asset_id: "asset-0001",
              algorithm: "RSA-2048",
              duration_days: 1.5,
              completion_day: 1.5,
              exposure_weight: 4.0,
              why: { qrd_share: 0.48, smith_ratio: 2.67, unlocks: 0, neighbor_swap_delta_qrd: 1.2 },
            },
          ],
        },
        {
          strategy: "doctrine_formula",
          description: "heuristic",
          total_qrd: 15.0,
          qrd_ratio_vs_optimal: 1.2,
          makespan_days: 3.5,
          schedule: [],
        },
      ],
      pareto_frontier: [
        { parallel_tracks: 1, makespan_days: 3.5, total_qrd: 12.5, estimated_cost_usd: 5250, qrd_reduction_pct: 0 },
        { parallel_tracks: 2, makespan_days: 2.0, total_qrd: 8.5, estimated_cost_usd: 5670, qrd_reduction_pct: 32 },
      ],
    };

    const fetchMock = mockFetch(200, objectiveResponse);
    vi.stubGlobal("fetch", fetchMock);

    render(<PlanningPanel />);
    fireEvent.click(screen.getByRole("button", { name: "Pareto & outcome plan" }));

    await waitFor(() => expect(screen.getByTestId("objective-pareto-result")).toBeInTheDocument());
    expect(screen.getByText(/16\.7% less QRD vs doctrine/)).toBeInTheDocument();
    expect(screen.getByText(/2× teams/)).toBeInTheDocument();
    expect(String(fetchMock.mock.calls[0][0])).toContain("/v1/plan/objective");
  });

  it("collects an operator key and retries the AI advisor with the new session", async () => {
    const OPERATOR_KEY = ["qt81", "frontend", "operator", "key"].join("-");
    const SESSION_TOKEN = ["qt81", "frontend", "session", "token"].join("-");
    const adviceResponse = {
      provider: "deterministic-fallback",
      model: "qtrust-pattern-ast-v1",
      generated_at: "2026-12-28T00:00:00.000Z",
      executive_summary: "Start with the RSA signing path.",
      plan_mode: "deterministic",
      remediations: [
        {
          rank: 1,
          asset_id: "asset-0001",
          algorithm: "RSA-2048",
          target_pqc: "ML-DSA-65",
          priority_rationale: "Internet-facing signature code.",
          why_first: "Highest exposure.",
          developer_steps: ["Replace RSA signing with ML-DSA."],
          code_example: "import { sign } from '@noble/post-quantum/ml-dsa';",
          verification_step: "Run the signature conformance tests.",
        },
      ],
    };
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === "/api/v1/auth/session") {
        return jsonResponse(
          {
            sessionToken: SESSION_TOKEN,
            expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          },
          200,
        );
      }
      if (url.endsWith("/v1/advise")) {
        const headers = new Headers(init?.headers);
        if (!headers.get("x-qtrust-session")) {
          return jsonResponse(
            { code: "operator_key_required", error: "operator access required" },
            403,
          );
        }
        return jsonResponse(adviceResponse, 200);
      }
      throw new Error(`Unhandled request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<PlanningPanel />);
    fireEvent.click(screen.getByRole("button", { name: "AI Remediation Advisor" }));

    await waitFor(() =>
      expect(screen.getByText("Operator access required")).toBeInTheDocument(),
    );
    expect(screen.getByText("/v1/advise")).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Q-Trust API key"), {
      target: { value: OPERATOR_KEY },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));

    await waitFor(() =>
      expect(screen.getByTestId("migration-advice-view")).toBeInTheDocument(),
    );
    expect(screen.getByText("Start with the RSA signing path.")).toBeInTheDocument();

    const adviceCalls = fetchMock.mock.calls.filter(([input]) =>
      String(input).endsWith("/v1/advise"),
    );
    expect(adviceCalls).toHaveLength(2);
    expect(new Headers(adviceCalls[1][1]?.headers).get("x-qtrust-session")).toBe(
      SESSION_TOKEN,
    );
  });
});
