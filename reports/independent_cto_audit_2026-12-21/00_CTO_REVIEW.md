# Independent CTO Review — Q-Trust (2026-12-21)

**Author role:** independent CTO / principal architect / security researcher / AI
evaluator / product strategist. **Not** the implementing agent.
**Repo:** `C:\Users\shubh\Qtrust`, branch `feat/factory-saas-hardening` (HEAD
`f5cc56f`, plus live uncommitted Stage-8 hardening work by OpenCode).
**Snapshot time:** 2026-12-21 ~23:50 IST. **The working tree was being edited
while this audit ran** — findings marked `[live]` were re-verified at 23:50 and
must be re-checked before merge.

This file is the master specification. Supporting detail lives beside it:
`01_PQC_STANDARDS_COMPLIANCE.md`, `02_AI_MODEL_DATASET_EVALUATION.md`,
`03_MARKET_PRODUCT_STRATEGY.md`, `04_SECURITY_THREAT_MODEL.md`,
`05_STARTUP_READINESS.md`.

Method: read the tree; ran the test suites; verified HF artifacts; checked every
headline claim against code/artifacts. I distinguish **verified**, **observed**,
**hypothesis**, and **recommendation**. Nothing here was taken on trust from the
project's own scorecards.

---

## 0. One-paragraph verdict

Q-Trust is an unusually strong *assurance* project (real contracts, honest
leakage-corrected ML research, real datasets, real packages) wearing a *SaaS
product* jacket that is still mostly in-memory scaffolding. The research and
attestation core is defensible. The new Stage 1–7 enterprise SaaS layer is
functionally ambitious but has **one live authorization-invariant breach**, **an
ML microservice that cannot load its model as configured**, **several
cryptographic-taxonomy correctness bugs that produce wrong compliance verdicts**,
and **a pricing/store architecture that contradicts the documented business
model**. None of these is fatal; all are fixable before merge. The single
highest-ROI fix is the proxy-policy invariant breach (CTO-A).

---

## 1. What already exists (verified inventory)

| Area | State | Evidence |
|---|---|---|
| Backend API | Fastify 5, ~60 source files, 47 route/service modules | `backend/src/` |
| Backend tests | 45 files / **519 tests** in my run | vitest, §2 |
| Frontend | Next.js 16, ~60 routes/route files, same-origin proxy | `frontend/src/app/` |
| Frontend tests | 46 files / **343 tests** in my run | vitest, §2 |
| Contracts | 11 Solidity contracts in `contracts/src`, **234 `function test`** | `contracts/` |
| Foundry | **not installed in this environment** → contract suite unverified here | `which forge` empty |
| Inspector CLI | `inspector/` (CBOM/SARIF scanner, ACVP vectors) | `inspector/`, `inspector/data/acvp` |
| `qtrust_ai` | 42 modules incl. discovery/code_detector, data_split, corpus_hygiene | `qtrust_ai/` |
| ML artifacts | v1–v5 training reports, `eval_leakage_audit.json`, `eval_dedup_v4.json`, ensemble scores | `qtrust_ai/artifacts/` |
| Datasets | **not in working tree** — `qtrust_data/` has 15 files, rest is `.gitkeep`; data lives on HF | `find qtrust_data -type f` |
| HF model (linked by mission) | `KRISHNAPURI/q-trust-codebert` = **legacy v1** (leaky; superseded) | web check 2026-12-21 |
| HF model (model of record) | `KRISHNAPURI/q-trust-crypto-detector` (v4, clean F1 0.9205 dedup) | web check |
| HF corpus | `KRISHNAPURI/q-trust-code-corpus-v4` (17,171 files / 58 repos, **regex weak labels**) | web check |
| HF datasets | `KRISHNAPURI/q-trust-datasets` (10 subsets; RiskBench/outcomes/temporal are **SYNTHETIC_DEMO**) | web check + `DATASETS.md` |
| Stage 1–7 SaaS | dependency-discovery, crypto-identifier, pqc-readiness, ai-migration, ml-inference, tenant-store, RBAC, billing, KMS | commit `f5cc56f` |
| Stage 8 hardening (live) | billing/KMS fail-closed, webhook secret, `enterprise-config.ts`, tenant proxy class | uncommitted diff, §2 |
| Factory state | `.ecc/project-state.md` with F-01..F-14 | read |

---

## 2. What actually works (empirically run, not claimed)

Commands I ran on the snapshot:

| Check | Command | Result (observed) |
|---|---|---|
| Backend full suite | `npx vitest run` (backend) | **1 failed / 516 passed / 2 skipped** at 23:47. The failure was OpenCode's own `security-hardening.test.ts` (`expected null to be undefined`). |
| Backend security test re-run | `npx vitest run tests/security-hardening.test.ts` | **8 passed** at 23:50 — OpenCode fixed the test between runs. Full suite **not** re-run after. |
| Frontend full suite | `npx vitest run` (frontend) | **5 failed / 338 passed** at 23:47 (tenant proxy class not yet landing). |
| Frontend targeted re-run | `api-route-policy.test.ts` + `route.test.ts` | **9 passed** and **83 passed** at 23:50 — the tenant classification landed live. Full suite **not** re-run after. |
| Python | `python -c "import torch"` | **ModuleNotFoundError** → Python suite still unverifiable here (F-13). |
| Contracts | — | forge absent → **unverified**. |

What this means honestly:
- **Verified working:** the Stage-8 fixes F-01 (paid onboarding blocked),
  F-02 (checkout cannot self-activate paid), F-03 (KMS verify resolves the
  registered key, not envelope-embedded keys), F-04 (tenant proxy class, after
  the live edit), F-05 (compose/env fail-closed), F-09 (PowerShell cache
  gitignored). Their tests pass in isolation.
- **Not re-verified after the final live edits:** the full backend and frontend
  suites (they were green-minus-one at 23:47 before the last edits). OpenCode
  must re-run and paste the summary.
- **Never verified in this environment:** contracts (forge), Python ML/planner
  (no torch/venv). Any "done" claim on those is unproven to me.

---

## 3. What is incomplete (open gaps)

| ID | Gap | State / evidence |
|---|---|---|
| CTO-A | **Proxy-policy invariant breach** | `/v1/ai/codebert/classify`, `/v1/ai/dependencies/analyze` (requireApiKey) and `POST /v1/scan/dependencies` (requireApiKey) sit under `public-compute` policy (`api-route-policy.ts:150-152`); proxy attaches server admin key on `public-compute` (`route.ts` `forwardedHeaders`). **Anonymous callers reach requireApiKey routes with the admin key.** Violates AGENTS.md invariant #1. `[live]` |
| CTO-B | **ML inference cannot load in compose** | `ml-inference/requirements.txt` has no `torch`; Dockerfile/compose set no `QTRUST_CODEBERT_ONNX_PATH`; `_load_model()` falls back to `AutoModelForSequenceClassification` which needs torch → runtime `unavailable`, `/predict` 503. Model revision `main` unpinned. ML API auth **fail-open** when key empty. |
| CTO-C | **Wrong calibration temperature for v4** | `ml-inference/app.py`/Dockerfile ship `T=1.2142` — that is `calibration.json` (v1-era, n=2415). v4's own file is `calibration_v4.json` → **T=1.841566**, and v4 calibrated ECE is **0.388** (poor). |
| CTO-D | **Crypto taxonomy correctness bugs** | ECDH/P-256 classified as ECDSA (signature) by regex ordering; `secp256r1`/`prime256v1`/`secp384r1` unresolved; `RSA-OAEP-256` key-size misparse can be marked broken; **unknown algorithm counts as NIST IR 8547 PASS**. §4. |
| CTO-E | **Readiness/compliance model errors** | Mosca/HNDL applied to signature-only algorithms; `EU_DORA "compliant"` invented from `readinessScore>=70`; empty estate scores 100/"compliant"; risk constants undocumented. |
| CTO-F | **Billing webhook integrity** (F-07) | HMAC verified over `JSON.stringify(request.body)`, not raw bytes; no timestamp/idempotency/replay protection. |
| CTO-G | **Audit trail mislabels JWT callers** | Audit plugin logs enterprise-JWT requests as `auth:"anonymous"` (observed in server logs during the security test). |
| CTO-H | **No backend↔policy cross-check test** | Policy test checks a manual list + UI-referenced endpoints, not "every backend `requireApiKey` route is `operator`". This is why CTO-A slipped through. |
| CTO-I | **Pricing/product contradiction** | `billing.ts` `PLAN_CATALOG` = $299/$1499 tiers; `BUSINESS_MODEL.md` rejects per-seat SaaS and states "no paying customer yet"; checkout is simulated (F-12). |
| CTO-J | **Two competing account-creation endpoints** | `POST /v1/enterprise/auth/register` and `POST /v1/billing/onboard` both create user+org; no email verification; both inherit only the global 120/min limit. |
| CTO-K | **Local ML/data eval not reproducible from repo** | `qtrust_data/` and datasets absent; `eval_dedup_v4.json` points at an absolute path on another machine (`C:\Users\Devesh tiwari\...`). |
| CTO-L | **Implementer edited canonical invariants** | OpenCode modified `AGENTS.md` invariant #1 to add the `tenant` class. Defensible design, but the source-of-truth invariants were changed by the implementer without an owner decision/ADR. |
| F-06 | `TenantStore` fully in-memory | `tenant-store.ts` Maps; `withTenantTransaction`/Postgres migrations unused → data loss, no multi-instance. Blocks real SaaS. |
| F-11 | KMS global + rotation ephemeral | One global keyId; `rotateKey()` derives from `randomBytes(32)` not the master → rotated keys vanish on restart. |
| F-13 | Python suite unverifiable | no venv/torch here. |

---

## 4. What is technically incorrect (specific defects + root cause)

**CTO-A — proxy invariant breach (HIGH).** `frontend/src/lib/api-route-policy.ts:150-152`
marks the whole `/v1/ai/` prefix and `/v1/scan/dependencies` as `public-compute`.
`backend/src/routes/ai-migration.ts:66,79` and `backend/src/routes/dependencies.ts:48`
gate two `/v1/ai/*` routes and `POST /v1/scan/dependencies` with `requireApiKey`.
`frontend/src/app/api/[...path]/route.ts` attaches `serverApiKey()` on every
`public-*` route. Result: the proxy lends the server admin key anonymously to
routes the backend meant to protect — the exact S-1 failure class invariant #1
exists to prevent. Only `/v1/ai/recommendations` and `/v1/ai/migrate/assist` are
actually backend-open.
*Fix:* make the two AI routes and `POST /v1/scan/dependencies` `operator`
(keep GET `/v1/scan/dependencies/ecosystems` public-read), and add CTO-H.

**CTO-D — taxonomy bugs (HIGH, product-correctness).**
- `TAXONOMY` is first-match-wins; the `ECDSA` entry regex includes `p-?256|p-?384|p-?521`
  and precedes the `ECDH/X25519` entry → `"ECDHE-P256"` / `"ECDH P-256"` resolves
  to **ECDSA (signature)** instead of KEX. Wrong primitive → wrong HNDL priority
  (KEX should carry the higher Mosca/HNDL risk).
- `secp256r1`, `prime256v1`, `secp384r1`, `secp521r1`, `brainpoolP256r1` match no
  entry → returned as `unknown` (major TLS/enterprise label coverage hole).
- `extractKeySize` takes the first number in the string: `"RSA-OAEP-256"` or
  `"RSA-PSS-SHA256"` extracts `256` → `keySizeBits<2048` → the "broken classical"
  downgrade fires on a perfectly strong RSA-2048+ algorithm.
- `pqc-readiness.ts`: `if (!identified.quantumVulnerable) nist8547Pass += 1` — an
  `unknown` algorithm has `quantumVulnerable=false`, so **unknowns are scored as
  NIST IR 8547 compliant** (false compliance pass).
- ML-KEM/ML-DSA `keySizeBits` are filled with NIST security-category bits, not
  key sizes; SLH-DSA has no parameter sets, so the CNSA-approved
  `SLH-DSA-SHA2-256s`/`SHAKE-256s` are not recognised.
*Fix:* restructure to (a) explicit algorithm key, (b) word-boundary + adjacent-key
parsing, (c) ECDH/KEX rules before signature rules, (d) unknown ⇒ `at_risk`
(never compliant), (e) add a golden-table test with ~40 real labels.

**CTO-E — readiness/compliance model (MEDIUM-HIGH).**
- Mosca `X+Y>Z` governs *confidentiality* (HNDL). Applying `moscaBreach` to
  signature-only algorithms overstates HNDL for signatures; signatures have a
  forgery-after-CRQC deadline, not a harvest-now deadline. Split the two.
- `EU_DORA` status is invented from `readinessScore>=70`; DORA does not define a
  PQC readiness threshold. Presenting "EU_DORA compliant" is a fabricated
  regulatory mapping. *Fix:* mark all framework rows as "internal heuristic
  mapping, not a legal compliance determination" and remove synthetic thresholds
  for frameworks without deterministic criteria.
- Empty estate: `totalAssets===0 ⇒ readiness 100 / "compliant"`. Should be
  "no data / N/A", never compliant.
- Risk constants (92/82/70/68/35/10/5) and `effortDays/220` are undocumented
  heuristics. Publish the formula and label it heuristic.

**CTO-C — ML metric/claim mismatch (MEDIUM, honesty).**
`0.9205` is the **ensemble** F1 at gate 0.50 (E-16). The microservice runs the
**transformer alone** (ML-alone F1 0.9047 per E-16) and applies v1's temperature
1.2142. Either run the ensemble or report ML-alone metrics. Do not let the model
card, the microservice, and the ensemble claim be interchangeable.

**CTO-G — audit label (MEDIUM).** The audit log stamped enterprise JWT requests
as `"auth":"anonymous"`. Fix the audit plugin to read `request.enterpriseUser`
(JWT subject/org/role) so forensic logs are truthful.

**CTO-F — webhook (MEDIUM).** Verify HMAC over the raw request body captured
before JSON parsing; add a timestamp header + idempotency key with a TTL cache
(the webhook fires on subscription state, so replay is financially relevant once
a provider exists).

**CTO-B — ML service load path (HIGH for the AI feature).** Even after fixing
temperature, the compose stack will not load the model (no torch, no ONNX path).
Set `QTRUST_CODEBERT_ONNX_PATH` to the downloaded `onnx/model.onnx`, pin the
model revision to a commit SHA + record a hash, and fail closed if
`QTRUST_ML_API_KEY` is empty in production.

**CTO-I — pricing contradiction (MEDIUM).** Reconcile `PLAN_CATALOG` with
`BUSINESS_MODEL.md` and `/pricing` before any of it is user-visible. One source
of truth; until the owner approves pricing, keep paid tiers explicitly
"not purchasable".

---

## 5. What must be implemented (prioritized backlog with acceptance criteria)

**P0 — before merge / anything public**
1. **Fix CTO-A** and add **CTO-H** cross-check test:
   *Acceptance:* a test enumerates every backend route registered with
   `requireApiKey` and asserts `classifyEndpoint(path, method) === "operator"`;
   it fails if any `requireApiKey` route is `public-*`, and passes for the fixed
   `/v1/ai/*` + `/v1/scan/dependencies` map.
2. **Fix CTO-D** with a golden taxonomy test (≥40 real-world labels incl.
   `ECDHE-P256`, `secp256r1`, `RSA-OAEP-256`, `SLH-DSA-SHA2-256s`,
   `ML-KEM-768`, `AES-256-GCM`), asserting canonical name, primitive, category,
   and compliance flags. Unknown ⇒ not compliant. *Acceptance:* the named cases
   return the correct primitive and `nist8547` pass-count excludes unknowns.
3. **Fix CTO-E** (signature vs KEM Mosca split; unknown/empty = N/A; DORA row
   relabelled heuristic). *Acceptance:* unit tests for an ECDHE-only estate vs an
   ECDSA-only estate vs an empty estate.
4. **Fix CTO-B/CTO-C** in `ml-inference`: correct T (or drop the "calibrated"
   claim), pin revision + hash, ONNX path wired, fail-closed auth, and the
   service reports transformer-only metrics or runs the ensemble. *Acceptance:*
   `docker compose up ml-inference` reaches `/health` `loaded:true` and `/predict`
   returns 200; a test asserts the temperature equals the v4 artifact value.
5. **Re-run and attach** full backend + frontend suites after the latest edits;
   run contracts (forge) and Python (venv with torch/pytest) somewhere and
   paste results. No "done" without green evidence.

**P1 — before any customer can rely on it**
6. **CTO-H / CTO-G / CTO-F** (cross-check test, truthful audit auth, raw-body
   webhook + replay protection).
7. **F-06**: Postgres-backed `TenantStore` using the existing migrations + RLS,
   or explicitly downgrade the SaaS claims to "single-instance demo". Add a
   restart-persistence test.
8. **F-11**: persist KMS key material (wrapped by master) so rotation survives
   restart; scope keys per tenant or document a single-tenant boundary.
9. **CTO-J**: unify registration (one endpoint), add email verification + tighter
   per-route limits on login/register/onboard, and add `jti`/revocation or short
   TTL + refresh for enterprise JWTs.
10. **CTO-I**: single pricing source of truth; keep paid tiers non-purchasable
    until a real provider + webhook exist (owner gate F-08/F-12).

**P2 — competitiveness (see `03_MARKET_PRODUCT_STRATEGY.md`)**
11. Public, reproducible **CBOM/eval benchmark** and a **human-reviewed gold
    label set** (the evidence says regex-label noise is the binding ML constraint).
12. **Certificate/attestation enterprise packaging**: SAML/OIDC SSO, SCIM,
    audit export, SLA — the things regulated buyers require before pilots.
13. **One-command hero + live telemetry data asset** (the OSS playbook Q-Trust
    is closest to but hasn't executed).

---

## 6. What would make Q-Trust significantly more competitive

1. **Lead with assurance, not "AI".** The defensible, rare assets are the
   on-chain attestation fabric and the honest validity/evaluation methodology.
   The ML is a *supporting* layer with a clean 0.92 F1 and a documented local
   optimum. Sell attestation + evidence + sequencing; keep ML claims modest and
   artifact-cited. (Competitors: IBM QSMO consulting-locked, SandboxAQ discovery
   breadth, CBOMkit PoC — see `03`.)
2. **Close the enterprise-readiness gaps that block pilots:** real persistence
   (RLS/Postgres), SSO/SCIM, per-tenant KMS, SOC2-shaped audit export. None of
   these is novel work; all are what a CISO signs off on.
3. **Turn the dataset honesty into a moat:** publish a de-duplicated, human-
   reviewed gold set + reproducible benchmark harness. That is the only
   evidence-backed lever left on ML (E-14..E-19 all say data/labels, not more
   epochs/size).
4. **Make compliance claims legally safe.** Replace fabricated framework verdicts
   with "gap analysis mapped to <standard>, not a compliance determination".
   This protects the brand's "honest metrics" differentiator.
5. **Execute the OSS distribution playbook** (Trivy/Semgrep pattern): one-command
   hero, public telemetry, named-user wall. The repo already has the pieces
   (PyPI, GitHub Action, live demo); they are not front-and-center.

---

## 7. Independent approval

**Verdict: DO NOT MERGE / DO NOT EXPOSE PUBLICLY until P0 items 1–5 are done
and re-verified.** The Stage-8 hardening direction is correct and several fixes
(F-01/02/03/05/09) are verified working; but CTO-A is a live
authorization-invariant breach, CTO-B means the flagship ML path does not run as
deployed, and CTO-D/E produce wrong compliance output. All are bounded, testable
fixes. I approve the **direction**; I reject **current readiness** pending the
P0 acceptance criteria above.

*This document is read-only w.r.t. OpenCode's code; only new files under
`reports/independent_cto_audit_2026-12-21/` were added. No commits, pushes,
merges, or deployments were made.*
