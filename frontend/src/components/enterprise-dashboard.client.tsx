"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { OperatorAccessInline } from "@/components/operator-access";
import { apiPostJson, OperatorKeyRequiredError } from "@/lib/api";

type EnterpriseRole =
  | "owner"
  | "admin"
  | "security_engineer"
  | "analyst"
  | "auditor"
  | "viewer";

type SimulationProfileId =
  | "hybrid_ml_kem_768"
  | "pure_fips_203_204"
  | "cnsa_2_0_high_assurance"
  | "wave1_critical_only";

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
  role: EnterpriseRole;
}

interface OrganizationChoice {
  id: string;
  name: string | null;
  role: EnterpriseRole;
}

class HttpError extends Error {
  readonly status: number;
  readonly data: Record<string, unknown>;

  constructor(message: string, status: number, data: Record<string, unknown>) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.data = data;
  }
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
    status?: "evaluated" | "no_data";
    disclaimer?: string;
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
      note?: string;
    }>;
    waves: {
      wave1Immediate: RiskItem[];
      wave2Hybrid: RiskItem[];
      wave3FullPqc: RiskItem[];
    };
    riskItems: RiskItem[];
  };
}

interface SimulationResult {
  mode: "simulated_projection";
  mutatesLiveState: false;
  disclaimer: string;
  profile: {
    id: SimulationProfileId;
    label: string;
    description: string;
    targetKem: string;
    targetSignature: string;
    targetSymmetric: string;
    targetHash: string;
    compatibilityRisk: "low" | "moderate" | "high";
  };
  crqcHorizonYears: number;
  assumptions: string[];
  baseline: {
    readinessScore: number;
    grade: string;
    hndlExposureIndex: number;
    totalAssets: number;
    quantumReadyAssets: number;
    quantumVulnerableAssets: number;
    brokenClassicalAssets: number;
    moscaBreaches: number;
  };
  projected: {
    readinessScore: number;
    grade: string;
    hndlExposureIndex: number;
    totalAssets: number;
    quantumReadyAssets: number;
    quantumVulnerableAssets: number;
    brokenClassicalAssets: number;
    moscaBreaches: number;
  };
  delta: {
    readinessScoreGain: number;
    hndlExposureReduction: number;
    assetsMigratedCount: number;
    moscaBreachesResolved: number;
    estimatedEffortDays: number;
  };
  operationalImpact: {
    handshakeOverheadBytes: number;
    signatureOverheadBytes: number;
    compatibilityRisk: "low" | "moderate" | "high";
    rollbackStrategy: string;
    prerequisites: string[];
  };
  assetTransitions: Array<{
    assetId: string;
    name: string;
    location: string;
    beforeAlgorithm: string;
    afterAlgorithm: string;
    changed: boolean;
    wave: 1 | 2 | 3;
    riskBefore: number;
    riskAfter: number;
    estimatedEffortDays: number;
  }>;
  simulatedAt: string;
}

interface OrgMember {
  membershipId: string;
  userId: string;
  email: string;
  fullName: string;
  role: EnterpriseRole;
  joinedAt: string;
}

interface TenantApiKeySummary {
  id: string;
  name: string;
  keyPrefix: string;
  scopes: string[];
  revokedAt: string | null;
  createdAt: string;
}

interface KmsKeyInfo {
  keyId: string;
  version: number;
  status: string;
  scheme: string;
  createdAt: string;
}

interface KmsHybridSignature {
  scheme: "Hybrid-Ed25519-MLDSA65";
  keyId: string;
  payloadSha256: string;
  ed25519SignatureHex: string;
  mlDsa65SignatureHex: string;
  ed25519PublicKeyHex: string;
  mlDsa65PublicKeyHex: string;
  signedAt: string;
}

interface SecurityMonitoringData {
  status: string;
  tenantIsolation: string;
  rbacEnabled: boolean;
  auditChainVerified: boolean;
  auditTotalEntries: number;
  activeKmsKeyId: string | null;
  kmsScheme: string;
  recentEvents: Array<{
    id: string;
    severity: string;
    category: string;
    message: string;
    createdAt: string;
  }>;
  checkedAt: string;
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

type ActiveTab =
  | "overview"
  | "assets"
  | "simulator"
  | "ai-assist"
  | "team"
  | "kms"
  | "audit"
  | "billing";

const TOKEN_STORAGE_KEY = "qtrust_enterprise_jwt";
const REFRESH_STORAGE_KEY = "qtrust_enterprise_refresh";

const ALL_ROLES: Array<{ value: EnterpriseRole; label: string }> = [
  { value: "owner", label: "Organization Owner" },
  { value: "admin", label: "Administrator" },
  { value: "security_engineer", label: "Security Engineer" },
  { value: "analyst", label: "Analyst" },
  { value: "auditor", label: "Auditor" },
  { value: "viewer", label: "Read-Only Viewer" },
];

function triggerJsonDownload(filename: string, payload: unknown) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function EnterpriseDashboard() {
  const [token, setToken] = useState<string | null>(null);
  const [refreshToken, setRefreshToken] = useState<string | null>(null);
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
  const [auditAccessDenied, setAuditAccessDenied] = useState(false);
  const [billing, setBilling] = useState<SubscriptionSummary | null>(null);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [organizationChoices, setOrganizationChoices] = useState<OrganizationChoice[]>([]);
  const [selectedOrgId, setSelectedOrgId] = useState<string>("");

  // Asset filters
  const [assetSearch, setAssetSearch] = useState("");
  const [assetCritFilter, setAssetCritFilter] = useState<string>("all");
  const [assetStatusFilter, setAssetStatusFilter] = useState<string>("all");

  // New project / asset forms
  const [newProjectName, setNewProjectName] = useState("");
  const [newAssetName, setNewAssetName] = useState("");
  const [newAssetAlgo, setNewAssetAlgo] = useState("RSA-2048");
  const [newAssetCrit, setNewAssetCrit] = useState<"Critical" | "High" | "Medium" | "Low">("High");
  const [newAssetLocation, setNewAssetLocation] = useState("services/auth/jwt-signer.ts");

  // What-If Simulator state
  const [simProfile, setSimProfile] = useState<SimulationProfileId>("hybrid_ml_kem_768");
  const [simHorizon, setSimHorizon] = useState<number>(8);
  const [simResult, setSimResult] = useState<SimulationResult | null>(null);

  // AI Migration Assistant state
  const [aiLang, setAiLang] = useState<"typescript" | "python" | "go" | "java">("typescript");
  const [aiCode, setAiCode] = useState(
    `import crypto from "node:crypto";\nexport function signToken(data: string, privKey: string) {\n  return crypto.sign("RSA-SHA256", Buffer.from(data), privKey);\n}`,
  );
  const [aiResult, setAiResult] = useState<AiAssistResult | null>(null);
  const [aiOperatorEndpoint, setAiOperatorEndpoint] = useState<string | null>(null);

  // Team & API Keys state
  const [members, setMembers] = useState<OrgMember[]>([]);
  const [teamAccessDenied, setTeamAccessDenied] = useState(false);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteName, setInviteName] = useState("");
  const [invitePassword, setInvitePassword] = useState("TempSecure2026!");
  const [inviteRole, setInviteRole] = useState<EnterpriseRole>("security_engineer");
  const [apiKeys, setApiKeys] = useState<TenantApiKeySummary[]>([]);
  const [newKeyName, setNewKeyName] = useState("");
  const [revealedKey, setRevealedKey] = useState<string | null>(null);

  // KMS & Security Monitoring state
  const [kmsKeys, setKmsKeys] = useState<KmsKeyInfo[]>([]);
  const [kmsProvider, setKmsProvider] = useState<string>("local-envelope-hybrid-pqc");
  const [kmsAccessDenied, setKmsAccessDenied] = useState(false);
  const [kmsPayload, setKmsPayload] = useState("cbom-manifest-sha256:example-release-v2.2.0");
  const [kmsSignature, setKmsSignature] = useState<KmsHybridSignature | null>(null);
  const [kmsVerifyResult, setKmsVerifyResult] = useState<{ valid: boolean; keyKnown: boolean } | null>(null);
  const [monitoring, setMonitoring] = useState<SecurityMonitoringData | null>(null);

  const apiFetch = useCallback(
    async <T,>(path: string, init?: RequestInit, authToken?: string | null): Promise<T> => {
      const headers = new Headers(init?.headers);
      if (init?.body) {
        headers.set("content-type", "application/json");
      }
      const activeToken = authToken !== undefined ? authToken : token;
      if (activeToken) {
        headers.set("authorization", `Bearer ${activeToken}`);
      }
      const res = await fetch(`/api${path}`, { ...init, headers });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const payload = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
        throw new HttpError(
          typeof payload.error === "string" ? payload.error : `Request failed (${res.status})`,
          res.status,
          payload,
        );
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
      setSimResult(null);
    },
    [apiFetch],
  );

  const loadGovernancePanels = useCallback(
    async (activeToken: string) => {
      // Members & API keys require members:manage / apikeys:manage (owner/admin)
      try {
        const [memRes, keyRes] = await Promise.all([
          apiFetch<{ members: OrgMember[] }>("/v1/enterprise/org/members", undefined, activeToken),
          apiFetch<{ apiKeys: TenantApiKeySummary[] }>("/v1/enterprise/api-keys", undefined, activeToken),
        ]);
        setMembers(memRes.members);
        setApiKeys(keyRes.apiKeys);
        setTeamAccessDenied(false);
      } catch {
        setMembers([]);
        setApiKeys([]);
        setTeamAccessDenied(true);
      }

      // KMS status requires kms:sign (owner/admin/security_engineer)
      try {
        const kmsRes = await apiFetch<{ provider: string; keys: KmsKeyInfo[] }>(
          "/v1/enterprise/kms/status",
          undefined,
          activeToken,
        );
        setKmsProvider(kmsRes.provider);
        setKmsKeys(kmsRes.keys);
        setKmsAccessDenied(false);
      } catch {
        setKmsKeys([]);
        setKmsAccessDenied(true);
      }

      // Security monitoring requires audit:read
      try {
        const monRes = await apiFetch<SecurityMonitoringData>(
          "/v1/enterprise/security/monitoring",
          undefined,
          activeToken,
        );
        setMonitoring(monRes);
      } catch {
        setMonitoring(null);
      }
    },
    [apiFetch],
  );

  const refreshWorkspace = useCallback(
    async (activeToken: string, preferredProjectId: string | null) => {
      const [meRes, projRes, billRes] = await Promise.all([
        apiFetch<{ user: UserInfo; organization: OrgInfo }>("/v1/enterprise/auth/me", undefined, activeToken),
        apiFetch<{ projects: ProjectSummary[] }>("/v1/enterprise/projects", undefined, activeToken),
        apiFetch<SubscriptionSummary>("/v1/billing/subscription", undefined, activeToken),
      ]);
      setUser(meRes.user);
      setOrg(meRes.organization);
      setProjects(projRes.projects);
      setBilling(billRes);

      try {
        const auditRes = await apiFetch<{ entries: AuditEntry[]; chainVerified: boolean }>(
          "/v1/enterprise/audit-logs?limit=50",
          undefined,
          activeToken,
        );
        setAuditLogs(auditRes.entries);
        setAuditVerified(auditRes.chainVerified);
        setAuditAccessDenied(false);
      } catch {
        setAuditLogs([]);
        setAuditAccessDenied(true);
      }

      const targetId =
        preferredProjectId && projRes.projects.some((p) => p.id === preferredProjectId)
          ? preferredProjectId
          : projRes.projects[0]?.id ?? null;
      setSelectedProjectId(targetId);
      if (targetId) {
        await loadProjectDetails(targetId, activeToken);
      }
      await loadGovernancePanels(activeToken);
    },
    [apiFetch, loadGovernancePanels, loadProjectDetails],
  );

  const restoredSessionRef = useRef(false);
  useEffect(() => {
    if (restoredSessionRef.current) return;
    restoredSessionRef.current = true;
    const saved = window.sessionStorage.getItem(TOKEN_STORAGE_KEY);
    const savedRefresh = window.sessionStorage.getItem(REFRESH_STORAGE_KEY);
    if (!saved) return;
    void (async () => {
      await Promise.resolve();
      setToken(saved);
      if (savedRefresh) setRefreshToken(savedRefresh);
      try {
        await refreshWorkspace(saved, null);
      } catch {
        window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
        window.sessionStorage.removeItem(REFRESH_STORAGE_KEY);
        setToken(null);
        setRefreshToken(null);
      }
    })();
  }, [refreshWorkspace]);

  const filteredAssets = useMemo(() => {
    const q = assetSearch.trim().toLowerCase();
    return assets.filter((a) => {
      if (assetCritFilter !== "all" && a.criticality !== assetCritFilter) return false;
      if (assetStatusFilter !== "all" && a.migrationStatus !== assetStatusFilter) return false;
      if (q) {
        const hay = `${a.name} ${a.algorithm} ${a.location}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [assets, assetSearch, assetCritFilter, assetStatusFilter]);

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setBusy(true);
    try {
      const res =
        authMode === "onboard"
          ? await apiFetch<{ accessToken: string; refreshToken?: string }>("/v1/billing/onboard", {
              method: "POST",
              body: JSON.stringify({
                organizationName: orgName,
                ownerEmail: email,
                ownerName: fullName,
                password,
                initialProjectName: "Core Payment & Auth Platform",
              }),
            })
          : await apiFetch<{ accessToken: string; refreshToken?: string }>("/v1/enterprise/auth/login", {
              method: "POST",
              body: JSON.stringify({
                email,
                password,
                ...(selectedOrgId ? { orgId: selectedOrgId } : {}),
              }),
            });

      setOrganizationChoices([]);
      setSelectedOrgId("");
      window.sessionStorage.setItem(TOKEN_STORAGE_KEY, res.accessToken);
      if (res.refreshToken) {
        window.sessionStorage.setItem(REFRESH_STORAGE_KEY, res.refreshToken);
        setRefreshToken(res.refreshToken);
      }
      setToken(res.accessToken);
      await refreshWorkspace(res.accessToken, selectedProjectId);
    } catch (err) {
      if (
        authMode === "login" &&
        err instanceof HttpError &&
        err.status === 409 &&
        err.data.code === "organization_selection_required"
      ) {
        const rawChoices = Array.isArray(err.data.organizations) ? err.data.organizations : [];
        const choices = rawChoices.filter(
          (choice): choice is OrganizationChoice =>
            typeof choice === "object" &&
            choice !== null &&
            typeof (choice as { id?: unknown }).id === "string",
        );
        setOrganizationChoices(choices);
        setSelectedOrgId(choices[0]?.id ?? "");
        setAuthError(
          choices.length > 0 ? "Select an organization to continue." : err.message,
        );
        return;
      }
      setAuthError(err instanceof Error ? err.message : "Authentication failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    if (token) {
      try {
        await apiFetch(
          "/v1/enterprise/auth/logout",
          {
            method: "POST",
            body: JSON.stringify(refreshToken ? { refreshToken } : {}),
          },
          token,
        );
      } catch {
        // Proceed with local cleanup even if token was already expired/revoked.
      }
    }
    window.sessionStorage.removeItem(TOKEN_STORAGE_KEY);
    window.sessionStorage.removeItem(REFRESH_STORAGE_KEY);
    setToken(null);
    setRefreshToken(null);
    setUser(null);
    setOrg(null);
    setProjects([]);
    setAssets([]);
    setScorecard(null);
    setSimResult(null);
    setMembers([]);
    setApiKeys([]);
    setKmsKeys([]);
    setMonitoring(null);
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
      await refreshWorkspace(token, res.project.id);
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

  async function handleDeleteAsset(assetId: string, assetName: string) {
    if (!selectedProjectId || !token) return;
    setBusy(true);
    try {
      await apiFetch(`/v1/enterprise/projects/${selectedProjectId}/assets/${assetId}`, {
        method: "DELETE",
      });
      await refreshWorkspace(token, selectedProjectId);
      setStatusBanner(`Removed asset "${assetName}" from inventory.`);
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "Failed to remove asset");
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
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "Failed to update migration status");
    } finally {
      setBusy(false);
    }
  }

  async function handleExportCbom() {
    if (!selectedProjectId || !token) return;
    setBusy(true);
    try {
      const cbom = await apiFetch<Record<string, unknown>>(
        `/v1/enterprise/projects/${selectedProjectId}/cbom`,
      );
      const proj = projects.find((p) => p.id === selectedProjectId);
      const safeName = (proj?.name ?? "project").toLowerCase().replace(/[^a-z0-9]+/g, "-");
      triggerJsonDownload(`qtrust-cbom-${safeName}.cdx.json`, cbom);
      setStatusBanner("Exported CycloneDX 1.6 CBOM JSON.");
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "Failed to export CBOM");
    } finally {
      setBusy(false);
    }
  }

  async function handleDownloadExecutiveReport() {
    if (!token) return;
    setBusy(true);
    try {
      const report = await apiFetch<Record<string, unknown>>("/v1/billing/enterprise-report");
      const safeOrg = (org?.slug ?? "organization").replace(/[^a-z0-9-]+/g, "-");
      triggerJsonDownload(`qtrust-executive-report-${safeOrg}.json`, report);
      setStatusBanner("Generated and downloaded Executive Quantum-Readiness Report.");
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "Failed to generate report");
    } finally {
      setBusy(false);
    }
  }

  async function handleRunSimulation(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedProjectId || !token) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ simulation: SimulationResult }>(
        `/v1/enterprise/projects/${selectedProjectId}/simulate`,
        {
          method: "POST",
          body: JSON.stringify({
            profileId: simProfile,
            crqcHorizonYears: simHorizon,
          }),
        },
      );
      setSimResult(res.simulation);
      setStatusBanner("Simulated projection computed — live project assets were not modified.");
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "Simulation failed");
    } finally {
      setBusy(false);
    }
  }

  async function runAiAssist() {
    setBusy(true);
    setAiOperatorEndpoint(null);
    try {
      const res = await apiPostJson<AiAssistResult>("/v1/ai/migrate/assist", {
        code: aiCode,
        language: aiLang,
      });
      setAiResult(res);
    } catch (err) {
      if (err instanceof OperatorKeyRequiredError) {
        setAiOperatorEndpoint(err.endpoint);
        return;
      }
      setStatusBanner(err instanceof Error ? err.message : "Migration patch generation failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleRunAiAssist(e: React.FormEvent) {
    e.preventDefault();
    await runAiAssist();
  }

  async function handleInviteMember(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !inviteEmail.trim() || !inviteName.trim()) return;
    setBusy(true);
    try {
      const invitedEmail = inviteEmail.trim();
      const res = await apiFetch<{ delivered?: boolean; providerConfigured?: boolean }>(
        "/v1/enterprise/org/members",
        {
          method: "POST",
          body: JSON.stringify({
            email: invitedEmail,
            fullName: inviteName.trim(),
            password: invitePassword,
            role: inviteRole,
          }),
        },
      );
      setInviteEmail("");
      setInviteName("");
      await refreshWorkspace(token, selectedProjectId);
      if (res.delivered === true) {
        setStatusBanner(`Invited member with role ${inviteRole}.`);
      } else if (res.providerConfigured) {
        setStatusBanner(
          `Invitation for ${invitedEmail} was recorded, but email delivery failed. Retry the invite or share the invitation token manually.`,
        );
      } else {
        setStatusBanner(
          `Invitation for ${invitedEmail} was recorded, but email delivery is not configured. Configure QTRUST_EMAIL_WEBHOOK_URL and retry the invite.`,
        );
      }
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "Failed to invite member");
    } finally {
      setBusy(false);
    }
  }

  async function handleChangeMemberRole(membershipId: string, role: EnterpriseRole) {
    if (!token) return;
    setBusy(true);
    try {
      await apiFetch(`/v1/enterprise/org/members/${membershipId}`, {
        method: "PATCH",
        body: JSON.stringify({ role }),
      });
      await refreshWorkspace(token, selectedProjectId);
      setStatusBanner(`Updated member role to ${role}.`);
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "Failed to update member role");
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveMember(membershipId: string, memberEmail: string) {
    if (!token) return;
    setBusy(true);
    try {
      await apiFetch(`/v1/enterprise/org/members/${membershipId}`, {
        method: "DELETE",
      });
      await refreshWorkspace(token, selectedProjectId);
      setStatusBanner(`Revoked organization access for ${memberEmail}.`);
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "Failed to revoke member access");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateApiKey(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !newKeyName.trim()) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ plaintextKey: string; apiKey: TenantApiKeySummary }>(
        "/v1/enterprise/api-keys",
        {
          method: "POST",
          body: JSON.stringify({
            name: newKeyName.trim(),
            scopes: ["scan:write", "projects:read", "assets:read"],
          }),
        },
      );
      setRevealedKey(res.plaintextKey);
      setNewKeyName("");
      await refreshWorkspace(token, selectedProjectId);
      setStatusBanner(`Created scoped API key "${res.apiKey.name}". Copy it now — it will not be shown again.`);
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "Failed to create API key");
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeApiKey(keyId: string) {
    if (!token) return;
    setBusy(true);
    try {
      await apiFetch(`/v1/enterprise/api-keys/${keyId}`, { method: "DELETE" });
      await refreshWorkspace(token, selectedProjectId);
      setStatusBanner("Revoked scoped tenant API key.");
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "Failed to revoke API key");
    } finally {
      setBusy(false);
    }
  }

  async function handleKmsSign(e: React.FormEvent) {
    e.preventDefault();
    if (!token || !kmsPayload.trim()) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ signature: KmsHybridSignature }>("/v1/enterprise/kms/sign", {
        method: "POST",
        body: JSON.stringify({ payload: kmsPayload }),
      });
      setKmsSignature(res.signature);
      setKmsVerifyResult(null);
      await refreshWorkspace(token, selectedProjectId);
      setStatusBanner(`Signed payload with ${res.signature.scheme} (${res.signature.keyId}).`);
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "KMS signing failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleKmsVerify() {
    if (!token || !kmsSignature) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ valid: boolean; keyKnown: boolean }>("/v1/enterprise/kms/verify", {
        method: "POST",
        body: JSON.stringify({ payload: kmsPayload, signature: kmsSignature }),
      });
      setKmsVerifyResult(res);
      setStatusBanner(
        res.valid
          ? "Hybrid Ed25519 + ML-DSA-65 signature verified against organization key ring."
          : "Signature verification failed.",
      );
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "KMS verification failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleKmsRotate() {
    if (!token) return;
    setBusy(true);
    try {
      const res = await apiFetch<{ activeKey: KmsKeyInfo }>("/v1/enterprise/kms/rotate", {
        method: "POST",
        body: JSON.stringify({}),
      });
      await refreshWorkspace(token, selectedProjectId);
      setStatusBanner(`Rotated per-tenant KMS key to ${res.activeKey.keyId}.`);
    } catch (err) {
      setStatusBanner(err instanceof Error ? err.message : "KMS rotation failed");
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
            Launch a tenant-isolated organization workspace with 6-role RBAC, NIST IR 8547
            readiness scorecards, deterministic migration simulation, CycloneDX 1.6 CBOM export,
            hybrid PQC KMS, and tamper-evident audit trails.
          </p>

          <div className="mt-6 flex gap-2 border-b border-night-edge pb-4">
            <button
              type="button"
              onClick={() => {
                setAuthMode("onboard");
                setOrganizationChoices([]);
                setSelectedOrgId("");
                setAuthError(null);
              }}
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
              onClick={() => {
                setAuthMode("login");
                setOrganizationChoices([]);
                setSelectedOrgId("");
                setAuthError(null);
              }}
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

            {authMode === "login" && organizationChoices.length > 0 && (
              <div>
                <label htmlFor="ent-organization" className="block text-xs font-medium text-night-ink-soft">
                  Organization
                </label>
                <select
                  id="ent-organization"
                  aria-label="Organization"
                  value={selectedOrgId}
                  onChange={(e) => setSelectedOrgId(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-night-edge bg-night-raised px-3 py-2 text-sm text-white"
                >
                  {organizationChoices.map((choice) => (
                    <option key={choice.id} value={choice.id}>
                      {choice.name ?? "Unnamed organization"} ({choice.role})
                    </option>
                  ))}
                </select>
              </div>
            )}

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
        <div className="flex flex-wrap items-center gap-2">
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
            disabled={busy}
            onClick={handleDownloadExecutiveReport}
            className="rounded-lg border border-quantum/40 bg-quantum/10 px-3 py-2 text-xs font-semibold text-quantum-soft hover:bg-quantum/20 disabled:opacity-50"
          >
            Executive Report
          </button>
          <button
            type="button"
            onClick={() => void handleLogout()}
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
            ["overview", "Executive Control Center"],
            ["assets", "Projects & CBOM Inventory"],
            ["simulator", "What-If Simulator"],
            ["ai-assist", "Migration Patch Assist"],
            ["team", "Team, RBAC & API Keys"],
            ["kms", "KMS & Security"],
            ["audit", "Audit Trail"],
            ["billing", "Subscription & Quotas"],
          ] as Array<[ActiveTab, string]>
        ).map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={activeTab === id}
            onClick={() => setActiveTab(id)}
            className={`rounded-lg px-3.5 py-2 text-xs font-medium transition ${
              activeTab === id
                ? "bg-quantum text-night font-semibold"
                : "bg-night-raised text-night-ink-soft hover:bg-night-edge"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* TAB 1: Executive Control Center */}
      {activeTab === "overview" && (
        <div className="mt-6 space-y-6">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <div className="rounded-xl border border-night-edge bg-night/80 p-5">
              <p className="text-xs uppercase text-night-ink-soft">PQC Readiness Score</p>
              <p className="mt-2 text-3xl font-bold text-quantum">
                {scorecard?.scorecard.status === "no_data"
                  ? "No data"
                  : scorecard
                    ? `${scorecard.scorecard.readinessScore}/100`
                    : "—"}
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
                {scorecard?.scorecard.quantumVulnerableAssets ?? 0} quantum-vulnerable ·{" "}
                {scorecard?.scorecard.brokenClassicalAssets ?? 0} broken classical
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

          {scorecard?.scorecard.disclaimer && (
            <p className="rounded-lg border border-night-edge bg-night-raised/60 px-4 py-2.5 text-xs text-night-ink-soft">
              {scorecard.scorecard.disclaimer}
            </p>
          )}

          {scorecard && (
            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="rounded-xl border border-night-edge bg-night/80 p-5">
                <div className="flex items-center justify-between">
                  <h2 className="text-base font-semibold text-white">Compliance Framework Mapping</h2>
                  <span className="text-[11px] text-night-ink-soft">Heuristic gap analysis</span>
                </div>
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
                              : c.status === "no_data"
                                ? "bg-night-edge text-night-ink-soft"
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

      {/* TAB 2: Projects & CBOM Inventory */}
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
                className="w-full rounded-lg bg-quantum py-2 text-xs font-semibold text-night hover:bg-quantum-soft disabled:opacity-50"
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
                  <option value="X25519MLKEM768">X25519MLKEM768</option>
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
                className="w-full rounded-lg bg-night-success py-2 text-xs font-semibold text-night hover:bg-night-success-soft disabled:opacity-50"
              >
                Add Crypto Asset
              </button>
            </form>
          </div>

          <div className="lg:col-span-2 rounded-xl border border-night-edge bg-night/80 p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-base font-semibold text-white">
                Tracked Cryptographic Assets ({filteredAssets.length}/{assets.length})
              </h2>
              <button
                type="button"
                disabled={busy || !selectedProjectId}
                onClick={handleExportCbom}
                className="rounded-lg border border-quantum/40 bg-quantum/10 px-3 py-1.5 text-xs font-semibold text-quantum-soft hover:bg-quantum/20 disabled:opacity-50"
              >
                Export CycloneDX 1.6 CBOM
              </button>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-2 sm:grid-cols-3">
              <input
                aria-label="Search assets"
                value={assetSearch}
                onChange={(e) => setAssetSearch(e.target.value)}
                placeholder="Search name, algorithm, path..."
                className="rounded-lg border border-night-edge bg-night-raised px-3 py-1.5 text-xs text-white"
              />
              <select
                aria-label="Filter by criticality"
                value={assetCritFilter}
                onChange={(e) => setAssetCritFilter(e.target.value)}
                className="rounded-lg border border-night-edge bg-night-raised px-2.5 py-1.5 text-xs text-white"
              >
                <option value="all">All Criticalities</option>
                <option value="Critical">Critical</option>
                <option value="High">High</option>
                <option value="Medium">Medium</option>
                <option value="Low">Low</option>
              </select>
              <select
                aria-label="Filter by migration status"
                value={assetStatusFilter}
                onChange={(e) => setAssetStatusFilter(e.target.value)}
                className="rounded-lg border border-night-edge bg-night-raised px-2.5 py-1.5 text-xs text-white"
              >
                <option value="all">All Statuses</option>
                <option value="discovered">Discovered</option>
                <option value="in_progress">In Progress</option>
                <option value="hybrid_deployed">Hybrid Deployed</option>
                <option value="migrated">Migrated (PQC)</option>
                <option value="accepted_risk">Accepted Risk</option>
              </select>
            </div>

            {filteredAssets.length === 0 ? (
              <p className="mt-4 text-sm text-night-ink-soft">
                {assets.length === 0
                  ? "No assets registered yet. Add an RSA, ECDSA, or ML-KEM asset on the left to generate a live NIST PQC readiness scorecard."
                  : "No assets match your active search or filter criteria."}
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
                      <th scope="col" className="py-2 pr-3">Migration Status</th>
                      <th scope="col" className="py-2">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-night-edge/80">
                    {filteredAssets.map((a) => (
                      <tr key={a.id}>
                        <td className="py-3 pr-3">
                          <p className="font-medium text-white">{a.name}</p>
                          <p className="text-xs text-night-ink-soft">{a.location}</p>
                        </td>
                        <td className="py-3 pr-3 font-mono text-xs text-quantum-soft">{a.algorithm}</td>
                        <td className="py-3 pr-3 text-xs">{a.criticality}</td>
                        <td className="py-3 pr-3">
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
                        <td className="py-3">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleDeleteAsset(a.id, a.name)}
                            className="rounded border border-night-danger/40 px-2 py-1 text-xs text-night-danger hover:bg-night-danger/10 disabled:opacity-50"
                          >
                            Delete
                          </button>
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

      {/* TAB 3: Deterministic Migration What-If Simulator */}
      {activeTab === "simulator" && (
        <div className="mt-6 space-y-6">
          <form
            onSubmit={handleRunSimulation}
            className="rounded-xl border border-night-edge bg-night/80 p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-white">
                  Deterministic PQC Migration What-If Simulator
                </h2>
                <p className="mt-1 text-xs text-night-ink-soft">
                  Model readiness gain, HNDL exposure reduction, operational overhead, and rollback
                  requirements before touching live infrastructure.
                </p>
              </div>
              <span className="rounded-full border border-quantum/40 bg-quantum/10 px-3 py-1 text-[11px] font-semibold uppercase text-quantum-soft">
                Read-only projection · Does not mutate live assets
              </span>
            </div>

            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
              <div>
                <label htmlFor="sim-profile" className="block text-xs font-medium text-night-ink-soft">
                  Target PQC Migration Profile
                </label>
                <select
                  id="sim-profile"
                  value={simProfile}
                  onChange={(e) => setSimProfile(e.target.value as SimulationProfileId)}
                  className="mt-1 w-full rounded-lg border border-night-edge bg-night-raised px-3 py-2 text-xs text-white"
                >
                  <option value="hybrid_ml_kem_768">Hybrid TLS 1.3 + FIPS 203/204 (X25519MLKEM768 + ML-DSA-65)</option>
                  <option value="pure_fips_203_204">Pure NIST FIPS 203/204 (ML-KEM-768 + ML-DSA-65)</option>
                  <option value="cnsa_2_0_high_assurance">CNSA 2.0 High-Assurance (ML-KEM-1024 + ML-DSA-87)</option>
                  <option value="wave1_critical_only">Wave 1 Only (Broken Classical & HNDL Breaches)</option>
                </select>
              </div>

              <div>
                <label htmlFor="sim-horizon" className="block text-xs font-medium text-night-ink-soft">
                  CRQC Threat Horizon (Years): {simHorizon}y
                </label>
                <input
                  id="sim-horizon"
                  type="range"
                  min={3}
                  max={15}
                  value={simHorizon}
                  onChange={(e) => setSimHorizon(Number(e.target.value))}
                  className="mt-2.5 w-full accent-quantum"
                />
              </div>

              <div className="flex items-end">
                <button
                  type="submit"
                  disabled={busy || !selectedProjectId}
                  className="w-full rounded-lg bg-quantum px-4 py-2.5 text-xs font-semibold text-night hover:bg-quantum-soft disabled:opacity-50"
                >
                  {busy ? "Simulating..." : "Run Deterministic Simulation"}
                </button>
              </div>
            </div>
          </form>

          {simResult && (
            <div className="space-y-6">
              <div className="rounded-xl border border-night-warning/40 bg-night-warning-surface/20 px-4 py-3 text-xs text-night-warning">
                <strong>SIMULATED PROJECTION:</strong> {simResult.disclaimer}
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-xl border border-night-edge bg-night/80 p-5">
                  <p className="text-xs uppercase text-night-ink-soft">Readiness Score</p>
                  <p className="mt-2 text-2xl font-bold text-white">
                    {simResult.baseline.readinessScore} →{" "}
                    <span className="text-night-success">{simResult.projected.readinessScore}</span>
                  </p>
                  <p className="mt-1 text-xs text-night-success">
                    +{simResult.delta.readinessScoreGain} pts ({simResult.baseline.grade} → {simResult.projected.grade})
                  </p>
                </div>

                <div className="rounded-xl border border-night-edge bg-night/80 p-5">
                  <p className="text-xs uppercase text-night-ink-soft">HNDL Exposure Index</p>
                  <p className="mt-2 text-2xl font-bold text-white">
                    {simResult.baseline.hndlExposureIndex} →{" "}
                    <span className="text-quantum">{simResult.projected.hndlExposureIndex}</span>
                  </p>
                  <p className="mt-1 text-xs text-night-ink-soft">
                    -{simResult.delta.hndlExposureReduction} pts · {simResult.delta.moscaBreachesResolved} Mosca breaches resolved
                  </p>
                </div>

                <div className="rounded-xl border border-night-edge bg-night/80 p-5">
                  <p className="text-xs uppercase text-night-ink-soft">Estimated Effort</p>
                  <p className="mt-2 text-2xl font-bold text-white">
                    {simResult.delta.estimatedEffortDays}d
                  </p>
                  <p className="mt-1 text-xs text-night-ink-soft">
                    {simResult.delta.assetsMigratedCount} of {simResult.baseline.totalAssets} assets transitioned
                  </p>
                </div>

                <div className="rounded-xl border border-night-edge bg-night/80 p-5">
                  <p className="text-xs uppercase text-night-ink-soft">Operational Overhead</p>
                  <p className="mt-2 text-xl font-bold text-white">
                    +{simResult.operationalImpact.handshakeOverheadBytes} B KEM
                  </p>
                  <p className="mt-1 text-xs text-night-ink-soft">
                    +{simResult.operationalImpact.signatureOverheadBytes} B sig · Compat risk:{" "}
                    <strong className="uppercase">{simResult.operationalImpact.compatibilityRisk}</strong>
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-night-edge bg-night/80 p-5">
                  <h3 className="text-sm font-semibold text-white">Rollback Strategy & Prerequisites</h3>
                  <p className="mt-2 text-xs text-night-ink-soft">
                    {simResult.operationalImpact.rollbackStrategy}
                  </p>
                  <ul className="mt-3 list-disc space-y-1 pl-5 text-xs text-night-ink-soft">
                    {simResult.operationalImpact.prerequisites.map((p, idx) => (
                      <li key={idx}>{p}</li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-xl border border-night-edge bg-night/80 p-5">
                  <h3 className="text-sm font-semibold text-white">Transparent Model Assumptions</h3>
                  <ul className="mt-2 list-disc space-y-1.5 pl-5 text-xs text-night-ink-soft">
                    {simResult.assumptions.map((a, idx) => (
                      <li key={idx}>{a}</li>
                    ))}
                  </ul>
                </div>
              </div>

              {simResult.assetTransitions.length > 0 && (
                <div className="rounded-xl border border-night-edge bg-night/80 p-5">
                  <h3 className="text-sm font-semibold text-white">Projected Asset Transitions</h3>
                  <div className="mt-3 overflow-x-auto" tabIndex={0}>
                    <table className="w-full text-left text-xs">
                      <caption className="sr-only">Projected asset migration transitions</caption>
                      <thead className="border-b border-night-edge uppercase text-night-ink-soft">
                        <tr>
                          <th scope="col" className="py-2 pr-3">Asset</th>
                          <th scope="col" className="py-2 pr-3">Before</th>
                          <th scope="col" className="py-2 pr-3">Projected Target</th>
                          <th scope="col" className="py-2 pr-3">Risk Score</th>
                          <th scope="col" className="py-2">Effort</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-night-edge/80">
                        {simResult.assetTransitions.map((t) => (
                          <tr key={t.assetId}>
                            <td className="py-2.5 pr-3 text-white">{t.name}</td>
                            <td className="py-2.5 pr-3 font-mono text-night-warning">{t.beforeAlgorithm}</td>
                            <td className="py-2.5 pr-3 font-mono text-night-success">
                              {t.afterAlgorithm} {!t.changed && "(unchanged)"}
                            </td>
                            <td className="py-2.5 pr-3">
                              {t.riskBefore} → {t.riskAfter}
                            </td>
                            <td className="py-2.5">{t.estimatedEffortDays}d</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: Migration Patch Assist (Honest Engine Provenance) */}
      {activeTab === "ai-assist" && (
        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
          <form
            onSubmit={handleRunAiAssist}
            className="rounded-xl border border-night-edge bg-night/80 p-5 space-y-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-white">Code-Level PQC Migration Assist</h2>
                <p className="text-[11px] text-night-ink-soft">
                  Engine: Deterministic Pattern-AST (<code className="font-mono">qtrust-pattern-ast-v1</code>) — not live CodeBERTa inference.
                </p>
              </div>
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
              className="w-full rounded-lg bg-quantum py-2.5 text-sm font-semibold text-night hover:bg-quantum-soft disabled:opacity-50"
            >
              {busy ? "Generating deterministic PQC migration patch..." : "Generate PQC Migration Diff"}
            </button>
            {aiOperatorEndpoint ? (
              <OperatorAccessInline
                endpoint={aiOperatorEndpoint}
                onSaved={() => void runAiAssist()}
              />
            ) : null}
          </form>

          <div className="rounded-xl border border-night-edge bg-night/80 p-5">
            <h2 className="text-base font-semibold text-white">Recommended PQC Refactor</h2>
            {!aiResult ? (
              <p className="mt-4 text-sm text-night-ink-soft">
                Paste a cryptographic snippet and run analysis to generate a deterministic NIST
                FIPS 203/204/205 migration patch, verification checklist, and rollback plan.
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

      {/* TAB 5: Team, RBAC & Scoped API Keys */}
      {activeTab === "team" && (
        <div className="mt-6 space-y-6">
          {teamAccessDenied ? (
            <div className="rounded-xl border border-night-edge bg-night/80 p-6 text-sm text-night-ink-soft">
              Member management and tenant API keys require the <strong>Owner</strong> or{" "}
              <strong>Administrator</strong> role. Your current role is <strong>{user.role}</strong>.
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
              {/* Members & RBAC */}
              <div className="rounded-xl border border-night-edge bg-night/80 p-5 space-y-4">
                <h2 className="text-base font-semibold text-white">
                  Organization Members & RBAC ({members.length})
                </h2>

                <form onSubmit={handleInviteMember} className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <input
                    aria-label="Member full name"
                    value={inviteName}
                    onChange={(e) => setInviteName(e.target.value)}
                    placeholder="Full name"
                    required
                    className="rounded-lg border border-night-edge bg-night-raised px-3 py-2 text-xs text-white"
                  />
                  <input
                    aria-label="Member email"
                    type="email"
                    value={inviteEmail}
                    onChange={(e) => setInviteEmail(e.target.value)}
                    placeholder="member@company.com"
                    required
                    className="rounded-lg border border-night-edge bg-night-raised px-3 py-2 text-xs text-white"
                  />
                  <input
                    aria-label="Member initial password"
                    type="password"
                    value={invitePassword}
                    onChange={(e) => setInvitePassword(e.target.value)}
                    minLength={8}
                    required
                    className="rounded-lg border border-night-edge bg-night-raised px-3 py-2 text-xs text-white"
                  />
                  <select
                    aria-label="Member role"
                    value={inviteRole}
                    onChange={(e) => setInviteRole(e.target.value as EnterpriseRole)}
                    className="rounded-lg border border-night-edge bg-night-raised px-3 py-2 text-xs text-white"
                  >
                    {ALL_ROLES.filter((r) => user.role === "owner" || r.value !== "owner").map((r) => (
                      <option key={r.value} value={r.value}>
                        {r.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="submit"
                    disabled={busy}
                    className="sm:col-span-2 rounded-lg bg-quantum py-2 text-xs font-semibold text-night hover:bg-quantum-soft disabled:opacity-50"
                  >
                    Add Organization Member
                  </button>
                </form>

                <div className="overflow-x-auto" tabIndex={0}>
                  <table className="w-full text-left text-xs">
                    <caption className="sr-only">Organization members and assigned roles</caption>
                    <thead className="border-b border-night-edge uppercase text-night-ink-soft">
                      <tr>
                        <th scope="col" className="py-2 pr-3">Member</th>
                        <th scope="col" className="py-2 pr-3">Role</th>
                        <th scope="col" className="py-2">Access</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-night-edge/80">
                      {members.map((m) => (
                        <tr key={m.membershipId}>
                          <td className="py-2.5 pr-3">
                            <p className="font-medium text-white">{m.fullName}</p>
                            <p className="text-night-ink-soft">{m.email}</p>
                          </td>
                          <td className="py-2.5 pr-3">
                            <select
                              aria-label={`Role for ${m.email}`}
                              value={m.role}
                              disabled={busy || (m.role === "owner" && user.role !== "owner")}
                              onChange={(e) =>
                                void handleChangeMemberRole(
                                  m.membershipId,
                                  e.target.value as EnterpriseRole,
                                )
                              }
                              className="rounded border border-night-edge bg-night-raised px-2 py-1 text-xs text-white"
                            >
                              {ALL_ROLES.map((r) => (
                                <option key={r.value} value={r.value}>
                                  {r.label}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-2.5">
                            <button
                              type="button"
                              disabled={busy || m.userId === user.id}
                              onClick={() => void handleRemoveMember(m.membershipId, m.email)}
                              className="rounded border border-night-danger/40 px-2 py-1 text-xs text-night-danger hover:bg-night-danger/10 disabled:opacity-40"
                            >
                              Revoke
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Scoped Tenant API Keys */}
              <div className="rounded-xl border border-night-edge bg-night/80 p-5 space-y-4">
                <h2 className="text-base font-semibold text-white">
                  Scoped Tenant API Keys ({apiKeys.length})
                </h2>

                <form onSubmit={handleCreateApiKey} className="flex gap-2">
                  <input
                    aria-label="API key name"
                    value={newKeyName}
                    onChange={(e) => setNewKeyName(e.target.value)}
                    placeholder="e.g. GitHub Actions CI Scanner"
                    required
                    className="flex-1 rounded-lg border border-night-edge bg-night-raised px-3 py-2 text-xs text-white"
                  />
                  <button
                    type="submit"
                    disabled={busy}
                    className="rounded-lg bg-quantum px-4 py-2 text-xs font-semibold text-night hover:bg-quantum-soft disabled:opacity-50"
                  >
                    Create Key
                  </button>
                </form>

                {revealedKey && (
                  <div role="alert" className="rounded-lg border border-night-warning/40 bg-night-warning-surface/20 p-3 text-xs">
                    <p className="font-semibold text-night-warning">
                      Copy this key now — it will not be shown again:
                    </p>
                    <p className="mt-1 break-all font-mono text-white">{revealedKey}</p>
                  </div>
                )}

                <div className="space-y-2">
                  {apiKeys.length === 0 ? (
                    <p className="text-xs text-night-ink-soft">No tenant API keys issued yet.</p>
                  ) : (
                    apiKeys.map((k) => (
                      <div
                        key={k.id}
                        className="flex items-center justify-between rounded-lg border border-night-edge bg-night-raised/70 px-3 py-2.5 text-xs"
                      >
                        <div>
                          <p className="font-medium text-white">{k.name}</p>
                          <p className="font-mono text-night-ink-soft">
                            {k.keyPrefix}… · {k.scopes.join(", ")}
                          </p>
                        </div>
                        {k.revokedAt ? (
                          <span className="rounded-full bg-night-danger/20 px-2 py-0.5 text-night-danger">
                            Revoked
                          </span>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleRevokeApiKey(k.id)}
                            className="rounded border border-night-danger/40 px-2.5 py-1 text-night-danger hover:bg-night-danger/10"
                          >
                            Revoke
                          </button>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 6: KMS & Security Monitoring */}
      {activeTab === "kms" && (
        <div className="mt-6 grid grid-cols-1 gap-6 lg:grid-cols-2">
          <div className="rounded-xl border border-night-edge bg-night/80 p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-white">
                  Per-Tenant Hybrid PQC KMS
                </h2>
                <p className="text-xs text-night-ink-soft">
                  Provider: <span className="font-mono">{kmsProvider}</span> · Scheme: Ed25519 + ML-DSA-65 (FIPS 204)
                </p>
              </div>
              {user.role === "owner" && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleKmsRotate()}
                  className="rounded-lg border border-quantum/40 bg-quantum/10 px-3 py-1.5 text-xs font-semibold text-quantum-soft hover:bg-quantum/20 disabled:opacity-50"
                >
                  Rotate Key
                </button>
              )}
            </div>

            {kmsAccessDenied ? (
              <p className="text-xs text-night-ink-soft">
                KMS signing requires Owner, Administrator, or Security Engineer permissions.
              </p>
            ) : (
              <>
                <div className="space-y-2">
                  {kmsKeys.map((k) => (
                    <div
                      key={k.keyId}
                      className="flex items-center justify-between rounded-lg border border-night-edge bg-night-raised/70 px-3 py-2 text-xs"
                    >
                      <span className="font-mono text-white">{k.keyId}</span>
                      <span className="rounded-full bg-quantum/20 px-2 py-0.5 uppercase text-quantum-soft">
                        v{k.version} · {k.status}
                      </span>
                    </div>
                  ))}
                </div>

                <form onSubmit={handleKmsSign} className="space-y-3 border-t border-night-edge pt-4">
                  <label htmlFor="kms-payload" className="block text-xs font-medium text-night-ink-soft">
                    Sign Attestation or Manifest Digest (Hybrid Ed25519 + ML-DSA-65)
                  </label>
                  <input
                    id="kms-payload"
                    value={kmsPayload}
                    onChange={(e) => setKmsPayload(e.target.value)}
                    required
                    className="w-full rounded-lg border border-night-edge bg-night-raised px-3 py-2 font-mono text-xs text-white"
                  />
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={busy}
                      className="flex-1 rounded-lg bg-quantum py-2 text-xs font-semibold text-night hover:bg-quantum-soft disabled:opacity-50"
                    >
                      Sign with Hybrid KMS
                    </button>
                    {kmsSignature && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleKmsVerify()}
                        className="rounded-lg border border-night-success/40 bg-night-success/10 px-4 py-2 text-xs font-semibold text-night-success hover:bg-night-success/20"
                      >
                        Verify Signature
                      </button>
                    )}
                  </div>
                </form>

                {kmsSignature && (
                  <div className="rounded-lg border border-night-edge bg-night-raised/70 p-3 font-mono text-[11px] text-night-ink-soft space-y-1">
                    <p>Key: <span className="text-white">{kmsSignature.keyId}</span></p>
                    <p>SHA-256: {kmsSignature.payloadSha256.slice(0, 32)}…</p>
                    <p>Ed25519: {kmsSignature.ed25519SignatureHex.slice(0, 32)}…</p>
                    <p>ML-DSA-65: {kmsSignature.mlDsa65SignatureHex.slice(0, 32)}…</p>
                    {kmsVerifyResult && (
                      <p className={kmsVerifyResult.valid ? "text-night-success" : "text-night-danger"}>
                        Verification: {kmsVerifyResult.valid ? "VALID" : "INVALID"} (keyKnown={String(kmsVerifyResult.keyKnown)})
                      </p>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          <div className="rounded-xl border border-night-edge bg-night/80 p-5 space-y-4">
            <h2 className="text-base font-semibold text-white">Tenant Security Monitoring</h2>
            {!monitoring ? (
              <p className="text-xs text-night-ink-soft">
                Security monitoring requires audit read permissions.
              </p>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div className="rounded-lg border border-night-edge bg-night-raised/70 p-3">
                    <p className="text-night-ink-soft">Status</p>
                    <p className="mt-1 font-semibold uppercase text-night-success">{monitoring.status}</p>
                  </div>
                  <div className="rounded-lg border border-night-edge bg-night-raised/70 p-3">
                    <p className="text-night-ink-soft">Audit Chain</p>
                    <p className="mt-1 font-semibold text-white">
                      {monitoring.auditChainVerified ? "Verified" : "Alert"} ({monitoring.auditTotalEntries} entries)
                    </p>
                  </div>
                </div>
                <div>
                  <p className="text-xs font-semibold uppercase text-night-ink-soft">Recent Security Events</p>
                  {monitoring.recentEvents.length === 0 ? (
                    <p className="mt-2 text-xs text-night-ink-soft">No security alerts recorded.</p>
                  ) : (
                    <ul className="mt-2 space-y-2 text-xs">
                      {monitoring.recentEvents.map((ev) => (
                        <li
                          key={ev.id}
                          className="rounded-lg border border-night-edge bg-night-raised/70 px-3 py-2"
                        >
                          <span className="font-mono uppercase text-quantum-soft">{ev.category}</span>{" "}
                          — {ev.message}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 7: Tamper-Evident Audit Trail */}
      {activeTab === "audit" && (
        <div className="mt-6 rounded-xl border border-night-edge bg-night/80 p-5">
          {auditAccessDenied ? (
            <p className="text-sm text-night-ink-soft">
              Audit trail access requires the Analyst, Auditor, Security Engineer, Administrator, or Owner role.
            </p>
          ) : (
            <>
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
            </>
          )}
        </div>
      )}

      {/* TAB 8: Subscription & Quotas */}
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
