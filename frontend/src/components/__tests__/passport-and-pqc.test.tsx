import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QuantumPassportView } from "@/components/quantum-passport.client";
import { PqcLabView } from "@/components/pqc-lab.client";
import { TxVerifier } from "@/components/tx-verifier.client";

describe("DeFy'27 Quantum Passport, PQC Lab, and Tx Verifier UI", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("renders QuantumPassportView with separated candidate vs verified buckets", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        passport_version: "1.0",
        project_name: "DeFy Reference Protocol",
        org_did: null,
        source: "cbom-scan",
        generated_at: "2026-12-11T00:00:00.000Z",
        readiness_score: 57,
        score_label: "Observed readiness ratio",
        metrics: {
          discovered_assets: 7,
          assets_requiring_review: 3,
          pqc_migration_candidates: 3,
          verified_migration_attestations: 2,
          pqc_ready_discovered: 2,
        },
        cbom_evidence_hash: "0x" + "ab".repeat(32),
        onchain_status: {
          chain_id: 84532,
          chain_name: "Base Sepolia",
          latest_audit_result: null,
          accredited_trust_anchor: null,
          revocation_root: null,
          verifiable: false,
        },
        construct_validity_note: "Candidates never count as completed.",
        trust_assumptions: ["Private CBOM stays off-chain."],
        verify_cli_command: "qtrust passport verify",
        assets_preview: [
          { asset_id: "bridge-ecdsa-signer", algorithm: "ECDSA-secp256k1", status: "migration_candidate" },
          { asset_id: "oracle-ml-dsa-envelope", algorithm: "ML-DSA-65", status: "verified_migration" },
        ],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<QuantumPassportView />);
    await waitFor(() => expect(screen.getByText("DeFy Reference Protocol")).toBeInTheDocument());
    expect(screen.getByText("57")).toBeInTheDocument();
    expect(screen.getByText("Verified migration")).toBeInTheDocument();
    expect(screen.getByText("Planned candidate (not complete)")).toBeInTheDocument();
  });

  it("renders PqcLabView benchmark table and proof verdict", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          message_bytes: 51,
          message_sha256: "0x" + "cd".repeat(32),
          generated_at: "2026-12-11T00:00:00.000Z",
          scope_boundary: "Application & attestation envelope scope.",
          results: [
            {
              algorithm: "Ed25519",
              primitive: "signature",
              standard: "RFC 8032",
              nist_category: null,
              quantum_safe: false,
              threat_note: "Shor broken",
              public_key_bytes: 32,
              secret_key_bytes: 32,
              artifact_bytes: 64,
              artifact_label: "signature",
              keygen_ms: 0.1,
              op_ms: 0.2,
              verify_ms: 0.3,
              verified: true,
            },
            {
              algorithm: "ML-DSA-65",
              primitive: "signature",
              standard: "NIST FIPS 204",
              nist_category: 3,
              quantum_safe: true,
              threat_note: "Lattice",
              public_key_bytes: 1952,
              secret_key_bytes: 4032,
              artifact_bytes: 3309,
              artifact_label: "signature",
              keygen_ms: 1.1,
              op_ms: 2.2,
              verify_ms: 1.5,
              verified: true,
            },
          ],
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          algorithm: "ML-DSA-65",
          primitive: "signature",
          standard: "NIST FIPS 204 (Category 3)",
          quantum_safe: true,
          message: "hello",
          message_sha256: "0x" + "ef".repeat(32),
          public_key_bytes: 1952,
          artifact_bytes: 3309,
          public_key_preview: "0x1234",
          artifact_preview: "0x5678",
          authentic_verified: true,
          tampered_verified: false,
          shared_secret_sha256: null,
          timings_ms: { keygen: 1.1, execute: 2.1, verify: 1.3 },
          evidence_hash: "0x" + "11".repeat(32),
          scope_boundary: "Application envelope scope.",
        }),
      });
    vi.stubGlobal("fetch", fetchMock);

    render(<PqcLabView />);
    await waitFor(() => expect(screen.getByText("Authentic: PASS")).toBeInTheDocument());
    expect(screen.getByText("Tampered: REJECTED")).toBeInTheDocument();
    expect(screen.getByText("NIST FIPS 204")).toBeInTheDocument();
  });

  it("validates transaction hashes and renders decoded Base Sepolia events in TxVerifier", async () => {
    const validHash = "0x" + "a".repeat(64);
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        tx_hash: validHash,
        found: true,
        chain_id: 84532,
        chain_name: "Base Sepolia",
        block_number: 18421000,
        timestamp: 1765400000,
        status: "success",
        from: "0x1111111111111111111111111111111111111111",
        to: "0x98727508C2ca1dba85DbB10A1b1DBAc255c232BC",
        matched_contract: "AssetRegistry",
        gas_used: "82100",
        explorer_url: `https://sepolia.basescan.org/tx/${validHash}`,
        decoded_events: [
          {
            contract: "AssetRegistry",
            address: "0x98727508C2ca1dba85DbB10A1b1DBAc255c232BC",
            event_name: "AssetRegistered",
            args: { assetId: validHash },
          },
        ],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<TxVerifier />);
    const input = screen.getByLabelText(/Base Sepolia Transaction Hash/i);
    fireEvent.change(input, { target: { value: validHash } });
    fireEvent.click(screen.getByRole("button", { name: "Verify Tx Hash" }));

    await waitFor(() => expect(screen.getByText(/Block #18421000/)).toBeInTheDocument());
    expect(screen.getByText(/AssetRegistry · AssetRegistered/)).toBeInTheDocument();
  });
});
