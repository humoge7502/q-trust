import { describe, expect, it, vi, beforeEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import { TrustLedgerView } from "@/components/trust-ledger.client";

describe("TrustLedgerView", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("renders live trust ledger stats, Base Sepolia registries, and evidence hash chain", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          chain: { id: 84532, name: "Base Sepolia", explorer_url: "https://sepolia.basescan.org" },
          contracts: {
            total_protocol_contracts: 11,
            app_wired_contracts: 8,
            configured_count: 8,
            registries: [
              { name: "assetRegistry", address: "0x98727508C2ca1dba85DbB10A1b1DBAc255c232BC", configured: true },
            ],
          },
          issuer: {
            schema: "qtrust.certification.v1",
            issuer: "did:key:z6MkTestIssuer",
            verification_method: "did:key:z6MkTestIssuer#key-1",
            public_key_multibase: "z6MkTestIssuer",
            key_fingerprint: "ab".repeat(32),
            key_history: [
              {
                issuer: "did:key:z6MkTestIssuer",
                key_fingerprint: "ab".repeat(32),
                valid_from: "2026-10-24T00:00:00.000Z",
                valid_until: null,
                status: "active",
              },
            ],
          },
          policies: [],
          evidence_chain: { mode: "jsonl", length: 1, valid: true, reason: null, latest_entries: [] },
          scan_stats: { totalScans: 4, totalFindings: 12, persistent: false },
          timestamp: "2026-12-10T00:00:00.000Z",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          mode: "jsonl",
          valid: true,
          reason: null,
          failedIndex: null,
          chainLength: 1,
          entries: [
            {
              version: "1.0",
              data: { scanTarget: "snippet:Bridge.sol", findingsCount: 2, timestamp: "2026-12-10T00:00:00.000Z" },
              integrityHash: "deadbeef".repeat(8),
              previousHash: "0".repeat(64),
              chainIndex: 0,
            },
          ],
          timestamp: "2026-12-10T00:00:00.000Z",
        }),
      });

    vi.stubGlobal("fetch", fetchMock);
    render(<TrustLedgerView />);

    await waitFor(() => expect(screen.getByText("snippet:Bridge.sol")).toBeInTheDocument());
    expect(screen.getByText("intact")).toBeInTheDocument();
    expect(screen.getAllByText("did:key:z6MkTestIssuer").length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText("assetRegistry")).toBeInTheDocument();
  });
});
