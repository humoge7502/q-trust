/**
 * Audit trail for the Q-Trust API.
 *
 * One structured log line per authenticated request and per state-changing
 * request (including ones the auth gate refused), written after the response
 * is sent. It answers "which credential did what to which route, and was it
 * allowed": the first question after a key is suspected leaked.
 *
 * Recorded: request id, method, matched route pattern, status, duration,
 * client IP, how the caller authenticated, the credential's fingerprint and
 * its organisation binding. Deliberately not recorded: bodies, query strings
 * and headers, which can carry secrets and personal data. The route pattern
 * stands in for the URL so identifiers in paths stay out of the log too.
 *
 * The trail is the process log stream (JSON on stdout), so it is exactly as
 * durable and tamper-evident as the log pipeline it feeds. Set
 * QTRUST_AUDIT_LOG=0 to turn it off.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { securityEventFromAudit, securityEventStore } from "../services/security-events.js";

export interface AuditEvent {
  audit: true;
  requestId: string;
  method: string;
  /** Matched route pattern, e.g. /v1/certify. The raw URL is never logged. */
  route: string;
  status: number;
  durationMs: number;
  ip: string;
  /** `rejected`: a credential was presented and refused. `anonymous`: none was. */
  auth: "static" | "session" | "tenant" | "rejected" | "anonymous" | "enterprise-jwt";
  keyFingerprint?: string;
  /** The credential's organisation binding, when it is a tenant key. */
  org?: string;
  /** Authenticated enterprise user id / role when the caller used a Bearer JWT. */
  userSub?: string;
  role?: string;
}

const READ_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/** The audit event for a finished request, or null when it is not auditable. */
export function auditEventFor(request: FastifyRequest, reply: FastifyReply): AuditEvent | null {
  const auth = request.operatorAuth;
  const enterprise = request.enterpriseUser;
  // Unauthenticated reads (the public verifier and ledgers) are traffic,
  // not auditable actions.
  if (!auth && !enterprise && READ_METHODS.has(request.method.toUpperCase())) return null;

  const route = request.routeOptions?.url ?? request.url.split("?")[0] ?? "";
  const event: AuditEvent = {
    audit: true,
    requestId: String(request.id),
    method: request.method.toUpperCase(),
    route,
    status: reply.statusCode,
    durationMs: Math.round(reply.elapsedTime),
    ip: request.ip,
    auth: auth?.type ?? (enterprise ? "enterprise-jwt" : request.headers["x-api-key"] ? "rejected" : "anonymous"),
  };
  if (auth) {
    event.keyFingerprint = auth.keyFingerprint;
    if (auth.org) event.org = auth.org.kind === "address" ? auth.org.address : auth.org.did;
  } else if (enterprise) {
    // CTO-G: JWT-authenticated tenant actions must not be logged as anonymous.
    event.org = enterprise.orgId;
    event.userSub = enterprise.sub;
    event.role = enterprise.role;
  }
  return event;
}

export function registerAuditLog(app: FastifyInstance): void {
  if (process.env.QTRUST_AUDIT_LOG === "0") return;
  app.addHook("onResponse", async (request, reply) => {
    const event = auditEventFor(request, reply);
    if (!event) return;
    request.log.info(event, "audit");
    // QT-91: a refused credential or a denied request also gets a durable
    // record, so the signal survives log rotation. Routine traffic stays in
    // the log stream only. The write is best-effort: a storage failure must
    // never fail or delay the response that has already been sent.
    const durable = securityEventFromAudit(event);
    if (durable) {
      await securityEventStore.append(durable).catch((err: unknown) => {
        request.log.warn({ err, requestId: event.requestId }, "security event persist failed");
      });
    }
  });
}
