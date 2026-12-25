# Startup Readiness Assessment (independent)

**Snapshot:** 2026-12-21. Evidence-based, not motivational. I separate what is
**real**, what is **claimed**, and what a startup still needs to be fundable /
sellable.

---

## 1. Readiness scorecard (my independent view)

| Dimension | Verdict | Basis (verified) |
|---|---|---|
| Research & methodology | **STRONG** | paper/ validity theory, leakage-corrected ML, E-01..E-19 honest negatives |
| Open-source tooling | **STRONG** | `qtrust-inspector`, `qtrust-sdk` on PyPI, GitHub Action, SARIF, ACVP vectors |
| Smart contracts / attestation | **STRONG (testnet only)** | 11 contracts, 234 tests (not run here — forge absent); testnet deploy; mainnet absent |
| Verifier / evidence methodology | **STRONG** | fail-closed verdicts verified in code |
| Datasets | **REAL + honestly labelled** | HF v4 corpus; synthetic demos marked; **not in repo** |
| New SaaS layer (Stages 1–8) | **PARTIAL / NOT READY** | in-memory store, ephemeral KMS, one live auth breach, ML service can't load, taxonomy bugs |
| Product coherence | **WEAK** | pricing contradicts business model; tier features not backed by code; simulated checkout |
| Market validation | **UNVALIDATED** | no customer interviews / paid commitment evidence in repo (factory Stage 2 blocked) |
| Deployment | **SCRAPPY** | tunnels + operator machine; no staging SLA; no persistent multi-instance |
| Security posture | **IMPROVING, NOT CLOSED** | Stage-8 fail-closed good; S-1 live; no pentest |
| Team/ops | **unknown** | solo-looking repo cadence; bus factor risk |

Overall: a **credible technical founding asset** with **pre-seed / grant / hackathon
readiness** and **not-yet enterprise-sellable software**. The honest-metrics brand
is an asset only if it survives the new SaaS claims (see §3).

---

## 2. What a customer can actually buy today

- **Yes:** free/open scanner (CBOM/SARIF), developer SDK, verification of
  manifests/attestations, self-serve dependency scan + engine endpoints.
- **No (not real yet):** multi-tenant SaaS with durable data, paid plans,
  "dedicated Postgres RLS", "zero-downtime KMS rotation / HSM integration",
  SLA, SSO. Currently simulated or in-memory.
- **Not safe yet:** any "compliance determination" output from the new engine
  (taxonomy/regulatory defects CTO-D/E).

---

## 3. Top startup risks (ranked by likely damage)

1. **Credibility risk from over-claiming the new SaaS** — advertising RLS/KMS/
   paid tiers that don't exist contradicts the whole "honest metrics" brand. This
   is worse than not having the feature. → strike or implement the claims.
2. **Wrong-output risk** — a CISO getting a false "NIST IR 8547 compliant" on an
   unknown algorithm (CTO-D) destroys trust instantly. Fix taxonomy before any
   enterprise demo.
3. **Security incident risk** — S-1 admin-key lending + in-memory auth is a
   breach waiting for a public URL. Don't expose the SaaS surface publicly yet.
4. **Bus factor / environment reproducibility** — Python/ML/contract suites not
   runnable in the current environment (no forge, no torch) and data lives off
   repo → only this machine can prove the numbers. Add CI + a dev container.
5. **Market risk** — IBM/SandboxAQ breadth and sales muscle; Q-Trust must win on
   the *evidence/attestation* wedge, not on being a better scanner.
6. **Regulatory-claim risk** — fabricated "EU DORA compliant"/thresholds.

---

## 4. What to do next (sequenced, realistic)

**Now (before merge/public):**
- Fix CTO-A + add policy↔backend cross-check test (CTO-H).
- Fix taxonomy/readiness correctness (CTO-D/E) with golden tests.
- Fix ml-inference load path + correct v4 temperature + pin revision (CTO-B/C).
- Re-run all suites incl. contracts (forge) + Python (venv) and record evidence.
- Strike unbacked SaaS tier claims; one pricing source of truth (human gate).

**Next (to become sellable to a design partner):**
- Postgres + RLS persistence (F-06), durable per-tenant KMS (F-11), SSO/SCIM,
  truthful audit auth (CTO-G), webhook raw-body + replay (F-07), cross-tenant
  tests, tighter auth limits; then a real payment provider + webhook (owner gate).
- Reproducible `make eval` + human-reviewed label pilot (the only ML lever).

**Then (growth):**
- One-command hero + public telemetry data asset + named design partners.
- Publish the evidence-first story (OMB M-26-15 / DORA phased-plan-with-evidence).
- Mainnet (owner-authorized) only after testnet evidence + audit.

---

## 5. Fundability / positioning (independent take)

- **Grant / public-goods / hackathon:** already competitive — real artifacts,
  real contracts, honest metrics, working packages. Lead with attestation fabric
  + validity methodology + real datasets.
- **Pre-seed:** fundable on the team + the attestation/evidence wedge **if** the
  SaaS layer is made honest (persistence, SSO, no over-claim) and 3–5 design
  partners validate the "prove migration with evidence" need.
- **Avoid claiming:** "self-serve multi-tenant enterprise SaaS" until F-06/F-11
  and SSO exist; "AI migration" as the headline; any regulatory "compliance"
  verdict from the heuristic engine.

---

## 6. Startup readiness acceptance criteria

1. A dated, honest README/pricing that lists only capabilities with a passing
   test or a deploy artifact (no in-memory claims sold as durable).
2. CI green for backend, frontend, contracts (forge), Python (pytest+torch) on a
   clean checkout / dev container — reproducible off one machine.
3. A design-partner validation note (human gate) with real questions/answers;
   no fabricated traction metrics.
4. Threat-model P0 items (S-1/S-2/S-4/S-5/S-9) closed with tests.
5. One master document mapping every headline number to its artifact path
   (`verify_metric_consistency.py` extended to the new SaaS/ML claims).

---

## 7. Final independent CTO recommendation

- **Approve:** the research/attestation core and the Stage-8 hardening direction.
- **Reject (for now):** merge/public exposure/enterprise sales of the new SaaS
  surface until P0 fixes are implemented and re-verified.
- **Single next action for OpenCode:** close **CTO-A (proxy invariant) + CTO-H
  (cross-check test)** and **CTO-D (taxonomy golden test)** first — these are the
  smallest changes that remove the largest correctness/authorization risk. Then
  the ml-inference load-path fix (CTO-B/C).
