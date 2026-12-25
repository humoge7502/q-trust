# Product Readiness Report

- **Branch:** `claude/qtrust-enterprise-operating-system`
- **Date:** 2026-12-24
- **Question this answers:** can an engineer who has never seen this repository
  run Q-Trust against their own cryptographic estate and get a defensible
  result, today?
- **Answer:** yes for the core loop, with two named friction points below.

## 1. The product loop, and what actually closes it

The mission defines a nine-stage lifecycle:
`DISCOVER → INVENTORY → CLASSIFY → PRIORITIZE → PLAN → REMEDIATE → VERIFY →
ATTEST → MONITOR`.

| Stage | Surface | Status |
|---|---|---|
| DISCOVER | `inspector/qtrust_inspector/scanner.py`, `pqc.py` | `COMPLETE` |
| INVENTORY | CycloneDX CBOM emission | `COMPLETE` |
| CLASSIFY | NIST IR 8547 / CNSA 2.0 / FIPS / NIS2 / FISMA scoring | `COMPLETE` |
| PRIORITIZE | Planner risk ranking (GNN path) | `COMPLETE` |
| PLAN | `qtrust_planner` sequencing, outcome-optimised | `COMPLETE` |
| REMEDIATE | **Guidance only — no automated remediation** | `PARTIALLY COMPLETE` |
| VERIFY | `assessment-verifier.ts`, 8 verdicts, fail-closed | `COMPLETE` |
| ATTEST | Certification bundle + Base L2 anchor | `COMPLETE` |
| MONITOR | Indexer + Prometheus alert set | `COMPLETE` |

**REMEDIATE is the honest gap.** Q-Trust plans migrations; it does not perform
them. There is no code that rotates a key, reissues a certificate or rewrites a
TLS config. That is a defensible product boundary — automated crypto
remediation is high-blast-radius — but it must be described as a boundary, not
as a missing feature someone forgot.

## 2. Time to first result

The demo stack needs no `.env` and no external account:

```bash
docker compose -f docker-compose.demo.yml up -d --build
```

For a local, non-Docker result, the pilot script runs the whole path — scan →
CBOM → on-chain registration → threat analysis → planner → attestation →
verification — against a local chain:

```bash
python pilot/run_pilot.py
```

`pilot/run_pilot.py` refuses to start without `QTRUST_DEPLOYER_PRIVATE_KEY`
and exits with an explicit message telling you to use the Anvil dev key
**only** against `127.0.0.1:8545`. That refusal is deliberate good design: it
prevents the exact mistake of pointing a well-known dev key at a public RPC.

## 3. The two friction points

**3.1 Foundry is not on `PATH`.** Contracts cannot be built without it, and the
failure mode is an opaque `forge: command not found` rather than a helpful
message. `AGENTS.md` documents the fix:

```bash
export PATH="$HOME/.foundry/bin:$PATH"
```

**3.2 Migration 004 does not apply itself.** Postgres init scripts run only on
an empty data directory. On an existing volume the enterprise RBAC expansion
silently does not happen. See `DEPLOYMENT_GUIDE.md` §3.

## 4. What a user gets at the end

- A CBOM (`out/cbom.json`) — CycloneDX-conformant, consumable by other tooling.
- A risk assessment scored against the frameworks a compliance customer is
  actually audited on.
- A sequencing plan with measured accuracy, not a heuristic ordering.
- A **signed** certification bundle and an on-chain anchor.
- A public verification page (`/v`, `/v/[id]`) that works with **no wallet and
  no JavaScript-dependent content** — a third party can check the claim without
  trusting the vendor.

That last point is the product's real differentiator, and it is structurally
hard for a competitor to copy: it requires being willing to publish proofs that
can fail.

## 5. Quality gates already in the product

- **Verifier is fail-closed** — eight verdicts in `assessment-verifier.ts`;
  unknown or malformed input yields a non-valid verdict rather than a pass.
- **ML honesty is enforced in code** — `method="ml"` is emitted only for real
  transformer inference; the hash fallback is labelled `"ml-fallback-hash"`.
  This prevents the most common integrity failure in this product category:
  a degraded path silently reporting itself as the good one.
- **Accessibility** — axe-gated in CI at two viewports; `prefers-reduced-motion`
  has a global kill-switch.
- **Performance budget** — LCP ≤ 1.5s and CLS ≤ 0.1 on the home page.

## 6. Readiness verdict by audience

| Audience | Ready? | Blocker |
|---|---|---|
| Security engineer evaluating the scanner | **Yes** | None — MIT, one command |
| Engineer deploying the full stack | **Yes** | Foundry on `PATH`; fresh volume for 004 |
| Team needing an audited product | **No** | No third-party security audit — see `SECURITY_ASSESSMENT.md` |
| Regulated buyer needing a compliance attestation of *Q-Trust itself* | **No** | SOC 2 / ISO 27001 not held and not started |
| Buyer needing SLAs | **No** | No support tier, no on-call rotation |

## 7. What would move this from ready-to-evaluate to ready-to-buy

1. A third-party security audit of the attestation path. **REQUIRES EXTERNAL VALIDATION.**
2. One real customer estate run end to end, with their permission to describe it.
3. A support and SLA definition, even a modest one.
4. Migration 004 applied to a live database with a tested rollback.

None of these is a code problem. All four require a human with authority this
mission does not have.

## 8. Summary

| Dimension | Status |
|---|---|
| Core loop (discover → attest → verify) | `COMPLETE` and measured |
| Remediation automation | `PARTIALLY COMPLETE` — guidance only, by design |
| Self-serve first result | `COMPLETE` — no `.env`, no account |
| Operational monitoring | `COMPLETE` — six alerts, three runbooks |
| Third-party audit | `NOT STARTED` — `REQUIRES EXTERNAL VALIDATION` |
| Customer validation | `NOT STARTED` — no paying customer |
