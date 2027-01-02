
import type { FastifyInstance, FastifyRequest } from "fastify";
import { orgScopeViolation, requireApiKey, requireApiKeyOrEnterprise, requireOrgScopedWrite } from "../middleware/auth.js";
import { requireScope } from "../middleware/scopes.js";
import { bindingLabel, subjectAddress } from "../services/org-binding.js";
import { registerCBOM, attestProduct, recordMigration, relayerAddress } from "../services/attestation.js";
import { RelayerBusyError, RelayerReceiptTimeoutError } from "../services/relayer-queue.js";
import { evaluate } from "../services/evaluate.js";
import { issueCredential, verifyCredential } from "../services/vc.js";
import {
  CredentialIssueSchema,
  CredentialVerifySchema,
  EvaluateSchema,
  WriteAttestationSchema,
  WriteCBOMSchema,
  WriteMigrationSchema,
} from "../schemas/index.js";

/**
 * The three relayer routes act with the operator's own identity (D-13):
 * unbound operator keys pass as before; org-scoped credentials (tenant API
 * keys, enterprise JWTs) may use them only when body.orgDid names their own
 * organisation (requireOrgScopedWrite → 403 org_scope_required/mismatch).
 */
const operatorWrite = [requireApiKeyOrEnterprise, requireOrgScopedWrite];

function orgBudgetKey(value: string): string {
  // Canonicalize equivalent address/DID forms (bare 0x address, did:ethr:0x…,
  // did:pkh:eip155:…:0x…) to the same `org:<address>` budget bucket.
  const address = subjectAddress(value);
  return address ? `org:${address}` : `org:${value.trim().toLowerCase()}`;
}

function relayerBudgetScope(request: FastifyRequest, bodyOrgDid?: string): string {
  // QT-69 review: an org-bound credential is charged to its authenticated
  // binding. body.orgDid only authorises the write (orgScopeViolation allows
  // descendants and address aliases); it must not select a separate tenant
  // allowance.
  const binding = request.operatorAuth?.org;
  if (binding) {
    return orgBudgetKey(bindingLabel(binding));
  }
  const declared = typeof bodyOrgDid === "string" ? bodyOrgDid.trim() : "";
  if (declared) return orgBudgetKey(declared);
  if (request.enterpriseUser?.orgId) return `enterprise:${request.enterpriseUser.orgId}`;
  const fingerprint = request.operatorAuth?.keyFingerprint;
  return fingerprint ? `operator:${fingerprint}` : "operator:anonymous";
}

export async function registerWriteRoutes(app: FastifyInstance): Promise<void> {
  app.post("/v1/write/assets", {
    preHandler: [...operatorWrite, requireScope("assets:write")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: { body: WriteCBOMSchema },
  }, async (request, reply) => {
    const body = request.body as { cbomHash?: string; metadataURI?: string; orgDid?: string };
    if (!body.cbomHash || !body.cbomHash.startsWith("0x")) {
      return reply.status(400).send({ error: "cbomHash (0x-prefixed) is required" });
    }
    try {
      const result = await registerCBOM(
        { cbomHash: body.cbomHash, metadataURI: body.metadataURI ?? "" },
        { budgetScope: relayerBudgetScope(request, body.orgDid) },
      );
      return { ...result, relayer: relayerAddress() };
    } catch (err) {
      if (err instanceof RelayerBusyError) {
        return reply
          .header("Retry-After", String(err.retryAfterSeconds))
          .status(503)
          .send({ error: "Relayer busy; retry later", code: err.code });
      }
      if (err instanceof RelayerReceiptTimeoutError) {
        return reply.status(202).send({
          txHash: err.txHash,
          status: "pending",
          code: err.code,
          relayer: relayerAddress(),
        });
      }
      request.log.error(err, "CBOM registration failed");
      return reply.status(422).send({ error: "Registration failed" });
    }
  });

  app.post("/v1/write/attestations", {
    preHandler: [...operatorWrite, requireScope("assets:write")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: { body: WriteAttestationSchema },
  }, async (request, reply) => {
    const body = request.body as { productId?: string; version?: string; algorithm?: string; supported?: boolean; evidenceURI?: string; orgDid?: string };
    if (!body.productId || !body.version || !body.algorithm) {
      return reply.status(400).send({ error: "productId, version and algorithm are required" });
    }
    try {
      const result = await attestProduct(
        {
          productId: body.productId,
          version: body.version,
          algorithm: body.algorithm,
          supported: Boolean(body.supported),
          evidenceURI: body.evidenceURI ?? "",
        },
        { budgetScope: relayerBudgetScope(request, body.orgDid) },
      );
      return { ...result, relayer: relayerAddress() };
    } catch (err) {
      if (err instanceof RelayerBusyError) {
        return reply
          .header("Retry-After", String(err.retryAfterSeconds))
          .status(503)
          .send({ error: "Relayer busy; retry later", code: err.code });
      }
      if (err instanceof RelayerReceiptTimeoutError) {
        return reply.status(202).send({
          txHash: err.txHash,
          status: "pending",
          code: err.code,
          relayer: relayerAddress(),
        });
      }
      request.log.error(err, "Attestation failed");
      return reply.status(422).send({ error: "Attestation failed" });
    }
  });

  app.post("/v1/write/migrations", {
    preHandler: [...operatorWrite, requireScope("assets:write")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: { body: WriteMigrationSchema },
  }, async (request, reply) => {
    const body = request.body as { migrationId?: string; assetId?: string; fromAlgorithm?: string; toAlgorithm?: string; evidenceHash?: string; evidenceURI?: string; orgDid?: string };
    if (!body.migrationId || !body.assetId || !body.fromAlgorithm || !body.toAlgorithm) {
      return reply.status(400).send({ error: "migrationId, assetId, fromAlgorithm and toAlgorithm are required" });
    }
    try {
      const result = await recordMigration(
        {
          migrationId: body.migrationId,
          assetId: body.assetId,
          fromAlgorithm: body.fromAlgorithm,
          toAlgorithm: body.toAlgorithm,
          evidenceHash: body.evidenceHash ?? "0x" + "0".repeat(64),
          evidenceURI: body.evidenceURI ?? "",
        },
        { budgetScope: relayerBudgetScope(request, body.orgDid) },
      );
      return { ...result, relayer: relayerAddress() };
    } catch (err) {
      if (err instanceof RelayerBusyError) {
        return reply
          .header("Retry-After", String(err.retryAfterSeconds))
          .status(503)
          .send({ error: "Relayer busy; retry later", code: err.code });
      }
      if (err instanceof RelayerReceiptTimeoutError) {
        return reply.status(202).send({
          txHash: err.txHash,
          status: "pending",
          code: err.code,
          relayer: relayerAddress(),
        });
      }
      request.log.error(err, "Migration recording failed");
      return reply.status(422).send({ error: "Migration recording failed" });
    }
  });

  app.post("/v1/evaluate", {
    // QT-14: policy evaluation is compute over caller evidence — it was
    // unauthenticated (30/min/IP only). Now key-gated like other compute
    // routes; the frontend proxy class is `operator` to match.
    preHandler: [requireApiKey, requireScope("evidence:read")],
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: { body: EvaluateSchema },
  }, async (request, reply) => {
    const { subject_did, policy_id, policy_version, evidence } = request.body as { subject_did: string; policy_id: string; policy_version: string; evidence?: Array<{ evidence_id: string; evidence_type: string; claims: Record<string, unknown> }> };
    if (!subject_did || !policy_id || !policy_version) {
      return reply.status(400).send({ error: "subject_did, policy_id, and policy_version are required" });
    }
    return evaluate({ subject_did, policy_id, policy_version, evidence });
  });

  app.post("/v1/credentials/issue", {
    preHandler: requireApiKey,
    schema: { body: CredentialIssueSchema },
  }, async (request, reply) => {
    const { schema_id, subject_did, claims, expiration_date } = request.body as { schema_id?: string; subject_did: string; claims?: Record<string, Record<string, unknown>>; expiration_date?: string };
    // QT-23: the platform issuer key must never sign unverified caller
    // claims on behalf of a tenant credential. Issuance is operator-only
    // (unbound static key or an operator session minted from one); the
    // former tenant-scope check below is retained as defense in depth for
    // the dev-open mode where operatorAuth is unset.
    const authn = request.operatorAuth;
    if (authn && (authn.org || authn.type === "tenant")) {
      return reply.status(403).send({ error: "Credential issuance requires an operator key", code: "operator_only" });
    }
    const scopeError = orgScopeViolation(request.operatorAuth, { did: subject_did });
    if (scopeError) {
      return reply.status(403).send({ error: scopeError, code: "org_scope_mismatch" });
    }
    const vc = issueCredential({
      subject_did,
      issuer_did: "", // issuer identity is the backend's configured did:key
      schema_id: schema_id ?? null,
      claims: claims ?? {},
      expiration_date: expiration_date ?? null,
    });
    return {
      credential: vc,
      credential_id: vc.id,
      issuer_did: vc.issuer,
      subject_did,
      schema_id: schema_id ?? null,
      issued_at: vc.issuanceDate,
      proof_type: vc.proof?.type ?? null,
      note: "Signed with QTrustEd25519Signature (Ed25519 canonical-JSON proof). Verify via POST /v1/credentials/verify.",
    };
  });

  app.post("/v1/credentials/verify", {
    // R4 fix: signature verification is CPU work. Without a per-route throttle
    // an anonymous caller gets unbounded compute amplification — the same
    // pattern REG-18 fixed for /v1/evaluate (30/min). Same budget here.
    config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    schema: { body: CredentialVerifySchema },
  }, async (request, _reply) => {
    const { presentation } = request.body as { presentation: Record<string, unknown> };
    const result = await verifyCredential(presentation);
    return result;
  });
}
