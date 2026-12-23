"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";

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
    purchasable: boolean;
    purchaseNote: string;
  };
  catalog: Record<
    "free" | "pro" | "enterprise",
    {
      tier: "free" | "pro" | "enterprise";
      name: string;
      monthlyPriceUsd: number;
      annualPriceUsd: number;
      features: string[];
      purchasable: boolean;
      purchaseNote: string;
    }
  >;
  providerConfigured: boolean;
  pricingApproved: boolean;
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
    async (activeToken: string, preferredProjectId: string | null) => {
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

      const targetId = preferredProjectId && projRes.projects.some((p) => p.id === preferredProjectId)
        ? preferredProjectId
        : projRes.projects[0]?.id ?? null;
      setSelectedProjectId(targetId);
      if (targetId) {
        await loadProjectDetails(targetId, activeToken);
      }
    },
    [apiFetch, loadProjectDetails],
  );

  const restoredSessionRef = useRef(false);
  useEffect(() => {
    // Restore once on mount. State updates happen in an async callback rather
    // than synchronously in the effect body to avoid cascading renders.
    if (restoredSessionRef.current) return;
    restoredSessionRef.current = true;
    const saved = window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
    if (!saved) return;
    void (async () => {
      await Promise.resolve();
      setToken(saved);
      try {
        await refreshWorkspace(saved, null);
      } catch {
        window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
        setToken(null);
      }
    })();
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
      await refreshWorkspace(res.accessToken, selectedProjectId);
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
      await refreshWorkspace(token, selectedProjectId);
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
      await refreshWorkspace(token, selectedProjectId);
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
      await refreshWorkspace(token, selectedProjectId);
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
      await refreshWorkspace(token, selectedProjectId);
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
        <div className="rounded-2xl border border-night-edge bg-night/90 p-8 shadow-2xl">
          <p className="text-xs font-semibold uppercase tracking-widest text-quantum">
            Q-Trust Enterprise SaaS
          </p>
          <h1 className="mt-2 text-3xl font-bold text-white">
            Post-Quantum Security Command Center
          </h1>
          <p className="mt-2 text-sm text-night-ink-soft">
            Launch a tenant-isolated organization workspace with RBAC, NIST IR 8547 readiness
            scorecards, CodeBERTa AI migration assistance, and tamper-evident audit trails.
          </p>

          <div className="mt-6 flex gap-2 border-b border-night-edge pb-4">
            <button
              type="button"
              onClick={() => setAuthMode("onboard")}
              className={`rounded-lg px-4 py-2 text-sm font-medium ${
                authMode === "onboard"
                  ? "bg-quantum text-night"
                  : "bg-night-raised text-night-ink-soft hover:bg-night-edge"
              }`}
            >
              Onboard Organization
            </button>
            <button
              type="button"
              onClick={() => setAuthMode("login")}
              className={`rounded-lg px-4 py-2 text-sm font-medium ${
                authMode === "login"
                  ? "bg-quantum text-night"
                  : "bg-night-raised text-night-ink-soft hover:bg-night-edge"
              }`}
            >
              Sign In
            </button>
          </div>

          <form onSubmit={handleAuthSubmit} className="mt-6 space-y-4">
            {authMode === "onboard" && (
              <>
                <div>
                  <label htmlFor="ent-org-name" className="block text-xs font-medium text-night-ink-soft">
                    Organization Name
                  </label>
                  <input
                    id="ent-org-name"
                    value={orgName}
                    onChange={(e) => setOrgName(e.target.value)}
                    required
                    className="mt-1 w-full rounded-lg border border-night-edge bg-night-raised px-3 py-2 text-sm text-white"
                  />
                </div>
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label htmlFor="ent-owner-name" className="block text-xs font-medium text-night-ink-soft">
                      Owner Full Name
                    </label>
                    <input
                      id="ent-owner-name"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      required
                      className="mt-1 w-full rounded-lg border border-night-edge bg-night-raised px-3 py-2 text-sm text-white"
                    />
                  </div>
                  <p className="mt-1 text-xs text-night-ink-soft">
                    New workspaces start on the Developer Free tier. Paid tiers activate only after a verified billing checkout and payment webhook.
                  </p>
                </div>
              </>
            )}

            <div>
              <label htmlFor="ent-email" className="block text-xs font-medium text-night-ink-soft">
                Work Email
              </label>
              <input
                id="ent-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="mt-1 w-full rounded-lg border border-night-edge bg-night-raised px-3 py-2 text-sm text-white"
              />
            </div>

            <div>
              <label htmlFor="ent-password" className="block text-xs font-medium text-night-ink-soft">
                Password
              </label>
              <input
                id="ent-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
                minLength={8}
                className="mt-1 w-full rounded-lg border border-night-edge bg-night-raised px-3 py-2 text-sm text-white"
              />
            </div>

            {authError && (
              <p role="alert" className="rounded-lg border border-night-danger/40 bg-night-danger-surface/60 px-3 py-2 text-sm text-night-danger">
                {authError}
              </p>
            )}

            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-quantum px-4 py-2.5 text-sm font-semibold text-night hover:bg-quantum-soft disabled:opacity-60"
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
    <section className="mx-auto w-full max-w-7xl px-6 py-10 text-night-ink">
      {/* Top Organization Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-night-edge bg-night/90 p-5">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl font-bold text-white">{org.name}</h1>
            <span className="rounded-full bg-quantum/20 px-3 py-0.5 text-xs font-semibold uppercase text-quantum-soft">
              {org.planTier} plan
            </span>
          </div>
          <p className="mt-1 text-xs text-night-ink-soft">
            Signed in as {user.fullName} ({user.email}) · Role:{" "}
            <strong className="text-night-ink">{user.role}</strong> · Tenant Isolation: Enforced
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
            className="rounded-lg border border-night-edge bg-night-raised px-3 py-2 text-sm text-white"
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
            className="rounded-lg border border-night-edge px-3 py-2 text-xs font-medium text-night-ink-soft hover:bg-night-edge"
          >
            Sign Out
          </button>
        </div>
      </div>

      {statusBanner && (
        <div role="status" className="mt-4 flex items-center justify-between rounded-xl border border-quantum/30 bg-night-primary-surface/40 px-4 py-2.5 text-sm text-quantum-soft">
          <span>{statusBanner}</span>
          <button type="button" onClick={() => setStatusBanner(null)} className="text-xs underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Navigation Tabs */}
      <div role="tablist" aria-label="Enterprise workspace sections" className="mt-6 flex flex-wrap gap-2 border-b border-night-edge pb-3">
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
                ? "bg-quantum text-night"
                : "bg-night-raised text-night-ink-soft hover:bg-night-edge"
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
            <div className="rounded-xl border border-night-edge bg-night/80 p-5">
              <p className="text-xs uppercase text-night-ink-soft">PQC Readiness Score</p>
              <p className="mt-2 text-3xl font-bold text-quantum">
                {scorecard ? `${scorecard.scorecard.readinessScore}/100` : "—"}
              </p>
              <p className="mt-1 text-xs text-night-ink-soft">
                Grade: <strong>{scorecard?.scorecard.grade ?? "N/A"}</strong>
              </p>
            </div>
            <div className="rounded-xl border border-night-edge bg-night/80 p-5">
              <p className="text-xs uppercase text-night-ink-soft">Migration Progress</p>
              <p className="mt-2 text-3xl font-bold text-night-success">
                {scorecard ? `${scorecard.migrationProgressPct}%` : "0%"}
              </p>
              <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-night-edge">
                <div
                  className="h-full bg-night-success-soft"
                  style={{ width: `${scorecard?.migrationProgressPct ?? 0}%` }}
                />
              </div>
            </div>
            <div className="rounded-xl border border-night-edge bg-night/80 p-5">
              <p className="text-xs uppercase text-night-ink-soft">HNDL Exposure Index</p>
              <p className="mt-2 text-3xl font-bold text-night-warning">
                {scorecard ? scorecard.scorecard.hndlExposureIndex : 0}
              </p>
              <p className="mt-1 text-xs text-night-ink-soft">
                {scorecard?.scorecard.quantumVulnerableAssets ?? 0} quantum-vulnerable assets
              </p>
            </div>
            <div className="rounded-xl border border-night-edge bg-night/80 p-5">
              <p className="text-xs uppercase text-night-ink-soft">Estimated Effort</p>
              <p className="mt-2 text-3xl font-bold text-white">
                {scorecard ? `${scorecard.scorecard.estimatedTotalEffortDays}d` : "0d"}
              </p>
              <p className="mt-1 text-xs text-night-ink-soft">
                Across {scorecard?.scorecard.totalAssets ?? 0} tracked crypto assets
              </p>
            </div>
          </div>

          {/* Compliance Frameworks */}
          {scorecard && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="rounded-xl border border-night-edge bg-night/80 p-5">
                <h2 className="text-base font-semibold text-white">Compliance Posture</h2>
                <div className="mt-4 space-y-3">
                  {scorecard.scorecard.compliance.map((c) => (
                    <div
                      key={c.framework}
                      className="flex items-center justify-between rounded-lg border border-night-edge bg-night-raised/70 px-4 py-3"
                    >
                      <div>
                        <p className="text-sm font-medium text-white">{c.framework}</p>
                        <p className="text-xs text-night-ink-soft">
                          Target deadline: {c.deadlineYear} · {c.passingAssets} passing / {c.failingAssets} failing
                        </p>
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold uppercase ${
                          c.status === "compliant"
                            ? "bg-night-success/20 text-night-success"
                            : c.status === "at_risk"
                              ? "bg-night-warning/20 text-night-warning"
                              : "bg-night-danger/20 text-night-danger"
                        }`}
                      >
                        {c.status.replace("_", " ")}
                      </span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="rounded-xl border border-night-edge bg-night/80 p-5">
                <h2 className="text-base font-semibold text-white">Migration Risk Waves</h2>
                <div className="mt-4 space-y-3 text-sm">
                  <div className="rounded-lg border border-night-danger/30 bg-night-danger-surface/20 p-3">
                    <p className="font-semibold text-night-danger">
                      Wave 1 — Immediate Remediation ({scorecard.scorecard.waves.wave1Immediate.length})
                    </p>
                    <p className="text-xs text-night-ink-soft">
                      Broken classical primitives and Mosca HNDL breaches requiring urgent action.
                    </p>
                  </div>
                  <div className="rounded-lg border border-night-warning/30 bg-night-warning-surface/20 p-3">
                    <p className="font-semibold text-night-warning">
                      Wave 2 — Hybrid PQC Transition ({scorecard.scorecard.waves.wave2Hybrid.length})
                    </p>
                    <p className="text-xs text-night-ink-soft">
                      Shor-vulnerable RSA/ECDSA/ECDH workloads moving to hybrid ML-KEM / ML-DSA.
                    </p>
                  </div>
                  <div className="rounded-lg border border-night-success/30 bg-night-success-surface/20 p-3">
                    <p className="font-semibold text-night-success">
                      Wave 3 — Symmetric Hardening & Verification ({scorecard.scorecard.waves.wave3FullPqc.length})
                    </p>
                    <p className="text-xs text-night-ink-soft">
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
              className="rounded-xl border border-night-edge bg-night/80 p-5 space-y-3"
            >
              <h2 className="text-sm font-semibold text-white">Create Project</h2>
              <input
                aria-label="New project name"
                value={newProjectName}
                onChange={(e) => setNewProjectName(e.target.value)}
                placeholder="e.g. Payments API Gateway"
                className="w-full rounded-lg border border-night-edge bg-night-raised px-3 py-2 text-sm text-white"
              />
              <button
                type="submit"
                disabled={busy}
                className="w-full rounded-lg bg-quantum py-2 text-xs font-semibold text-night hover:bg-quantum-soft"
              >
                Add Project
              </button>
            </form>

            <form
              onSubmit={handleAddAsset}
              className="rounded-xl border border-night-edge bg-night/80 p-5 space-y-3"
            >
              <h2 className="text-sm font-semibold text-white">Register Cryptographic Asset</h2>
              <input
                aria-label="Asset name"
                value={newAssetName}
                onChange={(e) => setNewAssetName(e.target.value)}
                placeholder="Asset name (e.g. TLS Ingress Cert)"
                required
                className="w-full rounded-lg border border-night-edge bg-night-raised px-3 py-2 text-sm text-white"
              />
              <div className="grid grid-cols-2 gap-2">
                <select
                  aria-label="Asset algorithm"
                  value={newAssetAlgo}
                  onChange={(e) => setNewAssetAlgo(e.target.value)}
                  className="rounded-lg border border-night-edge bg-night-raised px-2.5 py-2 text-sm text-white"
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
                  className="rounded-lg border border-night-edge bg-night-raised px-2.5 py-2 text-sm text-white"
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
                className="w-full rounded-lg border border-night-edge bg-night-raised px-3 py-2 text-sm text-white"
              />
              <button
                type="submit"
                disabled={busy || !selectedProjectId}
                className="w-full rounded-lg bg-night-success py-2 text-xs font-semibold text-night hover:bg-night-success-soft"
              >
                Add Crypto Asset
              </button>
            </form>
          </div>

          <div className="lg:col-span-2 rounded-xl border border-night-edge bg-night/80 p-5">
            <h2 className="text-base font-semibold text-white">
              Tracked Cryptographic Assets ({assets.length})
            </h2>
            {assets.length === 0 ? (
              <p className="mt-4 text-sm text-night-ink-soft">
                No assets registered yet. Add an RSA, ECDSA, or ML-KEM asset on the left to generate a
                live NIST PQC readiness scorecard.
              </p>
            ) : (
              <div className="mt-4 overflow-x-auto" tabIndex={0}>
                <table className="w-full text-left text-sm">
                  <caption className="sr-only">Tracked cryptographic assets</caption>
                  <thead className="border-b border-night-edge text-xs uppercase text-night-ink-soft">
                    <tr>
                      <th scope="col" className="py-2 pr-3">Asset</th>
                      <th scope="col" className="py-2 pr-3">Algorithm</th>
                      <th scope="col" className="py-2 pr-3">Criticality</th>
                      <th scope="col" className="py-2">Migration Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-night-edge/80">
                    {assets.map((a) => (
                      <tr key={a.id}>
                        <td className="py-3 pr-3">
                          <p className="font-medium text-white">{a.name}</p>
                          <p className="text-xs text-night-ink-soft">{a.location}</p>
                        </td>
                        <td className="py-3 pr-3 font-mono text-xs text-quantum-soft">{a.algorithm}</td>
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
                            className="rounded border border-night-edge bg-night-raised px-2 py-1 text-xs text-white"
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
            className="rounded-xl border border-night-edge bg-night/80 p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-white">Code-Level PQC Migration Assist</h2>
              <select
                aria-label="Code language"
                value={aiLang}
                onChange={(e) =>
                  setAiLang(e.target.value as "typescript" | "python" | "go" | "java")
                }
                className="rounded-lg border border-night-edge bg-night-raised px-3 py-1.5 text-xs text-white"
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
              className="w-full rounded-lg border border-night-edge bg-night-raised p-3 font-mono text-xs text-night-ink"
            />
            <button
              type="submit"
              disabled={busy}
              className="w-full rounded-lg bg-quantum py-2.5 text-sm font-semibold text-night hover:bg-quantum-soft"
            >
              {busy ? "Analyzing with CodeBERTa v4..." : "Generate PQC Migration Diff"}
            </button>
          </form>

          <div className="rounded-xl border border-night-edge bg-night/80 p-5">
            <h2 className="text-base font-semibold text-white">Recommended PQC Refactor</h2>
            {!aiResult ? (
              <p className="mt-4 text-sm text-night-ink-soft">
                Paste a cryptographic snippet and run analysis to receive CodeBERTa classification
                and a NIST FIPS 203/204/205 migration patch.
              </p>
            ) : (
              <div className="mt-4 space-y-4">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="rounded-full bg-night-danger/20 px-2.5 py-0.5 text-night-danger">
                    Detected: {aiResult.detectedAlgorithm}
                  </span>
                  <span className="rounded-full bg-night-success/20 px-2.5 py-0.5 text-night-success">
                    Target: {aiResult.targetAlgorithm}
                  </span>
                  <span className="rounded-full bg-night-edge px-2.5 py-0.5 text-night-ink-soft">
                    Library: {aiResult.targetLibrary}
                  </span>
                </div>
                <p className="font-mono text-xs text-quantum-soft">{aiResult.installCommand}</p>
                <div>
                  <p className="text-xs font-semibold uppercase text-night-success">
                    Suggested Post-Quantum Replacement
                  </p>
                  <pre className="mt-1 overflow-x-auto rounded-lg border border-night-success/30 bg-night-raised p-3 font-mono text-xs text-night-success-soft" tabIndex={0}>
                    {aiResult.afterSnippet}
                  </pre>
                </div>
                <ul className="list-disc space-y-1 pl-5 text-xs text-night-ink-soft">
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
        <div className="mt-6 rounded-xl border border-night-edge bg-night/80 p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-white">Organization Audit Trail</h2>
            <span
              className={`rounded-full px-3 py-1 text-xs font-semibold ${
                auditVerified
                  ? "bg-night-success/20 text-night-success"
                  : "bg-night-danger/20 text-night-danger"
              }`}
            >
              {auditVerified ? "SHA-256 Hash Chain Verified" : "Integrity Alert"}
            </span>
          </div>
          <div className="mt-4 overflow-x-auto" tabIndex={0}>
            <table className="w-full text-left text-xs">
              <caption className="sr-only">Organization audit trail entries</caption>
              <thead className="border-b border-night-edge uppercase text-night-ink-soft">
                <tr>
                  <th scope="col" className="py-2 pr-3">Timestamp</th>
                  <th scope="col" className="py-2 pr-3">Actor</th>
                  <th scope="col" className="py-2 pr-3">Action</th>
                  <th scope="col" className="py-2 pr-3">Resource</th>
                  <th scope="col" className="py-2">Entry Hash</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-night-edge/80">
                {auditLogs.map((entry) => (
                  <tr key={entry.id}>
                    <td className="py-2.5 pr-3 text-night-ink-soft">
                      {new Date(entry.createdAt).toLocaleString()}
                    </td>
                    <td className="py-2.5 pr-3 text-night-ink">{entry.actorEmail}</td>
                    <td className="py-2.5 pr-3 font-mono text-quantum-soft">{entry.action}</td>
                    <td className="py-2.5 pr-3 text-night-ink-soft">{entry.resourceType}</td>
                    <td className="py-2.5 font-mono text-night-ink-soft">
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
            {(["free", "pro", "enterprise"] as const).map((tier) => {
              const entry = billing.catalog?.[tier];
              const price = entry?.monthlyPriceUsd ?? 0;
              const canBuy = billing.subscription.planTier === tier || Boolean(entry?.purchasable);
              return (
                <div
                  key={tier}
                  className={`rounded-xl border p-5 ${
                    billing.subscription.planTier === tier
                      ? "border-quantum bg-night-primary-surface/20"
                      : "border-night-edge bg-night/80"
                  }`}
                >
                  <p className="text-xs font-semibold uppercase text-quantum-soft">
                    {entry?.name ?? tier}
                  </p>
                  <p className="mt-1 text-2xl font-bold text-white">
                    {price === 0 ? "$0/mo" : `$${price.toLocaleString("en-US")}/mo`}
                  </p>
                  {entry && !entry.purchasable && (
                    <p className="mt-1 text-[11px] font-medium uppercase tracking-wide text-night-ink-soft">
                      Indicative only — not purchasable
                    </p>
                  )}
                  {entry?.purchaseNote && (
                    <p className="mt-2 text-xs text-night-ink-soft">{entry.purchaseNote}</p>
                  )}
                  <button
                    type="button"
                    disabled={busy || billing.subscription.planTier === tier || !canBuy}
                    onClick={() => handleUpgradePlan(tier)}
                    className="mt-4 w-full rounded-lg bg-quantum py-2 text-xs font-semibold text-night disabled:bg-night-edge disabled:text-night-ink-soft"
                  >
                    {billing.subscription.planTier === tier
                      ? "Current Plan"
                      : entry?.purchasable
                        ? `Switch to ${tier}`
                        : "Unavailable"}
                  </button>
                </div>
              );
            })}
          </div>

          <div className="rounded-xl border border-night-edge bg-night/80 p-5">
            <h2 className="text-base font-semibold text-white">Monthly Quota Utilization</h2>
            <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-3">
              {Object.entries(billing.usage).map(([metric, stats]) => (
                <div key={metric} className="rounded-lg border border-night-edge bg-night-raised/70 p-4">
                  <p className="text-xs uppercase text-night-ink-soft">{metric.replace("_", " ")}</p>
                  <p className="mt-1 text-lg font-bold text-white">
                    {stats.used} / {stats.limit}
                  </p>
                  <p className="text-xs text-night-ink-soft">{stats.remaining} remaining</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
