"use client";

/**
 * AI migration planning panel.
 *
 * Paste a CBOM JSON (produced by `crypto-inspector scan`) or fetch one from a
 * registered asset's metadata URI, optionally set a migration deadline, and
 * get the GNN-ranked migration order + a deadline feasibility schedule.
 */
import { useMemo, useState } from "react";
import {
  ApiError,
  fetchMigrationAdvice,
  fetchMigrationPlan,
  fetchObjectivePlan,
  OperatorKeyRequiredError,
  type MigrationAdviceResult,
  type ObjectivePlanResponse,
} from "@/lib/api";
import { OperatorAccessInline } from "@/components/operator-access";
import { PanelTitle } from "@/components/ui/panel";
import { StatusPill } from "@/components/ui/status-pill";
import { ErrorState } from "@/components/ui/state";

const SAMPLE_CBOM = JSON.stringify(
  {
    schema_version: "1.0",
    assets: [
      { asset_id: "asset-0001", algorithm: "RSA-2048", key_size: 2048, criticality: "Critical", pqc_ready: false },
      { asset_id: "asset-0002", algorithm: "ECC-P256", key_size: 256, criticality: "High", pqc_ready: false },
      { asset_id: "asset-0003", algorithm: "AES-256", key_size: 256, criticality: "Medium", pqc_ready: true },
      { asset_id: "asset-0004", algorithm: "SHA-256", key_size: 0, criticality: "Low", pqc_ready: true },
    ],
  },
  null,
  2,
);

interface PlanResult {
  planner_mode?: string;
  migration_order: Array<{
    rank: number;
    asset_id: string;
    algorithm: string;
    criticality: string;
    pqc_ready: boolean;
    risk_score: number;
    migrate_days: number;
  }>;
  schedule?: {
    feasible: boolean;
    days_available: number;
    total_effort_days: number;
    suggested_daily_rate: number | null;
    windows: Array<{ asset_id: string; start: string; end: string }>;
  } | null;
  total_assets: number;
}

/**
 * 4xx means the CBOM itself was refused, so the server's `detail` is worth
 * showing verbatim. Everything else (5xx, network) is retry-safe and gets
 * friendly copy instead of an exception string.
 */
function describeFailure(err: unknown): { kind: "invalid" | "unavailable"; detail: string } {
  if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
    return { kind: "invalid", detail: err.detail || "The planner rejected this request." };
  }
  return {
    kind: "unavailable",
    detail:
      "The planner is temporarily unavailable. Nothing was changed — retrying is safe.",
  };
}

export function PlanningPanel() {
  // Prefilled so the first click produces a plan instead of a JSON error on an
  // empty textarea. "Load sample CBOM" stays as the reset.
  const [cbomText, setCbomText] = useState(SAMPLE_CBOM);
  const [deadline, setDeadline] = useState("");
  const [state, setState] = useState<"idle" | "loading" | "done" | "error">("idle");
  const [plan, setPlan] = useState<PlanResult | null>(null);
  const [objectivePlan, setObjectivePlan] = useState<ObjectivePlanResponse | null>(null);
  const [objectiveLoading, setObjectiveLoading] = useState(false);
  const [advice, setAdvice] = useState<MigrationAdviceResult | null>(null);
  const [adviceLoading, setAdviceLoading] = useState(false);
  const [error, setError] = useState<{ kind: "invalid" | "unavailable"; detail: string } | null>(
    null,
  );
  const [operatorEndpoint, setOperatorEndpoint] = useState<string | null>(null);
  const [operatorAction, setOperatorAction] = useState<"plan" | "objective" | "advice" | null>(null);

  const cbom = useMemo(() => {
    if (!cbomText.trim()) return null;
    try {
      return JSON.parse(cbomText) as Record<string, unknown>;
    } catch {
      return null;
    }
  }, [cbomText]);

  async function run() {
    if (!cbom) {
      setState("error");
      setError({ kind: "invalid", detail: "That CBOM is not valid JSON. Fix the syntax and try again." });
      return;
    }
    setError(null);
    setOperatorEndpoint(null);
    setOperatorAction(null);
    setState("loading");
    try {
      const result = await fetchMigrationPlan({ cbom, deadline: deadline || undefined });
      setPlan(result);
      setState("done");
    } catch (err) {
      if (err instanceof OperatorKeyRequiredError) {
        // Planning is operator compute in the shipped policy; collect the
        // caller's own key and retry the action that was blocked.
        setOperatorEndpoint(err.endpoint);
        setOperatorAction("plan");
        setState("idle");
        return;
      }
      setError(describeFailure(err));
      setState("error");
    }
  }

  async function runObjective() {
    if (!cbom) {
      setState("error");
      setError({ kind: "invalid", detail: "That CBOM is not valid JSON. Fix the syntax and try again." });
      return;
    }
    setError(null);
    setOperatorEndpoint(null);
    setOperatorAction(null);
    setObjectiveLoading(true);
    try {
      const result = await fetchObjectivePlan({ cbom });
      setObjectivePlan(result);
    } catch (err) {
      if (err instanceof OperatorKeyRequiredError) {
        setOperatorEndpoint(err.endpoint);
        setOperatorAction("objective");
        return;
      }
      setError(describeFailure(err));
      setState("error");
    } finally {
      setObjectiveLoading(false);
    }
  }

  async function runAdvisor() {
    const assets = Array.isArray((cbom as { assets?: unknown } | null)?.assets)
      ? ((cbom as { assets: Array<{ asset_id?: string; algorithm: string; criticality?: string; pqc_ready?: boolean }> }).assets)
      : null;
    if (!assets || assets.length === 0) {
      setState("error");
      setError({ kind: "invalid", detail: "CBOM must contain a non-empty assets array before generating remediation guidance." });
      return;
    }
    setError(null);
    setOperatorEndpoint(null);
    setOperatorAction(null);
    setAdviceLoading(true);
    try {
      const res = await fetchMigrationAdvice({ assets });
      setAdvice(res);
    } catch (err) {
      if (err instanceof OperatorKeyRequiredError) {
        setOperatorEndpoint(err.endpoint);
        setOperatorAction("advice");
        return;
      }
      setError(describeFailure(err));
      setState("error");
    } finally {
      setAdviceLoading(false);
    }
  }

  return (
    <div
      className="mt-4 rounded-xl border border-border bg-card p-5 shadow-sm"
      data-testid="planning-panel"
    >
      <PanelTitle>AI migration planner</PanelTitle>
      <p className="mt-1.5 text-micro leading-6 text-muted-foreground">
        Paste a CBOM JSON (from <code className="rounded bg-neutral-surface px-1">crypto-inspector scan</code>)
        and optionally a deadline. The GNN ranks assets by migration priority and estimates feasibility.
      </p>

      <div className="mt-4 flex gap-3">
        <textarea
          aria-label="CBOM JSON"
          value={cbomText}
          onChange={(e) => setCbomText(e.target.value)}
          placeholder='{"assets": [{"asset_id": "…", "algorithm": "RSA-2048", "key_size": 2048, "criticality": "Critical"}]}'
          rows={6}
          className="w-full rounded-lg border border-border bg-card px-3 py-2 font-mono text-micro text-foreground transition focus:border-qtrust-600 focus:outline-none focus:ring-2 focus:ring-qtrust-600/25"
        />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          onClick={() => setCbomText(SAMPLE_CBOM)}
          className="rounded-lg border border-border bg-card px-3 py-1.5 text-micro font-medium text-neutral transition hover:border-qtrust-500 hover:text-qtrust-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-qtrust-600"
        >
          Load sample CBOM
        </button>
        <label className="flex items-center gap-2 text-micro font-medium text-neutral">
          Deadline
          <input
            type="date"
            value={deadline}
            onChange={(e) => setDeadline(e.target.value)}
            className="rounded-lg border border-border bg-card px-3 py-1.5 text-micro text-foreground transition focus:border-qtrust-600 focus:outline-none focus:ring-2 focus:ring-qtrust-600/25"
          />
        </label>
        <button
          type="button"
          onClick={() => void runAdvisor()}
          disabled={state === "loading" || objectiveLoading || adviceLoading}
          className="ml-auto rounded-lg border border-border bg-card px-3.5 py-2 text-micro font-semibold text-foreground transition hover:border-qtrust-600 hover:text-qtrust-600 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-qtrust-600 disabled:pointer-events-none disabled:opacity-50"
        >
          {adviceLoading ? "Analyzing…" : "AI Remediation Advisor"}
        </button>
        <button
          type="button"
          onClick={() => void runObjective()}
          disabled={state === "loading" || objectiveLoading || adviceLoading}
          className="rounded-lg border border-qtrust-600/40 bg-card px-3.5 py-2 text-micro font-semibold text-qtrust-600 transition hover:border-qtrust-600 hover:bg-qtrust-600/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-qtrust-600 disabled:pointer-events-none disabled:opacity-50"
        >
          {objectiveLoading ? "Optimizing…" : "Pareto & outcome plan"}
        </button>
        <button
          onClick={() => void run()}
          disabled={state === "loading" || objectiveLoading}
          className="rounded-lg bg-qtrust-600 px-4 py-2 text-micro font-semibold text-white transition hover:bg-qtrust-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-qtrust-600 focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50"
        >
          {state === "loading" ? "Planning…" : "Generate plan"}
        </button>
      </div>

      {state === "error" && error ? (
        <div className="mt-3" data-testid="plan-error" data-error-kind={error.kind}>
          <ErrorState
            title={
              error.kind === "unavailable"
                ? "The planner is temporarily unavailable"
                : "This CBOM was not accepted"
            }
            description={error.detail}
            // Retrying an unchanged invalid request just fails again; retry is
            // only offered when the failure is transient.
            onRetry={error.kind === "unavailable" ? () => void run() : undefined}
          />
        </div>
      ) : null}

      {operatorEndpoint ? (
        <OperatorAccessInline
          endpoint={operatorEndpoint}
          onSaved={() => {
            if (operatorAction === "advice") void runAdvisor();
            else if (operatorAction === "objective") void runObjective();
            else void run();
          }}
        />
      ) : null}

      {state === "done" && plan ? (
        <PlanView plan={plan} />
      ) : state === "loading" ? (
        <div className="mt-4 animate-pulse space-y-2" aria-hidden="true">
          <div className="h-4 w-1/3 rounded bg-neutral-surface" />
          <div className="h-8 w-full rounded bg-neutral-surface" />
          <div className="h-8 w-full rounded bg-neutral-surface" />
        </div>
      ) : null}

      {objectivePlan ? <ObjectiveParetoView objective={objectivePlan} /> : null}
      {advice ? (
        <div className="mt-5 space-y-4 border-t border-border pt-5" data-testid="migration-advice-view">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-foreground">AI Migration &amp; Remediation Advisor</h3>
              <p className="mt-0.5 text-micro text-muted-foreground">{advice.executive_summary}</p>
            </div>
            <StatusPill tone={advice.provider === "adaption-ai" ? "success" : "neutral"}>
              {advice.provider} · {advice.model}
            </StatusPill>
          </div>
          <div className="space-y-3">
            {advice.remediations.slice(0, 6).map((item) => (
              <div key={item.asset_id} className="rounded-xl border border-border bg-canvas p-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono font-semibold text-foreground">
                    #{item.rank} {item.asset_id} ({item.algorithm})
                  </span>
                  <span className="font-mono text-micro font-semibold text-qtrust-600">{item.target_pqc}</span>
                </div>
                <p className="mt-1.5 text-micro text-muted-foreground">
                  <strong>Priority rationale:</strong> {item.priority_rationale}
                </p>
                <p className="mt-1 font-mono text-[11px] text-muted-foreground">Ordering cue: {item.why_first}</p>
                <pre className="mt-2 overflow-x-auto rounded-lg bg-night p-3 font-mono text-[11px] text-night-ink">
                  {item.code_example}
                </pre>
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function PlanView({ plan }: { plan: PlanResult }) {
  const sched = plan.schedule;
  return (
    <div
      className="mt-4"
      data-testid="plan-result"
      data-planner-mode={plan.planner_mode ?? "unknown"}
      data-plan-rows={plan.migration_order.length}
    >
      {sched ? (
        <div
          data-testid="plan-summary"
          data-feasible={sched.feasible}
          className={`mb-3 rounded-lg border px-4 py-3 text-micro font-medium ${
            sched.feasible
              ? "border-success-border bg-success-surface text-success"
              : "border-danger-border bg-danger-surface text-danger"
          }`}
        >
          {sched.feasible
            ? `✓ Feasible: ${sched.total_effort_days.toFixed(1)} days of effort fits in ${sched.days_available} days`
            : `✗ Not feasible in time: ${sched.total_effort_days.toFixed(1)} days of effort vs ${sched.days_available} days available`}
          {sched.suggested_daily_rate
            ? ` — suggested rate: ${sched.suggested_daily_rate} assets/day.`
            : ""}
        </div>
      ) : null}

      {/* Desktop table */}
      <div className="hidden overflow-x-auto md:block">
        <table className="w-full text-left text-xs">
          <caption className="sr-only">Migration plan — ranked assets</caption>
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th scope="col" className="py-2 pr-2 font-medium">Rank</th>
              <th scope="col" className="py-2 pr-2 font-medium">Asset</th>
              <th scope="col" className="py-2 pr-2 font-medium">Algorithm</th>
              <th scope="col" className="py-2 pr-2 font-medium">Criticality</th>
              <th scope="col" className="py-2 pr-2 font-medium">Effort</th>
              {sched ? <th scope="col" className="py-2 pr-2 font-medium">Window</th> : null}
            </tr>
          </thead>
          <tbody>
            {plan.migration_order.map((a) => {
              const window = sched?.windows.find((w) => w.asset_id === a.asset_id);
              return (
                <tr
                  key={a.asset_id}
                  className="border-b border-border"
                  data-testid="plan-row"
                  data-asset-id={a.asset_id}
                >
                  {/* `text-muted-foreground`, not `text-slate-400`: slate-400 on
                      white measures 2.64:1 and fails WCAG AA outright. */}
                  <td className="py-2 pr-2 font-mono text-muted-foreground">#{a.rank}</td>
                  <td className="py-2 pr-2 font-mono text-foreground">{a.asset_id}</td>
                  <td className="py-2 pr-2 text-neutral">{a.algorithm}</td>
                  <td className="py-2 pr-2">
                    {a.pqc_ready ? (
                      <StatusPill tone="success">PQC-ready</StatusPill>
                    ) : (
                      <span className="text-neutral">{a.criticality}</span>
                    )}
                  </td>
                  <td className="py-2 pr-2 text-neutral">{a.migrate_days}d</td>
                  {window ? (
                    <td className="py-2 pr-2 font-mono text-micro text-muted-foreground">
                      {window.start.slice(0, 10)} → {window.end.slice(0, 10)}
                    </td>
                  ) : null}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {/* Mobile card fallback */}
      <div className="space-y-3 md:hidden" role="list" aria-label="Migration plan">
        {plan.migration_order.map((a) => {
          const window = sched?.windows.find((w) => w.asset_id === a.asset_id);
          return (
            <div
              key={a.asset_id}
              className="rounded-lg border border-border bg-muted p-3"
              role="listitem"
              data-testid="plan-card"
              data-asset-id={a.asset_id}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-micro font-medium text-muted-foreground">#{a.rank} · {a.asset_id}</span>
                <span className="text-micro text-neutral">{a.migrate_days}d</span>
              </div>
              <div className="mt-2 flex flex-wrap gap-2 text-micro">
                <span className="rounded bg-card px-2 py-1 font-medium text-foreground ring-1 ring-border">{a.algorithm}</span>
                {a.pqc_ready ? (
                  <StatusPill tone="success">PQC-ready</StatusPill>
                ) : (
                  <span className="rounded-full bg-card px-2 py-0.5 text-neutral ring-1 ring-border">{a.criticality}</span>
                )}
              </div>
              {window ? (
                <div className="mt-2 font-mono text-micro text-muted-foreground">
                  {window.start.slice(0, 10)} → {window.end.slice(0, 10)}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function ObjectiveParetoView({ objective }: { objective: ObjectivePlanResponse }) {
  const optimalLane = objective.plans.find((p) => p.strategy === "outcome_optimal") ?? objective.plans[0];
  const doctrineLane = objective.plans.find((p) => p.strategy === "doctrine_formula");
  const qrdSavedPct =
    doctrineLane && doctrineLane.total_qrd > 0
      ? Math.round(((doctrineLane.total_qrd - objective.qrd_optimal) / doctrineLane.total_qrd) * 1000) / 10
      : 0;

  return (
    <div
      className="mt-6 space-y-5 border-t border-border pt-5"
      data-testid="objective-pareto-result"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <p className="font-mono text-label font-semibold uppercase tracking-[0.18em] text-qtrust-600">
            Outcome &amp; Pareto frontier · {objective.sim_spec_version}
          </p>
          <p className="mt-1 text-xs text-muted-foreground">{objective.honesty_note}</p>
        </div>
        {qrdSavedPct > 0 ? (
          <StatusPill tone="success">{qrdSavedPct}% less QRD vs doctrine</StatusPill>
        ) : null}
      </div>

      {/* Strategy comparison cards */}
      <div className="grid gap-3 sm:grid-cols-3">
        {objective.plans.map((lane) => {
          const isOpt = lane.strategy === "outcome_optimal";
          return (
            <div
              key={lane.strategy}
              className={`rounded-xl border p-3.5 ${
                isOpt ? "border-qtrust-600/40 bg-canvas" : "border-border bg-canvas-raised"
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-micro font-semibold uppercase tracking-[0.14em] text-foreground">
                  {lane.strategy.replaceAll("_", " ")}
                </span>
                <StatusPill tone={isOpt ? "success" : "neutral"}>
                  {lane.qrd_ratio_vs_optimal.toFixed(3)}×
                </StatusPill>
              </div>
              <p className="mt-2 font-mono text-xl font-semibold text-foreground tabular-nums">
                {lane.total_qrd.toFixed(1)}{" "}
                <span className="text-micro font-normal text-muted-foreground">QRD</span>
              </p>
              <p className="mt-1 text-micro text-muted-foreground">
                Makespan {lane.makespan_days}d · {lane.description}
              </p>
            </div>
          );
        })}
      </div>

      {/* Pareto frontier across parallel migration tracks */}
      {objective.pareto_frontier && objective.pareto_frontier.length > 0 ? (
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Pareto trade-off: risk vs speed vs cost
          </h4>
          <div className="mt-2 overflow-x-auto rounded-xl border border-border">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-border bg-canvas text-label uppercase tracking-[0.12em] text-muted-foreground">
                  <th className="px-3 py-2 font-semibold">Parallel tracks</th>
                  <th className="px-3 py-2 font-semibold">Makespan</th>
                  <th className="px-3 py-2 font-semibold">Total QRD</th>
                  <th className="px-3 py-2 font-semibold">Risk reduction</th>
                  <th className="px-3 py-2 font-semibold">Est. budget</th>
                </tr>
              </thead>
              <tbody>
                {objective.pareto_frontier.map((pt) => (
                  <tr key={pt.parallel_tracks} className="border-b border-border last:border-0">
                    <td className="px-3 py-2 font-mono font-semibold text-foreground">
                      {pt.parallel_tracks}× team{pt.parallel_tracks > 1 ? "s" : ""}
                    </td>
                    <td className="px-3 py-2 font-mono text-foreground tabular-nums">
                      {pt.makespan_days}d
                    </td>
                    <td className="px-3 py-2 font-mono text-foreground tabular-nums">
                      {pt.total_qrd.toFixed(1)}
                    </td>
                    <td className="px-3 py-2">
                      <StatusPill tone={pt.qrd_reduction_pct > 0 ? "success" : "neutral"}>
                        -{pt.qrd_reduction_pct}%
                      </StatusPill>
                    </td>
                    <td className="px-3 py-2 font-mono text-muted-foreground tabular-nums">
                      ${pt.estimated_cost_usd.toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* Per-asset feature attribution */}
      {optimalLane && optimalLane.schedule.length > 0 ? (
        <div>
          <h4 className="text-xs font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Why this order? (per-asset attribution)
          </h4>
          <ul className="mt-2 space-y-2">
            {optimalLane.schedule.map((step) => (
              <li
                key={step.asset_id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-canvas-raised px-3 py-2 text-micro"
              >
                <div className="flex items-center gap-2">
                  <span className="font-mono font-semibold text-qtrust-600">#{step.rank}</span>
                  <span className="font-mono text-foreground">{step.asset_id}</span>
                  <span className="text-muted-foreground">{step.algorithm}</span>
                </div>
                {step.why ? (
                  <div className="flex flex-wrap items-center gap-2 font-mono text-label text-muted-foreground">
                    <span>QRD share {(step.why.qrd_share * 100).toFixed(1)}%</span>
                    <span>· Smith w/d {step.why.smith_ratio.toFixed(2)}</span>
                    {step.why.unlocks > 0 ? <span>· unlocks {step.why.unlocks}</span> : null}
                    {step.why.neighbor_swap_delta_qrd !== null ? (
                      <span>· swap Δ {step.why.neighbor_swap_delta_qrd >= 0 ? "+" : ""}{step.why.neighbor_swap_delta_qrd}</span>
                    ) : null}
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
