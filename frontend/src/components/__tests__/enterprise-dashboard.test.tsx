import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

import { EnterpriseDashboard } from "@/components/enterprise-dashboard.client";

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("EnterpriseDashboard", () => {
  afterEach(() => {
    window.sessionStorage.clear();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function stubEnterpriseApi() {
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
      if (url === "/api/v1/enterprise/org/members") {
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
});
