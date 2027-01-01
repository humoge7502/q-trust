import { describe, expect, it } from "vitest";
import Fastify from "fastify";
import { scanCodeSnippet } from "../src/services/snippet-scan.js";
import { planObjectiveEmbedded } from "../src/services/planner-embedded.js";
import {
  certificationIssuerIdentity,
  issueCertification,
  verifyCertificationBundle,
  type CertificationDeps,
} from "../src/services/certification.js";
import { registerReadRoutes } from "../src/routes/read.js";
import { registerScannerRoutes } from "../src/routes/scanner.js";


const FRESH = {
  source: "indexer" as const,
  observedHead: null,
  snapshotBlock: null,
  snapshotVerified: false,
  indexerReadiness: null,
};


describe("snippet scanner (POST /v1/scan/snippet)", () => {
  it("detects classical vulnerabilities and PQC primitives across Solidity and Python", () => {
    const code = [
      "contract Bridge {",
      "  function sig(bytes32 h, uint8 v, bytes32 r, bytes32 s) external pure returns (address) {",
      "    return ecrecover(h, v, r, s);",
      "  }",
      "  // legacy RSA-2048 key + target ML-KEM-768 encapsulation",
      "}",
    ].join("\n");

    const res = scanCodeSnippet({ code, filename: "Bridge.sol" });
    expect(res.language).toBe("solidity");
    expect(res.linesScanned).toBe(6);
    const algs = res.findings.map((f) => f.algorithm);
    expect(algs).toContain("ECDSA-P256");
    expect(algs).toContain("RSA-2048");
    expect(algs).toContain("ML-KEM-768");
    expect(res.detector.schema_version).toBe(1);
    expect(res.detector.engine_id).toBe("qtrust-pattern-ast-v1");
    expect(res.detector.engine_type).toBe("pattern");
    expect(res.detector.inference.ran).toBe(false);
    expect(res.detector.model).toBeNull();
    // Mission 3 P0: the regex engine must never claim ML lineage or another
    // model's metrics. Legacy fields are absent, not merely nulled.
    const detectorJson = JSON.stringify(res.detector);
    expect(detectorJson).not.toContain("KRISHNAPURI");
    expect(detectorJson).not.toContain("0.9205");
    expect("model_id" in res.detector).toBe(false);
    expect("clean_eval_f1" in res.detector).toBe(false);
    for (const finding of res.findings) {
      expect(finding.metadata.engine_id).toBe("qtrust-pattern-ast-v1");
      expect("detector_lineage" in finding.metadata).toBe(false);
      expect(JSON.stringify(finding.metadata)).not.toContain("KRISHNAPURI");
    }
  });

  it("never lets caller-supplied fields forge a model identity", async () => {
    const app = Fastify({ logger: false });
    await registerScannerRoutes(app);
    await app.ready();
    const forgedPayloads: Array<Record<string, unknown>> = [
      {
        code: "import hashlib; hashlib.md5(b'x')",
        filename: "a.py",
        detector: { model_id: "KRISHNAPURI/q-trust-crypto-detector", clean_eval_f1: 0.9205 },
      },
      {
        code: "import hashlib; hashlib.md5(b'x')",
        filename: "a.py",
        engine: "codebert",
        clean_eval_f1: 0.9205,
      },
    ];
    for (const payload of forgedPayloads) {
      const res = await app.inject({ method: "POST", url: "/v1/scan/snippet", payload });
      // Extra body fields are rejected or ignored — either way the response
      // identity is server-assigned and carries no model claim.
      expect([200, 400]).toContain(res.statusCode);
      if (res.statusCode === 200) {
        const body = res.json();
        expect(body.detector.engine_id).toBe("qtrust-pattern-ast-v1");
        expect(body.detector.model).toBeNull();
        expect(JSON.stringify(body.detector)).not.toContain("KRISHNAPURI");
      }
    }
    await app.close();
  });

  it("serves POST /v1/scan/snippet and GET /v1/evidence/ledger via Fastify", async () => {
    const app = Fastify({ logger: false });
    await registerScannerRoutes(app);
    await app.ready();

    const scanRes = await app.inject({
      method: "POST",
      url: "/v1/scan/snippet",
      payload: {
        filename: "tls.py",
        code: "key = rsa.generate_private_key(public_exponent=65537, key_size=2048)",
      },
    });
    expect(scanRes.statusCode).toBe(200);
    expect(scanRes.json().findings.length).toBeGreaterThanOrEqual(1);

    const ledgerRes = await app.inject({ method: "GET", url: "/v1/evidence/ledger" });
    expect(ledgerRes.statusCode).toBe(200);
    expect(ledgerRes.json().valid).toBe(true);
    expect(Array.isArray(ledgerRes.json().entries)).toBe(true);

    await app.close();
  });
});

describe("objective Pareto planner (POST /v1/plan/objective)", () => {
  it("computes exact DP optimal QRD, why-attribution, and Pareto frontier", async () => {
    const plan = await planObjectiveEmbedded({
      cbom: {
        assets: [
          { asset_id: "slow-low", algorithm: "AES-128", key_size: 128, criticality: "Low", pqc_ready: false },
          { asset_id: "fast-crit", algorithm: "RSA-2048", key_size: 2048, criticality: "Critical", pqc_ready: false },
          { asset_id: "med-high", algorithm: "ECDSA-P256", key_size: 256, criticality: "High", pqc_ready: false },
        ],
      },
      daily_rate: 1000,
    });

    expect(plan.solver).toBe("exact_subset_dp");
    expect(plan.sim_spec_version).toBe("qrd-sim/1.0");
    const plans = plan.plans as Array<{ strategy: string; total_qrd: number; schedule: Array<{ asset_id: string; why?: unknown }> }>;
    const optimal = plans.find((p) => p.strategy === "outcome_optimal")!;
    const doctrine = plans.find((p) => p.strategy === "doctrine_formula")!;
    expect(optimal.total_qrd).toBeLessThanOrEqual(doctrine.total_qrd);
    expect(optimal.schedule[0]!.why).toBeDefined();

    const pareto = plan.pareto_frontier as Array<{ parallel_tracks: number; makespan_days: number; total_qrd: number }>;
    expect(pareto.length).toBe(3);
    expect(pareto[2]!.makespan_days).toBeLessThanOrEqual(pareto[0]!.makespan_days);
    expect(pareto[2]!.total_qrd).toBeLessThanOrEqual(pareto[0]!.total_qrd);
  });

  it("exposes POST /v1/plan/objective and GET /v1/trust-ledger", async () => {
    const app = Fastify({ logger: false });
    await registerReadRoutes(app);
    await app.ready();

    const objRes = await app.inject({
      method: "POST",
      url: "/v1/plan/objective",
      payload: {
        cbom: {
          assets: [
            { asset_id: "a1", algorithm: "RSA-2048", key_size: 2048, criticality: "Critical", pqc_ready: false },
            { asset_id: "a2", algorithm: "AES-256", key_size: 256, criticality: "Low", pqc_ready: true },
          ],
        },
      },
    });
    expect(objRes.statusCode).toBe(200);
    expect(objRes.json().qrd_optimal).toBeGreaterThan(0);

    const trustRes = await app.inject({ method: "GET", url: "/v1/trust-ledger" });
    expect(trustRes.statusCode).toBe(200);
    expect(trustRes.json().contracts.total_protocol_contracts).toBe(11);
    expect(Array.isArray(trustRes.json().policies)).toBe(true);

    await app.close();
  });
});

describe("certification TD-14 redaction & TD-16 key history / multi-anchor", () => {
  const ORG = "0x1111111111111111111111111111111111111111" as const;
  const stubDeps: CertificationDeps = {
    summary: async () => ({ ...FRESH,
      org: ORG,
      asset_count: 1,
      migration_counts: { total: 1, verified: 1, unverified: 0 },
      latest_audit: { org_address: ORG, exists: true, result: "Passed", result_code: 1, timestamp: 1_760_000_000 },
      source: "indexer",
    }),
    assets: async () => ({ ...FRESH,
      items: [
        {
          asset_id: "0x" + "ab".repeat(32),
          org_did: ORG,
          cbom_hash: "0x" + "cd".repeat(32),
          metadata_uri: "https://internal.corp.example/secret-host-cbom.json",
          timestamp: 1_760_000_000,
          last_updated: 1_760_000_000,
          active: true,
        },
      ],
      total: 1,
      offset: 0,
      limit: 200,
    }),
    migrations: async () => ({ ...FRESH, items: [], total: 0, offset: 0, limit: 200 }),
    attestations: async () => ({ ...FRESH, items: [], total: 0, offset: 0, limit: 200 }),
    audit: async () => ({ org_address: ORG, exists: true, result: "Passed", result_code: 1, timestamp: 1_760_000_000 }),
    revocation: async () => ({ checked: true, root: "0x" + "11".repeat(32), configured: true }),
    anchor: async () => ({ chain_id: 84532, chain_name: "Base Sepolia", block_number: 1, block_hash: "0x" + "22".repeat(32), block_timestamp: 1_760_000_000, anchored: true }),
  };

  it("publishes key_history and verifies against trust_anchor_dids overlap list", async () => {
    const id = certificationIssuerIdentity();
    expect(Array.isArray(id.key_history)).toBe(true);
    expect(id.key_history[0]?.status).toBe("active");

    const now = new Date("2026-10-24T12:00:00.000Z");
    const bundle = await issueCertification({ org: ORG, policy: "default", now, redacted: true }, stubDeps);
    expect(bundle.redacted).toBe(true);
    expect(JSON.stringify(bundle.evidence)).not.toContain("secret-host-cbom.json");

    const ok = await verifyCertificationBundle(bundle, {
      now: new Date("2026-10-24T13:00:00.000Z"),
      trust_anchor_dids: ["did:key:z6MkRetiredKey", id.issuer],
    });
    expect(ok.valid).toBe(true);

    const rejected = await verifyCertificationBundle(bundle, {
      now: new Date("2026-10-24T13:00:00.000Z"),
      trust_anchor_dids: ["did:key:z6MkOtherKey"],
    });
    expect(rejected.valid).toBe(false);
    expect(rejected.reasons).toContain("issuer does not match the pinned trust anchor");
  });
});

describe("NIST PQC lab, Quantum Passport, AI Advisor, and Tx hash validation", () => {
  it("runs GET /v1/pqc/benchmark and POST /v1/pqc/verify across FIPS 203/204/205 + classical", async () => {
    const app = Fastify({ logger: false });
    await registerReadRoutes(app);
    await app.ready();

    const benchRes = await app.inject({ method: "GET", url: "/v1/pqc/benchmark" });
    expect(benchRes.statusCode).toBe(200);
    const bench = benchRes.json();
    expect(bench.results).toHaveLength(9);
    const mlKem = bench.results.find((r: any) => r.algorithm === "ML-KEM-768");
    const mlDsa = bench.results.find((r: any) => r.algorithm === "ML-DSA-65");
    const slh = bench.results.find((r: any) => r.algorithm === "SLH-DSA-SHA2-128f");
    expect(mlKem?.verified).toBe(true);
    expect(mlKem?.public_key_bytes).toBe(1184);
    expect(mlDsa?.verified).toBe(true);
    expect(mlDsa?.artifact_bytes).toBe(3309);
    expect(slh?.verified).toBe(true);

    const verifyRes = await app.inject({
      method: "POST",
      url: "/v1/pqc/verify",
      payload: { algorithm: "ML-DSA-65", message: "defy27-test", tamperTest: true },
    });
    expect(verifyRes.statusCode).toBe(200);
    expect(verifyRes.json().authentic_verified).toBe(true);
    expect(verifyRes.json().tampered_verified).toBe(false);

    const kemVerify = await app.inject({
      method: "POST",
      url: "/v1/pqc/verify",
      payload: { algorithm: "ML-KEM-768", tamperTest: true },
    });
    expect(kemVerify.statusCode).toBe(200);
    expect(kemVerify.json().authentic_verified).toBe(true);
    expect(kemVerify.json().tampered_verified).toBe(false);

    const badAlgo = await app.inject({
      method: "POST",
      url: "/v1/pqc/verify",
      payload: { algorithm: "ROT13" },
    });
    expect(badAlgo.statusCode).toBe(400);

    await app.close();
  });

  it("enforces strict separation in POST /v1/passport and serves POST /v1/advise + GET /v1/tx validation", async () => {
    const app = Fastify({ logger: false });
    await registerReadRoutes(app);
    await app.ready();

    const passRes = await app.inject({
      method: "POST",
      url: "/v1/passport",
      payload: {
        project_name: "DeFy Bridge Demo",
        assets: [
          { asset_id: "a1", algorithm: "ECDSA-secp256k1", pqc_ready: false },
          { asset_id: "a2", algorithm: "RSA-2048", pqc_ready: false },
          { asset_id: "a3", algorithm: "ML-DSA-65", pqc_ready: true, verified_migration: true },
        ],
      },
    });
    expect(passRes.statusCode).toBe(200);
    const passport = passRes.json();
    expect(passport.metrics.discovered_assets).toBe(3);
    expect(passport.metrics.pqc_migration_candidates).toBe(2);
    // QT-44: caller-claimed verified_migration is ignored by the cbom-scan
    // builder (no chain proof); readiness still counts the PQC-ready asset.
    expect(passport.metrics.verified_migration_attestations).toBe(0);
    expect(passport.readiness_score).toBe(33);
    expect(passport.signed).toBe(false);
    expect(passport.verification_status).toBe("unsigned_unverified");

    const advRes = await app.inject({
      method: "POST",
      url: "/v1/advise",
      payload: {
        assets: [
          { asset_id: "signer", algorithm: "ECDSA-secp256k1", criticality: "Critical", pqc_ready: false },
          { asset_id: "tls", algorithm: "RSA-2048", criticality: "High", pqc_ready: false },
        ],
      },
    });
    expect(advRes.statusCode).toBe(200);
    expect(advRes.json().provider).toBe("deterministic-fallback");
    expect(advRes.json().remediations).toHaveLength(2);
    expect(advRes.json().remediations[0].code_example).toContain("ml_");

    const badTx = await app.inject({ method: "GET", url: "/v1/tx/not-a-hash" });
    expect(badTx.statusCode).toBe(400);

    await app.close();
  });
});
