import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";

/**
 * QT-80: authenticated accounting context for hosted-proxy -> scanner-backend
 * requests.
 *
 * The proxy forwards the caller's own credentials; the upstream route
 * re-authenticates them and is the sole quota authority. This token does NOT
 * bypass or pre-charge quota. It only gives the upstream an authenticated,
 * server-generated operation id so tunnel-level retries of one inbound request
 * converge on a single metered usage record.
 *
 * The token is signed with a secret shared only by the two trusted backend
 * instances and binds the operation to the authenticated tenant, metric,
 * method, full path/query, canonical request body and presented credential.
 * A caller-supplied header is never trusted: the proxy always overwrites it,
 * and the upstream rejects any token that does not verify.
 */

export const PROXY_ACCOUNTING_HEADER = "x-qtrust-proxy-accounting";
export const PROXY_ACCOUNTING_SECRET_ENV = "QTRUST_SCANNER_PROXY_SHARED_SECRET";

const TOKEN_VERSION = 1;
const TOKEN_TTL_SECONDS = 300;
const MAX_CLOCK_SKEW_SECONDS = 60;

export interface ProxyAccountingBinding {
  orgId: string;
  metric: string;
  method: string;
  url: string;
  body: unknown;
  keyFingerprint: string;
}

interface AccountingPayload {
  v: number;
  id: string;
  org: string;
  metric: string;
  method: string;
  url: string;
  body: string;
  key: string;
  iat: number;
  exp: number;
}

function canonicalBodyHash(body: unknown): string {
  const serialized = body === undefined ? "" : JSON.stringify(body) ?? "";
  return createHash("sha256").update(serialized).digest("base64url");
}

function sign(payloadPart: string, secret: string): Buffer {
  return createHmac("sha256", secret).update(payloadPart).digest();
}

/**
 * Mint one accounting token for an inbound proxy request. Call this ONCE per
 * inbound request before the retry loop so every retry carries the same
 * operation id.
 */
export function createProxyAccountingToken(
  binding: ProxyAccountingBinding,
  secret: string,
  nowMs: number = Date.now(),
  operationId: string = randomUUID(),
): string {
  const issuedAt = Math.floor(nowMs / 1000);
  const payload: AccountingPayload = {
    v: TOKEN_VERSION,
    id: operationId,
    org: binding.orgId,
    metric: binding.metric,
    method: binding.method,
    url: binding.url,
    body: canonicalBodyHash(binding.body),
    key: binding.keyFingerprint,
    iat: issuedAt,
    exp: issuedAt + TOKEN_TTL_SECONDS,
  };
  const payloadPart = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const macPart = sign(payloadPart, secret).toString("base64url");
  return `${payloadPart}.${macPart}`;
}

export type ProxyAccountingVerification =
  | { ok: true; operationId: string }
  | { ok: false; reason: string };

/**
 * Verify an accounting token against the request the upstream actually
 * authenticated. Any mismatch fails closed; the caller must not charge or
 * skip charging on an unverified token.
 */
export function verifyProxyAccountingToken(
  token: string,
  secret: string,
  binding: ProxyAccountingBinding,
  nowMs: number = Date.now(),
): ProxyAccountingVerification {
  if (!token || !secret) return { ok: false, reason: "missing_token_or_secret" };
  const parts = token.split(".");
  if (parts.length !== 2) return { ok: false, reason: "malformed_token" };
  const [payloadPart, macPart] = parts;
  if (!payloadPart || !macPart) return { ok: false, reason: "malformed_token" };

  const expectedMac = sign(payloadPart, secret);
  let presentedMac: Buffer;
  try {
    presentedMac = Buffer.from(macPart, "base64url");
  } catch {
    return { ok: false, reason: "malformed_token" };
  }
  if (presentedMac.length !== expectedMac.length || !timingSafeEqual(presentedMac, expectedMac)) {
    return { ok: false, reason: "bad_signature" };
  }

  let payload: Partial<AccountingPayload>;
  try {
    const parsed: unknown = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
    if (!parsed || typeof parsed !== "object") return { ok: false, reason: "malformed_payload" };
    payload = parsed as Partial<AccountingPayload>;
  } catch {
    return { ok: false, reason: "malformed_payload" };
  }

  if (payload.v !== TOKEN_VERSION) return { ok: false, reason: "unsupported_version" };
  if (typeof payload.id !== "string" || payload.id.length === 0 || payload.id.length > 128) {
    return { ok: false, reason: "malformed_payload" };
  }
  if (
    typeof payload.iat !== "number" ||
    typeof payload.exp !== "number" ||
    !Number.isFinite(payload.iat) ||
    !Number.isFinite(payload.exp)
  ) {
    return { ok: false, reason: "malformed_payload" };
  }
  const nowSeconds = Math.floor(nowMs / 1000);
  if (payload.exp < nowSeconds) return { ok: false, reason: "expired" };
  if (payload.iat > nowSeconds + MAX_CLOCK_SKEW_SECONDS) return { ok: false, reason: "not_yet_valid" };

  const expectedBody = canonicalBodyHash(binding.body);
  if (
    payload.org !== binding.orgId ||
    payload.metric !== binding.metric ||
    payload.method !== binding.method ||
    payload.url !== binding.url ||
    payload.body !== expectedBody ||
    payload.key !== binding.keyFingerprint
  ) {
    return { ok: false, reason: "binding_mismatch" };
  }
  return { ok: true, operationId: payload.id };
}
