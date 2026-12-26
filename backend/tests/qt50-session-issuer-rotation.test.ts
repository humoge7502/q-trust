import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyReply, FastifyRequest } from "fastify";
import { requireApiKey } from "../src/middleware/auth.js";
import { createSession } from "../src/services/operator-sessions.js";
import { tenantStore } from "../src/services/tenant-store.js";

/**
 * QT-50 (High) — a session must not outlive the key that issued it.
 *
 * `sessionIssuerStillValid` first tries to match the session's fingerprint
 * against the currently configured `QTRUST_API_KEYS`. When a *static* key is
 * rotated out, that match fails — but the function then fell through to:
 *
 *     if (session.org?.kind === 'did' && did.startsWith('did:qtrust:org:'))
 *       return tenantStore.getOrganization(orgId) !== null;
 *
 * So a session minted from an org-bound static key (`key=did:qtrust:org:X`)
 * stayed valid for its full absolute maximum age after the key was removed,
 * because the organisation still existed. The QT-10 invariant — "a session
 * token must not outlive the credential that minted it" — held for unbound
 * keys and failed for org-bound ones.
 *
 * That fall-through exists for tenant-store (`qt_ent_`) keys, whose
 * fingerprint never matches a static entry and whose revocation is handled by
 * `revokeSessionsForKey`. The fix records the issuer kind at mint time so the
 * two cases can be told apart instead of sharing one permissive branch.
 */

const ORIGINAL_ENV = process.env;

function replyStub() {
  const state: { status: number; body: unknown } = { status: 200, body: null };
  const reply = {
    code(status: number) {
      state.status = status;
      return reply;
    },
    send(body: unknown) {
      state.body = body;
      return reply;
    },
  };
  return { reply: reply as unknown as FastifyReply, state };
}

async function attempt(token: string) {
  const request = {
    headers: { "x-api-key": token },
    log: { warn() {}, error() {}, info() {} },
  } as unknown as FastifyRequest;
  const { reply, state } = replyStub();
  const result = await requireApiKey(request, reply);
  return { rejected: result !== undefined || state.status === 401, status: state.status };
}

describe("QT-50 — rotating a static key invalidates the sessions it minted", () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV };
    // Non-production so the in-memory session store is used (no Redis needed).
    delete process.env.NODE_ENV;
    delete process.env.QTRUST_REDIS_URL;
  });

  afterEach(() => {
    process.env = ORIGINAL_ENV;
  });

  it("kills an org-bound static key's session once that key is removed", async () => {
    const org = tenantStore.createOrganization("QT50 Rotation Corp");
    const did = `did:qtrust:org:${org.id}`;
    const staticKey = `qt_static_${Date.now()}_rotate_me`;

    process.env.QTRUST_API_KEYS = `${staticKey}=${did}`;

    const minted = await createSession(staticKey, { kind: "did", did });
    expect(minted).not.toBeNull();
    const token = minted!.token;

    // Sanity: while the issuing key is configured, the session works.
    const before = await attempt(token);
    expect(before.rejected).toBe(false);

    // The key is rotated out. The organisation still exists — that must not
    // be enough to keep the session alive.
    process.env.QTRUST_API_KEYS = `qt_static_${Date.now()}_replacement=${did}`;

    const after = await attempt(token);
    expect(after.rejected).toBe(true);
    expect(after.status).toBe(401);
  });

  it("keeps a session alive while its own key remains configured", async () => {
    const org = tenantStore.createOrganization("QT50 Stable Corp");
    const did = `did:qtrust:org:${org.id}`;
    const staticKey = `qt_static_${Date.now()}_stable`;

    process.env.QTRUST_API_KEYS = `${staticKey}=${did}`;

    const minted = await createSession(staticKey, { kind: "did", did });
    expect(minted).not.toBeNull();

    const result = await attempt(minted!.token);
    expect(result.rejected).toBe(false);
  });
});
