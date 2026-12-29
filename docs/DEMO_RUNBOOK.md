# Q-Trust — Offline/Laptop-Independent Demo Runbook (Mission 4, Phase 8)

Goal: a judge (or the team) can run the full public product story — **scan →
bound assessment → verify without trusting the backend** — on any machine
with Docker, with no wallet, no paid services, and no secrets. Anything that
needs a key fails closed with an explicit error; nothing silently pretends
to succeed.

## 1. Demo profile (Docker, recommended)

From a clean checkout — **no `.env` needed** (Mission 4.1: the demo file is
standalone because compose interpolates the base file's `${VAR:?required}`
before any override can apply):

```bash
docker compose -f docker-compose.demo.yml up -d --build
```

- Frontend: http://localhost:3000 · API: http://localhost:3001
- The demo file contains ONLY api+frontend: in-memory stores (the
  backend's documented local-dev fallback), no Postgres/Redis/planner/
  observability containers at all, planner-backed routes report
  unavailable instead of faking results, and the frontend proxy holds
  **no** server admin key, so operator routes stay closed while public
  read/compute routes work.
- Health: `curl -fsS http://localhost:3001/v1/health`
- Stop: `docker compose -f docker-compose.demo.yml down`

Notes and honest limits:

- In-memory stores mean restarts clear demo state (evidence chain, sessions).
  That is correct for a demo and wrong for production — production uses the
  full compose stack with Postgres/Redis and real keys (see `.env.example`).
- The backend image still bundles the Python inspector (CPU torch), so the
  first build is large/slow on a cold cache. That is a build-time cost, not
  a runtime dependency: after build the containers need no GPU and no
  network except public Base Sepolia RPC reads.
- Contract addresses default to zero in the frontend build args, so
  chain-backed panels show "not configured" states honestly instead of
  pointing at someone else's contracts.

## 2. No-Docker path (three terminals)

```bash
# backend (needs the Python inspector on PATH for /v1/scan routes)
npm --prefix backend run build && node backend/dist/server.js

# frontend
npm --prefix frontend run dev        # http://localhost:3000

# optional: seeded demo records
node backend/scripts/seed-demo-records.mjs
```

Seeded records are labeled as demo data in the UI; they exist so judges can
see populated screens without a wallet or an operator key. They are never
presented as live chain state.

## 3. The 6-minute public story (no wallet)

1. `/scanner` — paste a small code snippet (e.g. an MD5 hash call). The
   result names the **pattern engine** honestly ("Pattern engine · no ML
   model loaded") with regex findings. No account, no wallet.
2. `/certify` — verify a sample certification bundle offline: digest,
   Merkle evidence, Ed25519 signature, validity window — plus the Phase 6
  lifecycle state (ACTIVE / EXPIRED / NOT_YET_VALID / REVOKED_UNCHECKED /
  ANCHOR_UNAVAILABLE / ANCHOR_MISMATCH).
   Pinning an issuer DID is optional; without a pin the UI says the
   signature proves key possession, not identity.
3. `/passport` — enter any org address to read its passport; trust-ledger
   records show on-chain vs demo-seeded provenance explicitly.
4. Standalone verifier (no backend trust at all):
   `node backend/dist/scripts/verify-assessment.js --manifest <manifest.json> --attestation <attestation.json> --schema-uid <uid> --chain-id 84532`
   Exit codes: 0 VALID · 1 INVALID-family · 2 INCOMPLETE/UNSUPPORTED ·
   3 UNVERIFIABLE. Infrastructure failure is **never** reported as valid.

## 4. Failure behavior (what a judge will actually see)

| Situation | Behavior |
| --- | --- |
| No wallet connected | All public flows work; write/attest actions explain they need an operator key |
| RPC unreachable | Chain reads report unavailable; offline bundle verification still works |
| Planner down | Planner-backed screens show unavailable (503), never fabricated scores |
| Revocation root missing (new issuance) | Certification issuance **refused** under every policy (Mission 4 Phase 6) |
| Expired bundle presented | Verifier reports EXPIRED with the timestamp; UI states it plainly |

## 5. What is NOT in the demo (owner-gated, documented not faked)

- Live EAS schema registration + first attestation (needs the deployer key).
- Upgraded `ComplianceAttestation` proxy with manifest binding (needs the
  deployer key + timelock path).
- Deployed-site availability (Vercel project is paused; unpause is an
  owner action). The demo above is the reproducible substitute.
