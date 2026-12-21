import { test, expect } from "@playwright/test";
import { auditPage, seriousViolations } from "./axe-audit";

/**
 * Accessibility gate for the enterprise SaaS workspace (`/enterprise`).
 *
 * Audits both the unauthenticated onboarding view and the populated workspace
 * with every tab driven by deterministic backend fixtures (no backend needed).
 * Anti-vacuity: each populated tab asserts its fixture content rendered before
 * axe runs, mirroring `a11y-app.spec.ts`.
 */
test.use({ contextOptions: { reducedMotion: "reduce" } });

const ORG = { id: "org-1", name: "Acme Financial", slug: "acme-financial", planTier: "pro" };
const USER = {
  id: "user-1",
  email: "alex@acmefin.example",
  fullName: "Alex Rivera",
  role: "owner",
};
const PROJECT = {
  id: "proj-1",
  name: "Payments Platform",
  description: "Core payments services",
  environment: "production",
  crqcHorizonYears: 8,
  assetCount: 1,
  readinessScore: 68,
  grade: "C",
};
const ASSET = {
  id: "asset-1",
  name: "TLS Ingress Certificate",
  algorithm: "RSA-2048",
  keySize: 2048,
  criticality: "High",
  location: "k8s/ingress/tls",
  internetFacing: true,
  dataShelfLifeYears: 10,
  migrationStatus: "discovered",
};
const RISK_ITEM = {
  assetId: "asset-1",
  name: "TLS Ingress Certificate",
  algorithm: "RSA-2048",
  riskScore: 88,
  hndlUrgency: "critical",
  moscaBreach: true,
  wave: 1,
  estimatedEffortDays: 5,
  recommendedAction: "Migrate to hybrid ML-KEM-768 + ML-DSA-65",
  identified: {
    canonicalName: "RSA-2048",
    quantumCategory: "quantum-vulnerable",
    recommendedTarget: "ML-DSA-65",
  },
};
const SCORECARD = {
  migrationProgressPct: 0,
  scorecard: {
    readinessScore: 68,
    grade: "C",
    hndlExposureIndex: 71,
    totalAssets: 1,
    quantumReadyAssets: 0,
    quantumVulnerableAssets: 1,
    brokenClassicalAssets: 0,
    estimatedTotalEffortDays: 5,
    compliance: [
      { framework: "NIST IR 8547", status: "at_risk", passingAssets: 0, failingAssets: 1, deadlineYear: 2030 },
      { framework: "CNSA 2.0", status: "non_compliant", passingAssets: 0, failingAssets: 1, deadlineYear: 2033 },
    ],
    waves: {
      wave1Immediate: [RISK_ITEM],
      wave2Hybrid: [RISK_ITEM],
      wave3FullPqc: [],
    },
    riskItems: [RISK_ITEM],
  },
};
const AUDIT_ENTRIES = [
  {
    id: "audit-1",
    actorEmail: "alex@acmefin.example",
    action: "organization.onboarded",
    resourceType: "organization",
    resourceId: "org-1",
    entryHash: "a".repeat(64),
    createdAt: "2026-12-21T10:00:00.000Z",
  },
];
const SUBSCRIPTION = {
  subscription: {
    planTier: "pro",
    status: "active",
    billingCycle: "monthly",
    currentPeriodEnd: "2027-01-20T00:00:00.000Z",
  },
  plan: {
    name: "Security Pro",
    monthlyPriceUsd: 299,
    features: ["Dependency discovery", "CodeBERTa v4 classification"],
  },
  usage: {
    projects: { used: 1, limit: 25, remaining: 24 },
    assets: { used: 1, limit: 2500, remaining: 2499 },
    seats: { used: 1, limit: 15, remaining: 14 },
    scans: { used: 1, limit: 1000, remaining: 999 },
    ai_queries: { used: 0, limit: 2500, remaining: 2500 },
    reports: { used: 0, limit: 100, remaining: 100 },
  },
};

const MOCKS: Record<string, unknown> = {
  "/v1/enterprise/auth/me": { user: USER, organization: ORG },
  "/v1/enterprise/projects": { projects: [PROJECT] },
  "/v1/enterprise/audit-logs": { entries: AUDIT_ENTRIES, chainVerified: true, totalEntries: 1 },
  "/v1/billing/subscription": SUBSCRIPTION,
  "/v1/enterprise/projects/proj-1/assets": { assets: [ASSET] },
  "/v1/enterprise/projects/proj-1/scorecard": SCORECARD,
};

function mockBackend(page: import("@playwright/test").Page) {
  return page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/api/, "");
    if (Object.prototype.hasOwnProperty.call(MOCKS, path)) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(MOCKS[path]),
      });
      return;
    }
    await route.fulfill({ status: 404, contentType: "application/json", body: "{}" });
  });
}

test.describe("enterprise workspace a11y", () => {
  test("/enterprise onboarding view has no critical or serious violations", async ({ page }) => {
    await page.goto("/enterprise");
    await expect(page.getByRole("button", { name: "Create Enterprise Workspace" })).toBeVisible();
    const violations = await auditPage(page);
    expect(seriousViolations(violations)).toEqual([]);
  });

  test("/enterprise populated workspace tabs have no critical or serious violations", async ({ page }) => {
    await page.addInitScript(() => {
      window.sessionStorage.setItem("qtrust_enterprise_jwt", "e2e-mocked-tenant-token");
    });
    await mockBackend(page);
    await page.goto("/enterprise");

    await expect(page.getByRole("heading", { name: "Acme Financial" })).toBeVisible();
    await expect(page.locator("p", { hasText: /^68\/100$/ })).toBeVisible();
    let violations = await auditPage(page);
    expect(seriousViolations(violations), "overview tab").toEqual([]);

    await page.getByRole("tab", { name: "Projects & Asset Inventory" }).click();
    await expect(page.getByText("Tracked Cryptographic Assets (1)")).toBeVisible();
    await expect(page.getByText("TLS Ingress Certificate").first()).toBeVisible();
    violations = await auditPage(page);
    expect(seriousViolations(violations), "assets tab").toEqual([]);

    await page.getByRole("tab", { name: "AI Migration Assistant" }).click();
    await expect(page.getByRole("button", { name: /Generate PQC Migration Diff/ })).toBeVisible();
    violations = await auditPage(page);
    expect(seriousViolations(violations), "ai-assist tab").toEqual([]);

    await page.getByRole("tab", { name: "Tamper-Evident Audit Log" }).click();
    await expect(page.getByText("SHA-256 Hash Chain Verified")).toBeVisible();
    violations = await auditPage(page);
    expect(seriousViolations(violations), "audit tab").toEqual([]);

    await page.getByRole("tab", { name: "Subscription & Quotas" }).click();
    await expect(page.getByText("Monthly Quota Utilization")).toBeVisible();
    violations = await auditPage(page);
    expect(seriousViolations(violations), "billing tab").toEqual([]);
  });
});
