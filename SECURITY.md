# Security Policy

Q-Trust is a post-quantum cryptography migration & attestation protocol:
Solidity contracts on Base L2, a Fastify backend, a Python SDK
(`qtrust-sdk`), a cryptography inspector (`crypto-inspector`), a GNN
migration planner, and a Next.js frontend. We take the security of this
stack — and of the systems that will depend on it — seriously.

> **Honesty first:** Q-Trust is **research / pre-release** software. It is a
> solo-maintained project with no external audit yet. Contracts are deployed
> to Base Sepolia (testnet) only. Please do not anchor production trust
> decisions to it in its current state.

## Supported versions

| Version | Supported | Notes |
| ------- | --------- | ----- |
| `main` branch | ✅ | The only supported line — fixes land here first |
| Tagged pre-releases (if any) | ⚠️ Best effort | Upgrade to `main` for security fixes |
| No stable/production release exists | — | No mainnet deployment; no LTS promises |

## Reporting a vulnerability

**Preferred — GitHub private vulnerability reporting:** go to the
repository's **Security tab → "Report a vulnerability"**
(<https://github.com/humoge7502/q-trust/security>). This keeps the report
confidential end-to-end and lets us coordinate disclosure and CVE assignment
in one place.

<!-- Verified 2026-12-14: GitHub private vulnerability reporting is ENABLED
     on this repository (confirmed via the API: enabled=true). A security@
     contact / PGP key at /.well-known/security.txt is optional and not yet
     published; GitHub private reporting is the supported channel. -->

Please **do not open public GitHub issues, PRs, or discussions** for
suspected vulnerabilities.

### What to include

- Affected component and the exact commit (`contracts/`, `backend/`,
  `frontend/`, `sdk/`, `inspector/`, `planner/`, CI workflows)
- A minimal reproduction: PoC, transaction calldata, HTTP request, or test case
- Impact assessment and exploitation prerequisites
- Whether you wish to be credited publicly

## Scope

**In scope:** `contracts/` (incl. upgrade/timelock mechanics and deployment
scripts), `backend/` (API, relayer, indexer, webhook delivery), `sdk/`
(incl. DID resolution and VC verification — e.g. SSRF in `DIDResolver`,
signature-validation bypasses), `inspector/` (CLI and analysis engine),
`planner/`, `frontend/`, and the GitHub Actions workflows.

**Out of scope:** third-party dependency bugs without a demonstrable exploit
path in Q-Trust code (report upstream — we track advisories via Dependabot);
volumetric DoS; missing best-practice flags without concrete impact;
self-XSS; social engineering; test-only mocks and fixtures; issues in
unsupported versions.

## Response targets (SLM — service level commitment, not SLA)

- **Acknowledgment target: 72 hours** (a maintainer confirms receipt and
  begins triage).
- Fix timelines are severity-dependent and set after triage — this is a
  solo-maintained research project, so treat these as targets, not
  contractual commitments. We will tell you honestly if a fix will take
  weeks (e.g. contract changes needing timelock execution).

## Disclosure & safe harbor

- Reports are handled under **coordinated disclosure**; details stay private
  until a fix ships.
- After a patch, we publish a GitHub Security Advisory with affected
  versions, remediation guidance, and reporter credit (unless you prefer
  anonymity).
- Default embargo: **90 days**, extendable by mutual agreement — contract
  upgrades legitimately need the 7-day timelock plus scheduling.
- **Safe harbor:** good-faith research that respects user data, avoids
  service degradation, and stays out of scope boundaries will not be pursued
  legally.

## Security controls (for context)

Continuous scanning runs on every push/PR and daily: Slither (fail on HIGH),
Semgrep, and CodeQL (`.github/workflows/security.yml`) plus PQC-readiness
scans (`pqc-scan.yml`). Contracts route all admin mutations through the
7-day timelock governor (ADR-0003) with role separation; EIP-712 relayed
writes use per-signer nonces; evidence chains are SHA-256 hash-chained; VC
verification fails closed.

## Webhook signing-secret storage and migration (QT-83)

Webhook signing secrets at rest use AES-256-GCM with `QTRUST_WEBHOOK_ENC_KEY`.
New ciphertexts use the `enc.v3` format and bind their AAD to the tenant plus
the immutable record identity, not merely the destination URL:

- **Subscriptions:** canonical JSON `[domain, lower(org address), immutable
  subscription id, URL]`. The subscription id is created once and preserved by
  resubscribe (secret rotation) and partial unsubscribe. Resubscribing the same
  `(org, URL)` replaces the secret/events in place under that same id.
- **Outbox deliveries:** canonical JSON `[domain, lower(event orgDid), outbox
  delivery id, URL]`. The outbox id is the stable delivery id; the tenant comes
  from the signed event body. Two tenants using the same endpoint therefore
  have different ciphertext contexts.

The no-schema-change deployment stores the subscription id in the existing
Redis JSON record; outbox identity uses the existing `id`, `url`, and `body`
columns.

### Legacy v1/v2 ciphertext

`enc.v1` (no AAD) and the pre-identity `enc.v2` formats (subscription
`lower(address)|URL`, outbox `webhook-outbox:URL`) are **not** accepted by the
new identity-bound decrypt path. They remain readable only through the explicit
legacy helpers so existing secrets are not silently broken or downgraded:

- Legacy subscription records without an id can still be delivered before
  migration. The next successful subscribe/unsubscribe for that organisation
  atomically migrates every record in its index to an immutable id and `enc.v3`
  ciphertext. If a legacy ciphertext cannot be decrypted, the record and
  ciphertext are left unchanged rather than being replaced or given a
  misleading id.
- Non-production subscriptions created while `QTRUST_WEBHOOK_ENC_KEY` was
  unset store the plaintext secret (with an id). After configuring the key,
  the next subscribe/unsubscribe mutation for that organisation encrypts those
  id-bearing plaintext records in place under their existing ids; resubscribing
  the same `(org, URL)` also repairs the record immediately. Run a
  subscription mutation (or resubscribe) right after enabling the key:
  identity-bound decryption rejects plaintext as soon as a key is configured.
- Legacy outbox rows are **not** decrypted during normal processing by
  default. For a controlled migration window, set
  `QTRUST_WEBHOOK_LEGACY_OUTBOX_DECRYPT=1` while the worker drains queued
  v1/v2 rows, or (preferred) run `migrateLegacyOutboxSecrets()` from
  `backend/src/services/webhook.ts` to re-encrypt all legacy outbox rows as
  tenant+delivery-bound `enc.v3`, then leave the flag unset. The helper
  requires a configured encryption key and skips (does not claim to migrate)
  undecryptable or plaintext-fallback rows it cannot convert.
- New subscription/outbox records carrying an id accept only `enc.v3`
  ciphertext. Relocating a v1/v2 ciphertext into such a record, or moving an
  `enc.v3` ciphertext to another tenant/subscription/delivery, fails the GCM
  authentication check and no signing secret is emitted. A stored-secret row
  that fails to decrypt is retained/dead-lettered and is never delivered
  unsigned.
