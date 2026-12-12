# 07 — Smart Contracts & Governance (Phase E, audits G-2/G-3/G-4)

All agent findings were **reproduced against source first-hand** before any fix (two earlier
audit agents in Mission 1 hallucinated; this mission's contract agent's claims were each
spot-checked at file:line). Verified-safe baseline: selector `0x4f1ef286` correct,
`_disableInitializers()` + `_authorizeUpgrade onlyRole(DEFAULT_ADMIN_ROLE)` on all ten
registries, atomic proxy init (no front-run window), timelock delay 7 days, role lineage
clean (no `setRoleAdmin` surprises).

## Fixed (commit `3ad0d79`; forge 225/225, +6 tests)

- **G-2 — `scheduleUpgrade` accepted any proxy / any implementation.** Now: target must be
  one of this deployment's ten registered registry proxies (never timelock/governance),
  and the implementation must pass a `proxiableUUID()` staticcall probe at schedule time —
  non-UUPS implementations fail immediately instead of bricking after the delay.
  `QTrustGovernance` immutably records all ten proxies (`Registries` struct constructor;
  validated non-zero/with-code); `Deploy.s.sol` reordered so trust-infra deploys before
  governance construction. (A malicious-but-UUPS implementation remains possible by a
  proposer — that is what the public 7-day timelock review window exists for.)
- **G-4 — RevocationAnchor re-registration rollback.** `registerIssuer` overwrote the
  record (root→0, active→true), silently un-revoking an issuer's whole tree and undoing
  `deactivateIssuer`. Registration is now one-shot (`IssuerAlreadyRegistered`); tests prove
  root/DID/active survive a rejected re-register, including after deactivation.
- **G-3 — `QTRUST_DEV_GRANTEE` footgun.** Was comment-only ("never in production"). Now
  code-rejected on any chain except local 31337/1337.

## Verified, documented, NOT fixed (owner decisions in §17)

- **H-1 (high)**: deployer EOA permanently retains governance `PROPOSER_ROLE`; rotation is
  kinematically blocked (`scheduleGrantRole*` require `account == timelock`). Fix requires
  granting a multisig PROPOSER pre-renounce — an owner ops action with a timelocked grant;
  left as prepared owner action, not silently restructured.
- **M-1**: no `__gap` reserves in any registry — must land before the next upgrade of a
  live deployment (cannot retrofit onto deployed proxies).
- **M-4**: emergency pause requires the full 7-day timelock (no guardian) — product
  decision; G-2 narrows the blast radius meanwhile.
- **L-6/L-7**: cancel griefing (shared canceller = feature for stopping bad ops);
  VendorRegistry re-attest-after-revoke (REG-25 by design). Duplicated 7-day constant can
  drift (LOW).

## Deployed-state reconstruction: BLOCKED (honest)

No `deploy.STATUS`, no `broadcast/` artifacts, no authoritative per-contract address/role
table in the repo; docs reference addresses without run-artifact provenance. **On-chain
state is not reconstructable from the repo alone, and no RPC verification was performed**
(no RPC credentials were available/requested). Any claim about live role holders would be
fabrication — none is made. Recommended owner step: publish a signed deployment manifest
(addresses + role matrix + block) from the deploy run.

## ABI bindings

Regenerated after G-2/G-4 (`7bef81d` for Mission-1 governance additions; `3ad0d79` for the
new constructor/error surface) — verified idempotent; CI "ABI Bindings" job is the gate.
Evidence: `evidence/contracts-g2-g4.txt`, `evidence/forge-full.log`.
