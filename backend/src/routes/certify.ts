import type { FastifyInstance } from "fastify";
import { isValidAddress } from "../config.js";
import { orgScopeViolation, requireApiKey } from "../middleware/auth.js";
import { requireScope } from "../middleware/scopes.js";
import {
  CertificationPolicyError,
  CertificationRefusedError,
  certificationIssuerIdentity,
  certificationPolicySummary,
  issueCertification,
  verifyCertificationBundle,
} from "../services/certification.js";
import { CertifyIssueSchema, CertifyVerifySchema } from "../schemas/index.js";

/**
 * Certification API.
 *
 * POST /v1/certify         — issue a signed, policy-gated assurance bundle (API key).
 * POST /v1/certify/verify  — verify a bundle, offline by default (public).
 * GET  /v1/certify/policies — list the admission policies (public).
 * GET  /v1/certify/issuer   — the DID + fingerprint the process signs with (public).
 */
export async function registerCertifyRoutes(app: FastifyInstance): Promise<void> {
  app.get("/v1/certify/policies", async () => ({
    policies: certificationPolicySummary(),
    schema: "qtrust.certification.v1",
  }));

  app.get("/v1/certify/issuer", {
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
  }, async (request, reply) => {
    try {
      return certificationIssuerIdentity();
    } catch (err) {
      // Production refuses to run without a valid issuer seed; that is a
      // deployment fault, not a caller error.
      request.log.error({ err }, "certification issuer identity unavailable");
      return reply.status(503).send({
        error: "Certification issuer identity unavailable — check QTRUST_VC_ISSUER_KEY",
        code: "issuer_unavailable",
      });
    }
  });

  app.post("/v1/certify", {
    preHandler: [requireApiKey, requireScope("evidence:read")],
    config: { rateLimit: { max: 10, timeWindow: "1 minute" } },
    schema: { body: CertifyIssueSchema },
  }, async (request, reply) => {
    const body = request.body as {
      org?: string;
      policy?: string;
      validity_days?: number;
      evidence_limit?: number;
      redacted?: boolean;
    };

    if (!body?.org || !isValidAddress(body.org)) {
      return reply.status(400).send({
        error: "org (0x-prefixed address) is required",
        code: "invalid_org",
      });
    }
    if (body.validity_days !== undefined && !Number.isInteger(body.validity_days)) {
      return reply.status(400).send({ error: "validity_days must be an integer", code: "invalid_validity" });
    }
    if (body.evidence_limit !== undefined && !Number.isInteger(body.evidence_limit)) {
      return reply.status(400).send({ error: "evidence_limit must be an integer", code: "invalid_evidence_limit" });
    }
    // A tenant key certifies its own organisation only. Unbound operator
    // keys pass; the scope check never consults the evidence.
    const scopeError = orgScopeViolation(request.operatorAuth, { address: body.org });
    if (scopeError) {
      return reply.status(403).send({ error: scopeError, code: "org_scope_mismatch" });
    }

    try {
      const bundle = await issueCertification({
        org: body.org as `0x${string}`,
        policy: body.policy,
        validity_days: body.validity_days,
        evidence_limit: body.evidence_limit,
        ...(body.redacted !== undefined ? { redacted: body.redacted === true } : {}),
      });
      return bundle;
    } catch (err) {
      if (err instanceof CertificationPolicyError) {
        return reply.status(400).send({ error: err.message, code: "invalid_policy" });
      }
      if (err instanceof CertificationRefusedError) {
        // 409: the request is well-formed, the evidence simply does not
        // support the claim. Refusals are never signed.
        return reply.status(409).send({
          error: err.message,
          code: "certification_refused",
          reasons: err.reasons,
          policy: err.policy,
        });
      }
      request.log.error({ err }, "certification issuance failed");
      return reply.status(503).send({
        error: "Certification evidence unavailable — check indexer/RPC connectivity",
        code: "evidence_unavailable",
      });
    }
  });

  app.post("/v1/certify/verify", {
    config: { rateLimit: { max: 60, timeWindow: "1 minute" } },
    schema: { body: CertifyVerifySchema },
  }, async (request, reply) => {
    const body = request.body as {
      bundle?: unknown;
      check_chain?: boolean;
      trust_anchor_did?: unknown;
      trust_anchor_dids?: unknown;
      allow_any_issuer?: unknown;
    };
    if (!body?.bundle || typeof body.bundle !== "object") {
      return reply.status(400).send({
        error: "bundle (object) is required",
        code: "invalid_bundle",
      });
    }
    if (
      body.trust_anchor_did !== undefined &&
      (typeof body.trust_anchor_did !== "string" || body.trust_anchor_did.length > 512)
    ) {
      return reply.status(400).send({
        error: "trust_anchor_did must be a DID string (max 512 chars)",
        code: "invalid_trust_anchor",
      });
    }
    if (
      body.trust_anchor_dids !== undefined &&
      (!Array.isArray(body.trust_anchor_dids) ||
        body.trust_anchor_dids.length > 32 ||
        body.trust_anchor_dids.some((d) => typeof d !== "string" || d.length === 0 || d.length > 512))
    ) {
      return reply.status(400).send({
        error: "trust_anchor_dids must be an array of up to 32 DID strings (max 512 chars each)",
        code: "invalid_trust_anchor",
      });
    }
    if (body.allow_any_issuer !== undefined && typeof body.allow_any_issuer !== "boolean") {
      return reply.status(400).send({
        error: "allow_any_issuer must be a boolean",
        code: "invalid_trust_anchor",
      });
    }
    const result = await verifyCertificationBundle(body.bundle, {
      check_chain: body.check_chain === true,
      ...(body.allow_any_issuer === true ? { allow_any_issuer: true } : {}),
      ...(typeof body.trust_anchor_did === "string"
        ? { trust_anchor_did: body.trust_anchor_did }
        : {}),
      ...(Array.isArray(body.trust_anchor_dids)
        ? { trust_anchor_dids: body.trust_anchor_dids }
        : {}),
    });
    return result;
  });
}
