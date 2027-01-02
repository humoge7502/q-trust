# Q-Trust — DeFy'27 Readiness (Mission 2027)

**Track:** TRK-02 Public Goods — FROZEN
**Concept:** Certificate Transparency for the Post-Quantum Transition (FROZEN — unchanged)
**Event:** DeFy'27, 9–10 January 2027, VIT Chennai. Round 1 cleared.
**Audit date:** 2027-01-02

## 1. Three principal differentiators (verified state)

### Differentiator 1 — Trustless public certificate verification

- **Offline verifier:** `python -m qtrust.bundle <bundle.json>` verifies
  structure → SHA-256 content digest → sorted-pair Merkle root over evidence
  leaves → Ed25519 signature against `did:key` → validity window, **fail-closed**.
  This session fixed the blocker that crashed the verifier without `web3`
  (`fix/sdk-offline-verifier`, commit `0447ce95`).
- **Executed proof:** verifier exit 0 with all 5 checks true; single-field
  tamper flips `valid` to false with `digest mismatch — bundle contents were modified`.
- **Public verifier UI:** `/certify` page + `POST /v1/certify/verify` exist in
  repo (not re-run in this session — no live server started).
- **Backend verifier invariants:** `assessment-verifier.ts` fail-closed verdicts
  (VALID / INVALID / EXPIRED / REVOKED / SUPERSEDED / INCOMPLETE / UNSUPPORTED /
  UNVERIFIABLE) documented in `AGENTS.md`.

### Differentiator 2 — Reproducible cryptographic supply-chain audit

- `inspector/` emits CycloneDX 1.7 CBOM + SARIF 2.1 + risk/compliance.
- `hackathon/demo/build_estate.py` builds a real crypto estate (24 files);
  `run_demo.py` scans it (20 assets, 20 critical), scores, complies
  (NIST 61.5%, CNSA 0.0%), plans (28 engineer-days, $33,600 at $1,200/day),
  attests (21 evidence leaves, Merkle root, Ed25519 signed bundle), verifies,
  and tamper-tests. **Executed this session: exit 0.**
- `.github/workflows/pqc-scan.yml` self-scans the repo weekly.

### Differentiator 3 — AI / migration intelligence

- Detector of record: CodeBERTa v4 clean repo-disjoint F1 **0.9205** (n=1,779,
  P 0.9264 / R 0.9146); legacy v1 0.9395 is leaky (87.63% overlap) and not
  quoted as generalization.
- Planner GNN v3 + RL artifacts present in `planner/results/` (`real_cbom_loo_42.json`,
  `outcome_loo_42.json`, `benchmark_v3.json`).
- **Honesty boundary:** no Adaption-trained remediation classifier exists in
  the repository yet; the mission's Adaption requirement remains **unbuilt**
  (documented in RESIDUAL_RISKS). Do not claim Adaption integration.

## 2. Two demos

1. **Offline demo (venue-wifi-independent) — WORKING:**
   `python hackathon/demo/build_estate.py` → `python hackathon/demo/run_demo.py`
   → `cbom.json`, `bundle.json`, `evidence.html`, tamper test; verify with
   `cd sdk && python -m qtrust.bundle ../hackathon/demo/out/bundle.json`.
   Fixed this session to run without `web3`.
2. **Base Sepolia live demo — NOT EXECUTED this session** (requires funded
   relayer key + authorized testnet transaction). Previously reported Base
   Sepolia addresses in `deploy/STATUS.md`; not re-verified.

## 3. Judge Q&A readiness (honest answers)

| Question | Evidence-backed answer |
|---|---|
| Why does Q-Trust need blockchain? | Tamper-evident, publicly auditable evidence-root anchoring + Merkle-revocation registry independent of the issuer's database (EvidenceRegistry / RevocationAnchor on Base). |
| Why Base? | Low-fee L2 with EVM/EIP-712 support (ADR-0001); testnet deployment exists. |
| Why is this a public good? | Offline verifier + open scanner + public verification endpoints let any auditor check claims without paying or trusting Q-Trust; TRK-02 frozen scope. |
| Why better than a conventional CBOM? | Adds signed, offline-verifiable evidence bundle (digest + Merkle + Ed25519), on-chain anchor, revocation/supersession lifecycle, and fail-closed assessment verifier. |
| What prevents certificate forgery? | Ed25519 signature over canonical JSON, pinned `trust_anchor_did`/`trust_anchor_dids`, Merkle root over record digests, digest mismatch detection; trusted-issuer enforcement (QT-66 fix). |
| Can Q-Trust manipulate verification? | Offline verifier needs only public pin key and the bundle; tampering any field fails digest+Merkle+signature; clients pin trusted issuer DID. |
| What happens when revoked? | `RevocationAnchor` Merkle root + `REVOKED`/`SUPERSEDED` lifecycle states (QT-106); revocation webhooks (QT-55). |
| Chain reorganisation? | Indexer reorg reconstruction (QT-57, merged #418): keeps creation block, rewinds to minimum affected creation block, replays canonical events. |
| How is the AI evaluated? | Clean repo-disjoint de-duplicated held-out eval (F1 0.9205, n=1779); leakage audit (v1 87.63% overlap flagged); calibration artifact present. |
| Advantage over existing scanners? | Open CycloneDX 1.7 + SARIF + deterministic evidence bundles + certificate lifecycle, not a closed SaaS lock-in. |
| Who pays? | Enterprise orchestration tiers (Free/Pro/Enterprise) — see BUSINESS_READINESS.md; not yet validated with paying customers. |
| Who benefits without paying? | Any auditor/developer: offline verifier, public verify pages, open-source scanner. |
| How does it survive after hackathon? | Open repo + PyPI packages (`qtrust-inspector 2.2.1`, `qtrust-sdk 2.3.1`) + testnet deployment path; sustainability unproven. |
| What was built during 24h event? | To be stated honestly by the team at event time; this audit does not fabricate historical event attribution. |

## 4. Round 2 readiness verdict

- Offline demo: **READY (verified exit 0)**.
- Public trustless offline verification: **READY (verified exit 0)**.
- Live testnet demo: **PENDING owner-funded relayer transaction** (not executed).
- Adaptation/Adaption classifier: **NOT BUILT** (do not claim).
- Frozen TRK-02 positioning and submitted concept: **UNCHANGED**.
