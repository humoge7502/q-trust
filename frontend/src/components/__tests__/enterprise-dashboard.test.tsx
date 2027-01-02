import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { EnterpriseDashboard } from "@/components/enterprise-dashboard.client";
import { clearOperatorSession } from "@/lib/operator-session";
import { setOperatorKey } from "@/lib/operator-key";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const AI_ASSIST_RESPONSE = {
  language: "typescript",
  detectedAlgorithm: "RSA-2048",
  targetAlgorithm: "ML-DSA-65",
  targetLibrary: "@noble/post-quantum",
  beforeSnippet: "crypto.sign('RSA-SHA256', data, key)",
  afterSnippet: "ml_dsa65.sign(key, data)",
  unifiedDiff: "- RSA\n+ ML-DSA-65",
  installCommand: "npm install @noble/post-quantum",
  verificationChecklist: ["Run the signature conformance tests."],
  rollbackPlan: "Restore the previous signer behind a feature flag.",
};

describe("EnterpriseDashboard", () => {
  afterEach(() => {
    clearOperatorSession();
    setOperatorKey(null);
    window.sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function stubEnterpriseApi(
    options: {
      multiOrgLogin?: boolean;
      inviteDelivery?: { delivered: boolean; providerConfigured: boolean };
    } = {},
  ) {
    const calls: Array<{ url: string; method: string; body?: unknown }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      const method = (init?.method ?? "GET").toUpperCase();
      let parsedBody: unknown = undefined;
      if (typeof init?.body === "string") {
        try {
          parsedBody = JSON.parse(init.body);
        } catch {
          parsedBody = init.body;
        }
      }
      calls.push({ url, method, body: parsedBody });

      if (url === "/api/v1/billing/onboard" && method === "POST") {
        return jsonResponse({
          accessToken: "jwt-test-token",
          refreshToken: "refresh-test-token",
        }, 201);
      }
      if (url === "/api/v1/enterprise/auth/login" && method === "POST") {
        if (options.multiOrgLogin) {
          const loginBody = (parsedBody ?? {}) as { orgId?: string };
          if (!loginBody.orgId) {
            return jsonResponse(
              {
                error: "Select an organization to continue",
                code: "organization_selection_required",
                organizations: [
                  { id: "org-1", name: "Acme Financial Security", role: "owner" },
                  { id: "org-2", name: "Beta Residual Risk", role: "viewer" },
                ],
              },
              409,
            );
          }
          if (loginBody.orgId !== "org-2") {
            return jsonResponse(
              { error: "You do not have access to the selected organization", code: "organization_access_denied" },
              403,
            );
          }
        }
        return jsonResponse({
          accessToken: "jwt-test-token",
          refreshToken: "refresh-test-token",
        });
      }
      if (url === "/api/v1/enterprise/auth/me") {
        return jsonResponse({
          user: { id: "u-1", email: "alex@acmefin.example", fullName: "Alex Rivera", role: "owner" },
          organization: { id: "org-1", name: "Acme Financial Security", slug: "acme-fin", planTier: "free" },
        });
      }
      if (url === "/api/v1/enterprise/projects") {
        return jsonResponse({
          projects: [
            {
              id: "proj-1",
              name: "Core Payment & Auth Platform",
              description: "",
              environment: "production",
              crqcHorizonYears: 8,
              assetCount: 1,
              readinessScore: 35,
              grade: "F",
            },
          ],
        });
      }
      if (url === "/api/v1/enterprise/projects/proj-1/assets") {
        return jsonResponse({
          assets: [
            {
              id: "asset-1",
              name: "Edge TLS Ingress",
              algorithm: "RSA-2048",
              keySize: 2048,
              criticality: "Critical",
              location: "edge/tls.conf",
              internetFacing: true,
              dataShelfLifeYears: 10,
              migrationStatus: "discovered",
            },
          ],
        });
      }
      if (url === "/api/v1/enterprise/projects/proj-1/scorecard") {
        return jsonResponse({
          migrationProgressPct: 0,
          scorecard: {
            status: "evaluated",
            disclaimer: "Heuristic readiness mapping.",
            readinessScore: 35,
            grade: "F",
            hndlExposureIndex: 82,
            totalAssets: 1,
            quantumReadyAssets: 0,
            quantumVulnerableAssets: 1,
            brokenClassicalAssets: 0,
            estimatedTotalEffortDays: 8,
            compliance: [
              { framework: "NIST_IR_8547", status: "non_compliant", passingAssets: 0, failingAssets: 1, deadlineYear: 2035 },
            ],
            waves: { wave1Immediate: [], wave2Hybrid: [], wave3FullPqc: [] },
            riskItems: [],
          },
        });
      }
      if (url.startsWith("/api/v1/enterprise/audit-logs")) {
        return jsonResponse({
          chainVerified: true,
          entries: [
            {
              id: "aud-1",
              actorEmail: "alex@acmefin.example",
              action: "org.created",
              resourceType: "organization",
              resourceId: "org-1",
              entryHash: "abcdef0123456789abcdef0123456789",
              createdAt: "2026-12-24T00:00:00.000Z",
            },
          ],
        });
      }
      if (url === "/api/v1/billing/subscription") {
        return jsonResponse({
          subscription: { planTier: "free", status: "active", billingCycle: "monthly", currentPeriodEnd: "2027-01-24T00:00:00.000Z" },
          plan: { name: "Developer Free", monthlyPriceUsd: 0, features: [], purchasable: true, purchaseNote: "Free" },
          catalog: {
            free: { tier: "free", name: "Developer Free", monthlyPriceUsd: 0, annualPriceUsd: 0, features: [], purchasable: true, purchaseNote: "Free" },
            pro: { tier: "pro", name: "Security Pro", monthlyPriceUsd: 299, annualPriceUsd: 2990, features: [], purchasable: false, purchaseNote: "Indicative" },
            enterprise: { tier: "enterprise", name: "Enterprise PQC", monthlyPriceUsd: 1499, annualPriceUsd: 14990, features: [], purchasable: false, purchaseNote: "Indicative" },
          },
          providerConfigured: false,
          pricingApproved: false,
          usage: { scans: { used: 0, limit: 25, remaining: 25 } },
        });
      }
      if (url === "/api/v1/enterprise/org/members" && method === "GET") {
        return jsonResponse({
          members: [
            {
              membershipId: "mem-1",
              userId: "u-1",
              email: "alex@acmefin.example",
              fullName: "Alex Rivera",
              role: "owner",
              joinedAt: "2026-12-24T00:00:00.000Z",
            },
          ],
        });
      }
      if (url === "/api/v1/enterprise/org/members" && method === "POST") {
        const inviteBody = (parsedBody ?? {}) as { email?: string; fullName?: string; role?: string };
        return jsonResponse(
          {
            invited: true,
            email: inviteBody.email,
            fullName: inviteBody.fullName,
            role: inviteBody.role,
            delivered: options.inviteDelivery?.delivered ?? true,
            providerConfigured: options.inviteDelivery?.providerConfigured ?? true,
          },
          202,
        );
      }
      if (url === "/api/v1/enterprise/api-keys") {
        return jsonResponse({ apiKeys: [] });
      }
      if (url === "/api/v1/enterprise/kms/status") {
        return jsonResponse({
          provider: "local-envelope-hybrid-pqc",
          keys: [{ keyId: "kms-v1", version: 1, status: "active", scheme: "Hybrid-Ed25519-MLDSA65", createdAt: "2026-12-24T00:00:00.000Z" }],
        });
      }
      if (url === "/api/v1/enterprise/security/monitoring") {
        return jsonResponse({
          status: "healthy",
          tenantIsolation: "enforced",
          rbacEnabled: true,
          auditChainVerified: true,
          auditTotalEntries: 1,
          activeKmsKeyId: "kms-v1",
          kmsScheme: "AES-256-GCM + Hybrid-Ed25519-MLDSA65",
          recentEvents: [],
          checkedAt: "2026-12-24T00:00:00.000Z",
        });
      }
      if (url === "/api/v1/enterprise/projects/proj-1/simulate" && method === "POST") {
        return jsonResponse({
          simulation: {
            mode: "simulated_projection",
            mutatesLiveState: false,
            disclaimer: "Simulated projection only.",
            profile: {
              id: "hybrid_ml_kem_768",
              label: "Hybrid TLS 1.3 + FIPS 203/204",
              description: "Hybrid transition",
              targetKem: "X25519MLKEM768",
              targetSignature: "ML-DSA-65",
              targetSymmetric: "AES-256-GCM",
              targetHash: "SHA-256",
              compatibilityRisk: "low",
            },
            crqcHorizonYears: 8,
            assumptions: ["CRQC horizon 8 years"],
            baseline: { readinessScore: 35, grade: "F", hndlExposureIndex: 82, totalAssets: 1, quantumReadyAssets: 0, quantumVulnerableAssets: 1, brokenClassicalAssets: 0, moscaBreaches: 1 },
            projected: { readinessScore: 95, grade: "A+", hndlExposureIndex: 0, totalAssets: 1, quantumReadyAssets: 1, quantumVulnerableAssets: 0, brokenClassicalAssets: 0, moscaBreaches: 0 },
            delta: { readinessScoreGain: 60, hndlExposureReduction: 82, assetsMigratedCount: 1, moscaBreachesResolved: 1, estimatedEffortDays: 8 },
            operationalImpact: {
              handshakeOverheadBytes: 2272,
              signatureOverheadBytes: 3293,
              compatibilityRisk: "low",
              rollbackStrategy: "Feature-flag TLS group fallback",
              prerequisites: ["OpenSSL 3.5+"],
            },
            assetTransitions: [
              {
                assetId: "asset-1",
                name: "Edge TLS Ingress",
                location: "edge/tls.conf",
                beforeAlgorithm: "RSA-2048",
                afterAlgorithm: "X25519MLKEM768",
                changed: true,
                wave: 1,
                riskBefore: 90,
                riskAfter: 5,
                estimatedEffortDays: 8,
              },
            ],
            simulatedAt: "2026-12-24T00:00:00.000Z",
          },
        });
      }
      if (url === "/api/v1/enterprise/auth/logout" && method === "POST") {
        return jsonResponse({ revoked: true, refreshRevoked: true });
      }
      if (url === "/api/v1/auth/session" && method === "POST") {
        return jsonResponse(
          {
            sessionToken: ["qt81", "enterprise", "session", "token"].join("-"),
            expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
          },
          200,
        );
      }
      if (url === "/api/v1/ai/migrate/assist" && method === "POST") {
        const headers = new Headers(init?.headers);
        if (!headers.get("x-qtrust-session")) {
          return jsonResponse(
            { code: "operator_key_required", error: "operator access required" },
            403,
          );
        }
        return jsonResponse(AI_ASSIST_RESPONSE, 200);
      }
      return jsonResponse({ error: `Unhandled ${method} ${url}` }, 404);
    });

    vi.stubGlobal("fetch", fetchMock);
    return { calls, fetchMock };
  }

  it("onboards, runs What-If simulator without claiming live mutation, shows honest deterministic assist, and revokes session on logout", async () => {
    const { calls } = stubEnterpriseApi();
    render(<EnterpriseDashboard />);

    fireEvent.click(screen.getByRole("button", { name: "Create Enterprise Workspace" }));

    await waitFor(() => {
      expect(screen.getByText("Acme Financial Security")).toBeInTheDocument();
    });

    // Switch to What-If Simulator tab and run simulation
    fireEvent.click(screen.getByRole("tab", { name: "What-If Simulator" }));
    fireEvent.click(screen.getByRole("button", { name: "Run Deterministic Simulation" }));

    await waitFor(() => {
      expect(screen.getByText(/SIMULATED PROJECTION:/)).toBeInTheDocument();
    });
    expect(screen.getByText(/\+60 pts/)).toBeInTheDocument();

    // Verify Migration Patch Assist states deterministic engine honestly
    fireEvent.click(screen.getByRole("tab", { name: "Migration Patch Assist" }));
    expect(screen.getByText(/qtrust-pattern-ast-v1/)).toBeInTheDocument();
    expect(screen.getByText(/not live CodeBERTa inference/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Generate PQC Migration Diff" }));
    await waitFor(() =>
      expect(screen.getByText("Operator access required")).toBeInTheDocument(),
    );
    fireEvent.change(screen.getByLabelText("Q-Trust API key"), {
      target: { value: ["qt81", "enterprise", "operator", "key"].join("-") },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));
    await waitFor(() =>
      expect(screen.getByText("Detected: RSA-2048")).toBeInTheDocument(),
    );

    // Verify Team & KMS tabs render live backend data
    fireEvent.click(screen.getByRole("tab", { name: "Team, RBAC & API Keys" }));
    expect(screen.getByText(/Organization Members & RBAC \(1\)/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "KMS & Security" }));
    expect(screen.getByText("kms-v1")).toBeInTheDocument();

    // Sign out must call server-side revocation endpoint
    fireEvent.click(screen.getByRole("button", { name: "Sign Out" }));
    await waitFor(() => {
      expect(calls.some((c) => c.url === "/api/v1/enterprise/auth/logout" && c.method === "POST")).toBe(true);
    });
    expect(screen.getByRole("button", { name: "Create Enterprise Workspace" })).toBeInTheDocument();
  });

  it("retains organization choices from a 409 login response and retries with orgId", async () => {
    const { calls } = stubEnterpriseApi({ multiOrgLogin: true });
    render(<EnterpriseDashboard />);

    fireEvent.click(screen.getByRole("button", { name: "Sign In" }));
    fireEvent.change(screen.getByLabelText("Work Email"), {
      target: { value: "multi@acmefin.example" },
    });
    fireEvent.change(screen.getByLabelText("Password"), {
      target: { value: "StrongPassword2026!" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Sign In to Workspace" }));

    await waitFor(() => expect(screen.getByLabelText("Organization")).toBeInTheDocument());
    expect(screen.getByRole("alert")).toHaveTextContent("Select an organization to continue");

    fireEvent.change(screen.getByLabelText("Organization"), { target: { value: "org-2" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign In to Workspace" }));

    await waitFor(() => {
      expect(screen.getByText("Acme Financial Security")).toBeInTheDocument();
    });
    const loginCalls = calls.filter(
      (call) => call.url === "/api/v1/enterprise/auth/login" && call.method === "POST",
    );
    expect(loginCalls).toHaveLength(2);
    expect(loginCalls[0]?.body).toMatchObject({ email: "multi@acmefin.example" });
    expect((loginCalls[0]?.body as { orgId?: string }).orgId).toBeUndefined();
    expect((loginCalls[1]?.body as { orgId?: string }).orgId).toBe("org-2");
  });

  it("warns when an invitation was recorded without email delivery", async () => {
    stubEnterpriseApi({ inviteDelivery: { delivered: false, providerConfigured: false } });
    render(<EnterpriseDashboard />);

    fireEvent.click(screen.getByRole("button", { name: "Create Enterprise Workspace" }));
    await waitFor(() => {
      expect(screen.getByText("Acme Financial Security")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("tab", { name: "Team, RBAC & API Keys" }));
    fireEvent.change(screen.getByLabelText("Member full name"), {
      target: { value: "New Analyst" },
    });
    fireEvent.change(screen.getByLabelText("Member email"), {
      target: { value: "new.analyst@acmefin.example" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Add Organization Member" }));

    await waitFor(() => {
      expect(screen.getByRole("status")).toHaveTextContent(
        /email delivery is not configured/i,
      );
    });
    expect(screen.queryByText(/Invited member with role/)).toBeNull();
  });
});
