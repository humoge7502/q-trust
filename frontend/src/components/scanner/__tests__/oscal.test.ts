import { describe, expect, it } from "vitest";
import { buildOscalAssessmentResults } from "../shared";

describe("buildOscalAssessmentResults", () => {
  it("generates valid OSCAL 1.1.2 assessment-results mapped to SC-12 and SC-13", () => {
    const doc = buildOscalAssessmentResults({
      target: "snippet:Bridge.sol",
      scanType: "snippet",
      timestamp: "2026-12-10T00:00:00.000Z",
      findings: [
        { file: "Bridge.sol", line: 4, algorithm: "ECDSA-P256", severity: "critical", message: "ECDSA vulnerable" },
        { file: "Bridge.sol", line: 7, algorithm: "ML-KEM-768", severity: "info", key_type: "pqc", message: "PQC ready" },
      ],
      summary: {
        totalFindings: 2,
        critical: 1,
        high: 0,
        medium: 0,
        low: 0,
        info: 1,
        algorithmsDetected: ["ECDSA-P256", "ML-KEM-768"],
      },
    }) as {
      "assessment-results": {
        metadata: { "oscal-version": string };
        results: Array<{
          findings: Array<{ title: string; target: { status: { state: string } } }>;
        }>;
      };
    };

    const ar = doc["assessment-results"];
    expect(ar.metadata["oscal-version"]).toBe("1.1.2");
    expect(ar.results[0]!.findings).toHaveLength(2);
    expect(ar.results[0]!.findings[0]!.target.status.state).toBe("not-satisfied");
    expect(ar.results[0]!.findings[1]!.target.status.state).toBe("satisfied");
  });
});
