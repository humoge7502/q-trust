"use client";

import React, { useCallback, useEffect, useState } from "react";

interface OrgInfo {
  id: string;
  name: string;
  slug: string;
  planTier: "free" | "pro" | "enterprise";
}

interface UserInfo {
  id: string;
  email: string;
  fullName: string;
  role: "owner" | "admin" | "security_engineer" | "auditor";
}

interface ProjectSummary {
  id: string;
  name: string;
  description: string;
  environment: "production" | "staging" | "development";
  crqcHorizonYears: number;
  assetCount: number;
  readinessScore: number;
  grade: string;
}

interface CryptoAsset {
  id: string;
  name: string;
  algorithm: string;
  keySize: number | null;
  criticality: "Critical" | "High" | "Medium" | "Low";
  location: string;
  internetFacing: boolean;
  dataShelfLifeYears: number;
  migrationStatus: "discovered" | "in_progress" | "hybrid_deployed" | "migrated" | "accepted_risk";
}

interface RiskItem {
  assetId: string;
  name: string;
  algorithm?: string;
  riskScore: number;
  hndlUrgency: "critical" | "high" | "moderate" | "low";
  moscaBreach: boolean;
  wave: 1 | 2 | 3;
  estimatedEffortDays: number;
  recommendedAction: string;
  identified: {
    canonicalName: string;
    quantumCategory: string;
    recommendedTarget: string;
  };
}

interface ScorecardData {
  migrationProgressPct: number;
  scorecard: {
    readinessScore: number;
    grade: string;
    hndlExposureIndex: number;
    totalAssets: number;
    quantumReadyAssets: number;
    quantumVulnerableAssets: number;
    brokenClassicalAssets: number;
    estimatedTotalEffortDays: number;
    compliance: Array<{
      framework: string;
      status: string;
      passingAssets: number;
      failingAssets: number;
      deadlineYear: number;
    }>;
    waves: {
      wave1Immediate: RiskItem[];
      wave2Hybrid: RiskItem[];
      wave3FullPqc: RiskItem[];
    };
    riskItems: RiskItem[];
  };
}

interface AuditEntry {
  id: string;
  actorEmail: string;
  action: string;
  resourceType: string;
  resourceId: string;
  entryHash: string;
  createdAt: string;
}

interface SubscriptionSummary {
  subscription: {
    planTier: "free" | "pro" | "enterprise";
    status: string;
    billingCycle: string;
    currentPeriodEnd: string;
  };
  plan: {
    name: string;
    monthlyPriceUsd: number;
    features: string[];
  };
  usage: Record<string, { used: number; limit: number; remaining: number }>;
}

interface AiAssistResult {
  language: string;
  detectedAlgorithm: string;
  targetAlgorithm: string;
  targetLibrary: string;
  beforeSnippet: string;
  afterSnippet: string;
  unifiedDiff: string;
  installCommand: string;
  verificationChecklist: string[];
  rollbackPlan: string;
}

type ActiveTab = "overview" | "assets" | "ai-assist" | "audit" | "billing";

const TOKEN_STORAGE_KEY = "qtrust_enterprise_jwt";

export function EnterpriseDashboard() {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<UserInfo | null>(null);
  const [org, setOrg] = useState<OrgInfo | null>(null);
  const [authMode, setAuthMode] = useState<"onboard" | "login">("onboard");
  const [authError, setAuthError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Auth form fields
  const [orgName, setOrgName] = useState("Acme Financial Security");
  const [fullName, setFullName] = useState("Alex Rivera");
  const [email, setEmail] = useState("alex@acmefin.example");
  const [password, setPassword] = useState("QuantumSafe2026!");

  // Workspace state
  const [activeTab, setActiveTab] = useState<ActiveTab>("overview");
  const [projects, setProjects] = useState<ProjectSummary[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [assets, setAssets] = useState<CryptoAsset[]>([]);
  const [scorecard, setScorecard] = useState<ScorecardData | null>(null);
  const [auditLogs, setAuditLogs] = useState<AuditEntry[]>([]);
  const [auditVerified, setAuditVerified] = useState(true);
  const [billing, setBilling] = useState<SubscriptionSummary | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);

  // New project / asset forms
  const [newProjectName, setNewProjectName] = useState("");
  const [newAssetName, setNewAssetName] = useState("");
  const [newAssetAlgo, setNewAssetAlgo] = useState("RSA-2048");
  const [newAssetCrit, setNewAssetCrit] = useState<"Critical" | "High" | "Medium" | "Low">("High");
  const [newAssetLocation, setNewAssetLocation] = useState("services/auth/jwt-signer.ts");

  // AI Migration Assistant state
  const [aiLang, setAiLang] = useState<"typescript" | "python" | "go" | "java">("typescript");
  const [aiCode, setAiCode] = useState(
    `import crypto from "node:crypto";\nexport function signToken(data: string, privKey: string) {\n  return crypto.sign("RSA-SHA256", Buffer.from(data), privKey);\n}`,
  );
  const [aiResult, setAiResult] = useState<AiAssistResult | null>(null);

  const apiFetch = useCallback(
    async <T,>(path: string, init?: RequestInit, authToken?: string | null): Promise<T> => {
      const headers = new Headers(init?.headers);
      headers.set("content-type", "application/json");
      const activeToken = authToken !== undefined ? authToken : token;
      if (activeToken) {
        headers.set("authorization", `Bearer ${activeToken}`);
      }
      const res = await fetch(`/api${path}`, { ...init, headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error((data as { error?: string }).error || `Request failed (${res.status})`);
      }
      return data as T;
    },
    [token],
  );

  const loadProjectDetails = useCallback(
    async (projectId: string, activeToken?: string | null) => {
      const [assetRes, scoreRes] = await Promise.all([
        apiFetch<{ assets: CryptoAsset[] }>(`/v1/enterprise/projects/${projectId}/assets`, undefined, activeToken),
        apiFetch<ScorecardData>(`/v1/enterprise/projects/${projectId}/scorecard`, undefined, activeToken),
      ]);
      setAssets(assetRes.assets);
      setScorecard(scoreRes);
    },
    [apiFetch],
  );

  const refreshWorkspace = useCallback(
    async (activeToken: string) => {
      const [meRes, projRes, auditRes, billRes] = await Promise.all([
        apiFetch<{ user: UserInfo; organization: OrgInfo }>("/v1/enterprise/auth/me", undefined, activeToken),
        apiFetch<{ projects: ProjectSummary[] }>("/v1/enterprise/projects", undefined, activeToken),
        apiFetch<{ entries: AuditEntry[]; chainVerified: boolean }>(
          "/v1/enterprise/audit-logs?limit=40",
          undefined,
          activeToken,
        ),
        apiFetch<SubscriptionSummary>("/v1/billing/subscription", undefined, activeToken),
      ]);
      setUser(meRes.user);
      setOrg(meRes.organization);
      setProjects(projRes.projects);
      setAuditLogs(auditRes.entries);
      setAuditVerified(auditRes.chainVerified);
      setBilling(billRes);

      const targetId = selectedProjectId && projRes.projects.some((p) => p.id === selectedProjectId)
        ? selectedProjectId
        : projRes.projects[0]?.id ?? null;
      setSelectedProjectId(targetId);
      if (targetId) {
        await loadProjectDetails(targetId, activeToken);
      }
    },
    [apiFetch, loadProjectDetails, selectedProjectId],
  );

  useEffect(() => {
    const saved = typeof window !== "undefined" ? window.sessionStorage.getItem(TOKEN_STORAGE_KEY) : null;
    if (saved) {
      setToken(saved);
      refreshWorkspace(saved).catch(() => {
        window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
        setToken(null);
      });
    }
  }, [refreshWorkspace]);

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setBusy(true);
    try {
      const res =
        authMode === "onboard"
          ? await apiFetch<{ accessToken: string }>("/v1/billing/onboard", {
              method: "POST",
              body: JSON.stringify({
                organizationName: orgName,
                ownerEmail: email,
                ownerName: fullName,
                password,
                initialProjectName: "Core Payment & Auth Platform",
              }),
            })
          : await apiFetch<{ accessToken: string }>("/v1/enterprise/auth/login", {
              method: "POST",
              body: JSON.stringify({ email, password }),
            });

      window.sessionStorage.setItem(TOKEN_STORAGE_KEY, res.accessToken);
      setToken(res.accessToken);
      await refreshWorkspace(res.accessToken);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateProject(e: React.FormEvent) {
    e.preventDefault();
    if (!newProjectName.trim() || !token) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ project: ProjectSummary }>("/v1/enterprise/projects", {
        method: "POST",
        body: JSON.stringify({
          name: newProjectName.trim(),
          environment: "production",
          crqcHorizonYears: 8,
        }),
      });
      setNewProjectName("");
      setSelectedProjectId(res.project.id);
      await refreshWorkspace(token);
      setStatusBanner(`Created project "${res.project.name}"`);
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "Failed to create project");
    } finally {
      setBusy(false);
    }
  }

  async function handleAddAsset(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProjectId || !newAssetName.trim() || !token) return;
    setBusy(true);
    try {
      await apiFetch(`/v1/enterprise/projects/${selectedProjectId}/assets`, {
        method: "POST",
        body: JSON.stringify({
          name: newAssetName.trim(),
          algorithm: newAssetAlgo,
          criticality: newAssetCrit,
          location: newAssetLocation.trim() || "unspecified",
          internetFacing: true,
          dataShelfLifeYears: 10,
        }),
      });
      setNewAssetName("");
      await refreshWorkspace(token);
      setStatusBanner("Cryptographic asset added and scorecard recalculated.");
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "Failed to add asset");
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateMigrationStatus(
    assetId: string,
    migrationStatus: CryptoAsset["migrationStatus"],
  ) {
    if (!selectedProjectId || !token) return;
    setBusy(true);
    try {
      await apiFetch(`/v1/enterprise/projects/${selectedProjectId}/assets/${assetId}`, {
        method: "PATCH",
        body: JSON.stringify({ migrationStatus }),
      });
      await refreshWorkspace(token);
    } finally {
      setBusy(false);
    }
  }

  async function handleRunAiAssist(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await apiFetch<AiAssistResult>("/v1/ai/migrate/assist", {
        method: "POST",
        body: JSON.stringify({ code: aiCode, language: aiLang }),
      });
      setAiResult(res);
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "AI analysis failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleUpgradePlan(targetPlan: "free" | "pro" | "enterprise") {
    if (!token) return;
    setBusy(true);
    try {
      const checkout = await apiFetch<{ status: string; providerConfigured?: boolean }>(
        "/v1/billing/checkout",
        {
          method: "POST",
          body: JSON.stringify({ targetPlan, billingCycle: "monthly" }),
        },
      );
      await refreshWorkspace(token);
      if (checkout.status === "pending_payment") {
        setStatusBanner(
          checkout.providerConfigured
            ? `Checkout created for ${targetPlan.toUpperCase()} — plan activates after the payment webhook confirms payment.`
            : `Checkout created for ${targetPlan.toUpperCase()} — payment provider is not configured yet; the plan stays unchanged until a verified billing webhook arrives.`,
        );
      } else {
        setStatusBanner(`Subscription updated to ${targetPlan.toUpperCase()} tier.`);
      }
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "Plan upgrade failed");
    } finally {
      setBusy(false);
    }
  }

  function handleLogout() {
    window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    setToken(null);
    setUser(null);
    setOrg(null);
    setProjects([]);
    setAssets([]);
    setScorecard(null);
  }

  if (!token || !user || !org) {
    return (
      <section className="mx-auto w-full max-w-2xl px-6 py-14">
        <div className="rounded-2xl border border-slate-800 bg-slate-950/90 p-8 shadow-2xl">
          <p className="text-xs font-semibold uppercase tracking-widest text-cyan-400">
            Q-Trust Enterprise SaaS
          </p>
          <h1 className="mt-2 text-3xl font-bold text-white">
            Post-Quantum Security Command Center
          </h1>
          <p className="mt-2 text-sm text-slate-300">
            Launch a tenant-isolated organization workspace with RBAC, NIST IR 8547 readiness
            scorecards, CodeBERTa AI migration assistance, and tamper-evident audit trails.
          </p>

          <div className="mt-6 flex gap-2 border-b border-slate-800 pb-4">
            <button
              type="button"
              onClick={() => setAuthMode("onboard")}
              className={`rounded-lg px-4 py-2 text-sm font-medium ${
                authMode === "onboard"
                  ? "bg-cyan-500 text-slate-950"
                  : "bg-slate-900 text-slate-300 hover:bg-slate-800"
              }`}
            >
              Onboard Organization
            </button>
            <button
              type="button"
              onClick={() => setAuthMode("login")}
              className={`rounded-lg px-4 py-2 text-sm font-medium ${
                authMode === "login"
                  ? "bg-cyan-500 text-slate-950"
                  : "bg-slate-900 text-slate-300 hover:bg-slate-800"
              }`}
            >
              Sign In
            </button>
          </div>

          <form onSubmit={handleAuthSubmit} className="mt-6 space-y-4">
            {authMode === "onboard" && (
              <>
                <div>
                  <label htmlFor="ent-org-name" className="block text-xs font-medium text-slate-300">
                    Organization Name
                  </label>
                  <input
                    id="ent-org-name"
                    value={orgName}
                    onChange={(e) => setOrgName(e.target.value)}
                    required
                    className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
                  />
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="ent-owner-name" className="block text-xs font-medium text-slate-300">
                      Owner Full Name
                    </label>
                    <input
                      id="ent-owner-name"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      required
                      className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <p className="mt-1 text-xs text-slate-400">
                    New workspaces start on the Developer Free tier. Paid tiers activate only after a verified billing checkout and payment webhook.
                  </p>
                </div>
              </>
            )}

            <div>
              <label htmlFor="ent-email" className="block text-xs font-medium text-slate-300">
                Work Email
              </label>
              <input
                id="ent-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
              />
            </div>

            <div>
              <label htmlFor="ent-password" className="block text-xs font-medium text-slate-300">
                Password
              </label>
              <input
                id="ent-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={8}
                className="mt-1 w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
              />
            </div>

            {authError && (
              <p role="alert" className="rounded-lg border border-rose-500/40 bg-rose-950/60 px-3 py-2 text-sm text-rose-200">
                {authError}
              </p>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-cyan-500 px-4 py-2.5 text-sm font-semibold text-slate-950 hover:bg-cyan-400 disabled:opacity-60"
            >
              {busy
                ? "Provisioning Workspace..."
                : authMode === "onboard"
                  ? "Create Enterprise Workspace"
                  : "Sign In to Workspace"}
            </button>
          </form>
        </div>
      </section>
    );
  }

  return (
    <section className="mx-auto w-full max-w-7xl px-6 py-10 text-slate-100">
      {/* Top Organization Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-slate-800 bg-slate-950/90 p-5">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold text-white">{org.name}</h1>
            <span className="rounded-full bg-cyan-500/20 px-3 py-0.5 text-xs font-semibold uppercase text-cyan-300">
              {org.planTier} plan
            </span>
          </div>
          <p className="mt-1 text-xs text-slate-400">
            Signed in as {user.fullName} ({user.email}) · Role:{" "}
            <strong className="text-slate-200">{user.role}</strong> · Tenant Isolation: Enforced
          </p>
        </div>
        <div className="flex items-center gap-3">
          <select
            aria-label="Active project"
            value={selectedProjectId ?? ""}
            onChange={(e) => {
              const id = e.target.value;
              setSelectedProjectId(id);
              loadProjectDetails(id).catch(() => {});
            }}
            className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
          >
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} ({p.grade} · {p.readinessScore}/100)
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={handleLogout}
            className="rounded-lg border border-slate-700 px-3 py-2 text-xs font-medium text-slate-300 hover:bg-slate-800"
          >
            Sign Out
          </button>
        </div>
      </div>

      {statusBanner && (
        <div role="status" className="mt-4 flex items-center justify-between rounded-xl border border-cyan-500/30 bg-cyan-950/40 px-4 py-2.5 text-sm text-cyan-100">
          <span>{statusBanner}</span>
          <button type="button" onClick={() => setStatusBanner(null)} className="text-xs underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Navigation Tabs */}
      <div role="tablist" aria-label="Enterprise workspace sections" className="mt-6 flex flex-wrap gap-2 border-b border-slate-800 pb-3">
        {(
          [
            ["overview", "Security Scorecard & Waves"],
            ["assets", "Projects & Asset Inventory"],
            ["ai-assist", "AI Migration Assistant"],
            ["audit", "Tamper-Evident Audit Log"],
            ["billing", "Subscription & Quotas"],
          ] as Array<[ActiveTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            onClick={() => setActiveTab(id)}
            className={`rounded-lg px-4 py-2 text-sm font-medium ${
              activeTab === id
                ? "bg-cyan-500 text-slate-950"
                : "bg-slate-900 text-slate-300 hover:bg-slate-800"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* TAB 1: Security Scorecard & Risk Visualizations */}
      {activeTab === "overview" && (
        <div className="mt-6 space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-5">
              <p className="text-xs uppercase text-slate-400">PQC Readiness Score</p>
              <p className="mt-2 text-3xl font-bold text-cyan-400">
                {scorecard ? `${scorecard.scorecard.readinessScore}/100` : "—"}
              </p>
              <p className="mt-1 text-xs text-slate-300">
                Grade: <strong>{scorecard?.scorecard.grade ?? "N/A"}</strong>
              </p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-5">
              <p className="text-xs uppercase text-slate-400">Migration Progress</p>
              <p className="mt-2 text-3xl font-bold text-emerald-400">
                {scorecard ? `${scorecard.migrationProgressPct}%` : "0%"}
              </p>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-slate-800">
                <div
                  className="h-full bg-emerald-400"
                  style={{ width: `${scorecard?.migrationProgressPct ?? 0}%` }}
                />
              </div>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-5">
              <p className="text-xs uppercase text-slate-400">HNDL Exposure Index</p>
              <p className="mt-2 text-3xl font-bold text-amber-400">
                {scorecard ? scorecard.scorecard.hndlExposureIndex : 0}
              </p>
              <p className="mt-1 text-xs text-slate-400">
                {scorecard?.scorecard.quantumVulnerableAssets ?? 0} quantum-vulnerable assets
              </p>
            </div>
            <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-5">
              <p className="text-xs uppercase text-slate-400">Estimated Effort</p>
              <p className="mt-2 text-3xl font-bold text-white">
                {scorecard ? `${scorecard.scorecard.estimatedTotalEffortDays}d` : "0d"}
              </p>
              <p className="mt-1 text-xs text-slate-400">
                Across {scorecard?.scorecard.totalAssets ?? 0} tracked crypto assets
              </p>
            </div>
          </div>

          {/* Compliance Frameworks */}
          {scorecard && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-5">
                <h2 className="text-base font-semibold text-white">Compliance Posture</h2>
                <div className="mt-4 space-y-3">
                  {scorecard.scorecard.compliance.map((c) => (
                    <div
                      key={c.framework}
                      className="flex items-center justify-between rounded-lg border border-slate-800 bg-slate-900/70 px-4 py-3"
                    >
                      <div>
                        <p className="text-sm font-medium text-white">{c.framework}</p>
                        <p className="text-xs text-slate-400">
                          Target deadline: {c.deadlineYear} · {c.passingAssets} passing / {c.failingAssets} failing
                        </p>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold uppercase ${
                          c.status === "compliant"
                            ? "bg-emerald-500/20 text-emerald-300"
                            : c.status === "at_risk"
                              ? "bg-amber-500/20 text-amber-300"
                              : "bg-rose-500/20 text-rose-300"
                        }`}
                      >
                        {c.status.replace("_", " ")}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-5">
                <h2 className="text-base font-semibold text-white">Migration Risk Waves</h2>
                <div className="mt-4 space-y-3 text-sm">
                  <div className="rounded-lg border border-rose-500/30 bg-rose-950/20 p-3">
                    <p className="font-semibold text-rose-300">
                      Wave 1 — Immediate Remediation ({scorecard.scorecard.waves.wave1Immediate.length})
                    </p>
                    <p className="text-xs text-slate-300">
                      Broken classical primitives and Mosca HNDL breaches requiring urgent action.
                    </p>
                  </div>
                  <div className="rounded-lg border border-amber-500/30 bg-amber-950/20 p-3">
                    <p className="font-semibold text-amber-300">
                      Wave 2 — Hybrid PQC Transition ({scorecard.scorecard.waves.wave2Hybrid.length})
                    </p>
                    <p className="text-xs text-slate-300">
                      Shor-vulnerable RSA/ECDSA/ECDH workloads moving to hybrid ML-KEM / ML-DSA.
                    </p>
                  </div>
                  <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/20 p-3">
                    <p className="font-semibold text-emerald-300">
                      Wave 3 — Symmetric Hardening & Verification ({scorecard.scorecard.waves.wave3FullPqc.length})
                    </p>
                    <p className="text-xs text-slate-300">
                      Grover-weakened symmetric keys and already-compliant PQC assets.
                    </p>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: Projects & Asset Inventory */}
      {activeTab === "assets" && (
        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-3">
          <div className="space-y-6">
            <form
              onSubmit={handleCreateProject}
              className="rounded-xl border border-slate-800 bg-slate-950/80 p-5 space-y-3"
            >
              <h2 className="text-sm font-semibold text-white">Create Project</h2>
              <input
                aria-label="New project name"
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                placeholder="e.g. Payments API Gateway"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
              />
              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-lg bg-cyan-500 py-2 text-xs font-semibold text-slate-950 hover:bg-cyan-400"
              >
                Add Project
              </button>
            </form>

            <form
              onSubmit={handleAddAsset}
              className="rounded-xl border border-slate-800 bg-slate-950/80 p-5 space-y-3"
            >
              <h2 className="text-sm font-semibold text-white">Register Cryptographic Asset</h2>
              <input
                aria-label="Asset name"
                value={newAssetName}
                onChange={(e) => setNewAssetName(e.target.value)}
                placeholder="Asset name (e.g. TLS Ingress Cert)"
                required
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
              />
              <div className="grid grid-cols-2 gap-2">
                <select
                  aria-label="Asset algorithm"
                  value={newAssetAlgo}
                  onChange={(e) => setNewAssetAlgo(e.target.value)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-sm text-white"
                >
                  <option value="RSA-2048">RSA-2048</option>
                  <option value="ECDSA-P256">ECDSA-P256</option>
                  <option value="MD5">MD5</option>
                  <option value="SHA-1">SHA-1</option>
                  <option value="AES-128-GCM">AES-128-GCM</option>
                  <option value="AES-256-GCM">AES-256-GCM</option>
                  <option value="ML-KEM-768">ML-KEM-768</option>
                  <option value="ML-DSA-65">ML-DSA-65</option>
                </select>
                <select
                  aria-label="Asset criticality"
                  value={newAssetCrit}
                  onChange={(e) =>
                    setNewAssetCrit(e.target.value as "Critical" | "High" | "Medium" | "Low")
                  }
                  className="rounded-lg border border-slate-700 bg-slate-900 px-2.5 py-2 text-sm text-white"
                >
                  <option value="Critical">Critical</option>
                  <option value="High">High</option>
                  <option value="Medium">Medium</option>
                  <option value="Low">Low</option>
                </select>
              </div>
              <input
                aria-label="Asset location"
                value={newAssetLocation}
                onChange={(e) => setNewAssetLocation(e.target.value)}
                placeholder="File path or service endpoint"
                className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-white"
              />
              <button
                type="submit"
                disabled={busy || !selectedProjectId}
                className="w-full rounded-lg bg-emerald-500 py-2 text-xs font-semibold text-slate-950 hover:bg-emerald-400"
              >
                Add Crypto Asset
              </button>
            </form>
          </div>

          <div className="lg:col-span-2 rounded-xl border border-slate-800 bg-slate-950/80 p-5">
            <h2 className="text-base font-semibold text-white">
              Tracked Cryptographic Assets ({assets.length})
            </h2>
            {assets.length === 0 ? (
              <p className="mt-4 text-sm text-slate-400">
                No assets registered yet. Add an RSA, ECDSA, or ML-KEM asset on the left to generate a
                live NIST PQC readiness scorecard.
              </p>
            ) : (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-left text-sm">
                  <caption className="sr-only">Tracked cryptographic assets</caption>
                  <thead className="border-b border-slate-800 text-xs uppercase text-slate-400">
                    <tr>
                      <th scope="col" className="py-2 pr-3">Asset</th>
                      <th scope="col" className="py-2 pr-3">Algorithm</th>
                      <th scope="col" className="py-2 pr-3">Criticality</th>
                      <th scope="col" className="py-2">Migration Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/80">
                    {assets.map((a) => (
                      <tr key={a.id}>
                        <td className="py-3 pr-3">
                          <p className="font-medium text-white">{a.name}</p>
                          <p className="text-xs text-slate-400">{a.location}</p>
                        </td>
                        <td className="py-3 pr-3 font-mono text-xs text-cyan-300">{a.algorithm}</td>
                        <td className="py-3 pr-3 text-xs">{a.criticality}</td>
                        <td className="py-3">
                          <select
                            aria-label={`Migration status for ${a.name}`}
                            value={a.migrationStatus}
                            onChange={(e) =>
                              handleUpdateMigrationStatus(
                                a.id,
                                e.target.value as CryptoAsset["migrationStatus"],
                              )
                            }
                            className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-xs text-white"
                          >
                            <option value="discovered">Discovered</option>
                            <option value="in_progress">In Progress</option>
                            <option value="hybrid_deployed">Hybrid Deployed</option>
                            <option value="migrated">Migrated (PQC)</option>
                            <option value="accepted_risk">Accepted Risk</option>
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 3: AI Migration Assistant */}
      {activeTab === "ai-assist" && (
        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
          <form
            onSubmit={handleRunAiAssist}
            className="rounded-xl border border-slate-800 bg-slate-950/80 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">Code-Level PQC Migration Assist</h2>
              <select
                aria-label="Code language"
                value={aiLang}
                onChange={(e) =>
                  setAiLang(e.target.value as "typescript" | "python" | "go" | "java")
                }
                className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-white"
              >
                <option value="typescript">TypeScript</option>
                <option value="python">Python</option>
                <option value="go">Go</option>
                <option value="java">Java</option>
              </select>
            </div>
            <textarea
              aria-label="Source code to analyze"
              value={aiCode}
              onChange={(e) => setAiCode(e.target.value)}
              rows={9}
              className="w-full rounded-lg border border-slate-700 bg-slate-900 p-3 font-mono text-xs text-slate-100"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-cyan-500 py-2.5 text-sm font-semibold text-slate-950 hover:bg-cyan-400"
            >
              {busy ? "Analyzing with CodeBERTa v4..." : "Generate PQC Migration Diff"}
            </button>
          </form>

          <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-5">
            <h2 className="text-base font-semibold text-white">Recommended PQC Refactor</h2>
            {!aiResult ? (
              <p className="mt-4 text-sm text-slate-400">
                Paste a cryptographic snippet and run analysis to receive CodeBERTa classification
                and a NIST FIPS 203/204/205 migration patch.
              </p>
            ) : (
              <div className="mt-4 space-y-4">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="rounded-full bg-rose-500/20 px-2.5 py-0.5 text-rose-300">
                    Detected: {aiResult.detectedAlgorithm}
                  </span>
                  <span className="rounded-full bg-emerald-500/20 px-2.5 py-0.5 text-emerald-300">
                    Target: {aiResult.targetAlgorithm}
                  </span>
                  <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-slate-300">
                    Library: {aiResult.targetLibrary}
                  </span>
                </div>
                <p className="font-mono text-xs text-cyan-300">{aiResult.installCommand}</p>
                <div>
                  <p className="text-xs font-semibold uppercase text-emerald-400">
                    Suggested Post-Quantum Replacement
                  </p>
                  <pre className="mt-1 overflow-x-auto rounded-lg border border-emerald-500/30 bg-slate-900 p-3 font-mono text-xs text-emerald-200">
                    {aiResult.afterSnippet}
                  </pre>
                </div>
                <ul className="list-disc space-y-1 pl-5 text-xs text-slate-300">
                  {aiResult.verificationChecklist.map((s, idx) => (
                    <li key={idx}>{s}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: Tamper-Evident Audit Log */}
      {activeTab === "audit" && (
        <div className="mt-6 rounded-xl border border-slate-800 bg-slate-950/80 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-white">Organization Audit Trail</h2>
            <span
              className={`rounded-full px-3 py-1 text-xs font-semibold ${
                auditVerified
                  ? "bg-emerald-500/20 text-emerald-300"
                  : "bg-rose-500/20 text-rose-300"
              }`}
            >
              {auditVerified ? "SHA-256 Hash Chain Verified" : "Integrity Alert"}
            </span>
          </div>
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-xs">
              <caption className="sr-only">Organization audit trail entries</caption>
              <thead className="border-b border-slate-800 uppercase text-slate-400">
                <tr>
                  <th scope="col" className="py-2 pr-3">Timestamp</th>
                  <th scope="col" className="py-2 pr-3">Actor</th>
                  <th scope="col" className="py-2 pr-3">Action</th>
                  <th scope="col" className="py-2 pr-3">Resource</th>
                  <th scope="col" className="py-2">Entry Hash</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/80">
                {auditLogs.map((entry) => (
                  <tr key={entry.id}>
                    <td className="py-2.5 pr-3 text-slate-400">
                      {new Date(entry.createdAt).toLocaleString()}
                    </td>
                    <td className="py-2.5 pr-3 text-slate-200">{entry.actorEmail}</td>
                    <td className="py-2.5 pr-3 font-mono text-cyan-300">{entry.action}</td>
                    <td className="py-2.5 pr-3 text-slate-300">{entry.resourceType}</td>
                    <td className="py-2.5 font-mono text-slate-400">
                      {entry.entryHash.slice(0, 16)}…
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 5: Subscription & Quotas */}
      {activeTab === "billing" && billing && (
        <div className="mt-6 space-y-6">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            {(["free", "pro", "enterprise"] as const).map((tier) => (
              <div
                key={tier}
                className={`rounded-xl border p-5 ${
                  billing.subscription.planTier === tier
                    ? "border-cyan-400 bg-cyan-950/20"
                    : "border-slate-800 bg-slate-950/80"
                }`}
              >
                <p className="text-xs font-semibold uppercase text-cyan-300">{tier}</p>
                <p className="mt-1 text-2xl font-bold text-white">
                  {tier === "free" ? "$0/mo" : tier === "pro" ? "$299/mo" : "$1,499/mo"}
                </p>
                <button
                  type="button"
                  disabled={busy || billing.subscription.planTier === tier}
                  onClick={() => handleUpgradePlan(tier)}
                  className="mt-4 w-full rounded-lg bg-cyan-500 py-2 text-xs font-semibold text-slate-950 disabled:bg-slate-800 disabled:text-slate-400"
                >
                  {billing.subscription.planTier === tier ? "Current Plan" : `Switch to ${tier}`}
                </button>
              </div>
            ))}
          </div>

          <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-5">
            <h2 className="text-base font-semibold text-white">Monthly Quota Utilization</h2>
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
              {Object.entries(billing.usage).map(([metric, stats]) => (
                <div key={metric} className="rounded-lg border border-slate-800 bg-slate-900/70 p-4">
                  <p className="text-xs uppercase text-slate-400">{metric.replace("_", " ")}</p>
                  <p className="mt-1 text-lg font-bold text-white">
                    {stats.used} / {stats.limit}
                  </p>
                  <p className="text-xs text-slate-400">{stats.remaining} remaining</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
