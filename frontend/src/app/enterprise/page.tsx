import type { Metadata } from "next";
import { EnterpriseDashboard } from "@/components/enterprise-dashboard.client";

export const metadata: Metadata = {
  title: "Enterprise PQC Command Center",
  description:
    "Multi-tenant post-quantum cybersecurity SaaS workspace: project management, readiness scorecards, AI migration assistance, tamper-evident audit trails, and subscription management.",
};

export default function EnterprisePage() {
  return (
    <main className="flex-1 bg-slate-950">
      <EnterpriseDashboard />
    </main>
  );
}
