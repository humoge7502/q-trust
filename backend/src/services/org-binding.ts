/**
 * Organisation-scoped credentials (tenant keys).
 *
 * An API key in QTRUST_API_KEYS is either an operator key, which may act for
 * every organisation, or a tenant key written as `key=binding`. A tenant key
 * may only act for the organisation it is bound to.
 *
 * This module decides that and nothing else. It has no Fastify dependency and
 * imports nothing from the backend, so the auth middleware and the session
 * store can both use it without an import cycle.
 */

export type OrgBinding =
  | { kind: "address"; address: string }
  | { kind: "did"; did: string };

/** Anything that has resolved to a credential with an optional binding. */
export interface ScopedActor {
  org?: OrgBinding;
}

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const DID_RE = /^did:[a-z0-9]+:\S+$/;
const MAX_DID_LENGTH = 512;
const DENIED = "API key is scoped to a different organisation";

/** Parse a binding value: a 0x organisation address or a DID. */
export function parseOrgBinding(value: unknown): OrgBinding | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (ADDRESS_RE.test(v)) return { kind: "address", address: v.toLowerCase() };
  if (v.length <= MAX_DID_LENGTH && DID_RE.test(v)) return { kind: "did", did: v };
  return null;
}

/**
 * The 0x address a value denotes: the address itself, or the one carried by a
 * did:ethr[:chain]:0x… or did:pkh:eip155:chain:0x… DID. Null for anything
 * else, including DIDs of other methods.
 */
export function subjectAddress(value: unknown): string | null {
  if (typeof value !== "string") return null;
  if (ADDRESS_RE.test(value)) return value.toLowerCase();
  const parts = value.split(":");
  const last = parts[parts.length - 1];
  if (parts[0] !== "did" || !ADDRESS_RE.test(last)) return null;
  if (parts[1] === "ethr" || (parts[1] === "pkh" && parts[2] === "eip155")) return last.toLowerCase();
  return null;
}

/** String form persisted with a session record; parseOrgBinding reverses it. */
export function bindingLabel(org: OrgBinding): string {
  return org.kind === "address" ? org.address : org.did;
}

/** The 0x address a binding reduces to, or null for a non-EVM DID binding. */
export function bindingAddress(org: OrgBinding | undefined): string | null {
  if (!org) return null;
  return org.kind === "address" ? org.address : subjectAddress(org.did);
}

/**
 * May the actor act for the target organisation?
 *
 * Returns null when allowed, otherwise the reason to return to the caller.
 * Unbound (operator) credentials always pass. An address binding matches the
 * same address in any form: a bare 0x address or a DID that embeds it. A DID
 * binding matches that DID and every DID nested under it, plus any address it
 * embeds. A target with nothing to compare is denied: a tenant key never
 * widens by omission.
 */
export function orgScopeViolation(
  actor: ScopedActor | undefined,
  target: { address?: string; did?: string },
): string | null {
  const org = actor?.org;
  if (!org) return null;

  if (org.kind === "address") {
    const addr =
      (target.address !== undefined ? subjectAddress(target.address) : null) ??
      (target.did !== undefined ? subjectAddress(target.did) : null);
    return addr !== null && addr === org.address ? null : DENIED;
  }

  if (target.did !== undefined) {
    if (target.did === org.did || target.did.startsWith(`${org.did}:`)) return null;
  }
  const bound = subjectAddress(org.did);
  if (bound !== null && target.address !== undefined && subjectAddress(target.address) === bound) {
    return null;
  }
  return DENIED;
}

/**
 * Some routes act with the operator's own identity rather than for a named
 * organisation. A tenant key may not use them: there is no organisation in
 * the request to scope against. (D-13: /v1/write/* now accepts org-scoped
 * credentials via requireOrgScopedWrite when body.orgDid names their org;
 * this guard remains for routes with no organisation at all.)
 */
export function operatorOnlyViolation(actor: ScopedActor | undefined): string | null {
  return actor?.org
    ? "API key is scoped to one organisation and cannot use operator-level write routes"
    : null;
}
