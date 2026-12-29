# Known Limitations

This page records limitations that are **known, deliberate and not yet fixed**.
It exists so that operators, auditors and reviewers can tell the difference
between "not implemented", "implemented with a documented bound" and
"implemented and verified".

Nothing here is a claim that the limitation is acceptable in production. Where
a limitation is security-relevant the impact is stated explicitly.

## Tenant state is replica-local

**Status:** Open. Not mitigated in the current release.

The backend keeps organisations, users, memberships, projects, assets, API keys
and audit records in an in-process `tenantStore`
(`backend/src/services/tenant-store.ts`). Postgres persistence exists and is
written through on mutation, but the authoritative reads for authorisation
decisions come from the in-process copy.

Consequences:

- **Revocation is immediate only on the replica that served the write.**
  Membership revalidation (`revalidatedEnterpriseUser` in
  `backend/src/middleware/rbac.ts`) re-reads the store on every protected
  request, so removing a member takes effect on that replica at once. Other
  replicas converge as they observe the change, not synchronously.
- **Sessions and issued tokens are not globally revocable** for the same
  reason. Killing a session on one replica does not terminate it on another.
- **Cross-replica freshness is not currently tested.** The QT-52 regression
  tests assert single-process behaviour only; they do not demonstrate
  cross-replica immediate revocation and must not be cited as if they did.

Closing this requires either a shared authoritative store for the
authorisation path, or a bounded TTL/invalidation channel between replicas.
Until one of those lands, do not describe revocation in this system as
"immediate" without qualifying it as per-replica.

## Other limitations

This file is being populated incrementally as findings are verified. Items are
added only when there is evidence for the limitation; speculative concerns are
not listed here.
