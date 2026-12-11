# DeFy'27 Submission & Pitch Playbook — Q-Trust

**Hackathon:** DeFy'27 (4th Edition, VIT Chennai — The DAO Community × BIC)  
**Round 1 Deadline (Unstop):** December 15, 2026, 11:59 PM IST  
**Round 2 Onsite & Finals:** January 9–10, 2027, Kasturba Auditorium, VIT Chennai  
**Track Positioning:**
- **Primary Strategy (ChatGPT Hackathon Fit Analysis):** **Open Innovation** — *Q-Trust Protocol: Quantum-Safe Trust Layer for Web3 (Discover → Assess → Migrate → Prove)*
- **Alternative Natural Fit:** **Public Goods** — *"Infrastructure, identity, governance and access. The things everything else stands on."*  
*(Pick whichever aligns best with your team's Unstop track strategy — Q1–Q5 below include ready-to-paste copy explicitly tailored for Open Innovation, and all metrics respect strict repo verification gates: clean CodeBERTa v4 held-out F1 = **0.9205** with 0% leakage; 11 Solidity contracts with 8 app-wired UUPS registries already deployed on Base Sepolia + 7-day `TimelockController`.)*

---

## 1. Unstop Round 1 Answers (Copy-Paste Ready — Open Innovation)

### Q1. What problem are you solving?
> *Prompt: Name who has the problem, how they cope with it today and why that falls short.*

Web3 ecosystems rely on elliptic-curve and RSA cryptography to secure wallets, smart-contract permissions, bridges, validators, and RPC infrastructure. Under **Harvest-Now-Decrypt-Later (HNDL)** attacks and looming Cryptographically Relevant Quantum Computers (CRQCs), NIST IR 8547, CNSA 2.0 (2027–2030), and OMB M-26-15 mandate transitioning toward Post-Quantum Cryptography (**ML-KEM**, **ML-DSA**, **SLH-DSA**).  
Today, Web3 protocols and infrastructure teams cope with ad-hoc regex scripts, fragmented spreadsheets, or vendor PDFs that fail in three ways:
1. **Incomplete Discovery:** Classical primitives across smart contracts, manifests, SDKs, and TLS endpoints go unnoticed.
2. **Blind Prioritization:** Teams lack risk-time optimization (Quantum-Risk-Days across dependency graphs) and clear remediation rationales.
3. **Zero Independent Proof:** Organizations claim readiness via un-auditable PDFs instead of tamper-evident cryptographic evidence that counterparties can independently verify without trusting a vendor dashboard.

### Q2. What is your solution?
> *Prompt: Say what you will build and how someone would use it.*

**Q-Trust Protocol** is an AI-powered, blockchain-backed **Quantum-Safe Trust Infrastructure Layer for Web3** — **Discover → Assess → Migrate → Prove**:
1. **Discover & Comply (`/scanner`):** Run `crypto-inspector` (MIT, PyPI `qtrust-inspector`), the GitHub CI gate, or paste code directly in the web snippet scanner (backed by `KRISHNAPURI/q-trust-crypto-detector`, clean repo-disjoint F1 **0.9205** across `KRISHNAPURI/q-trust-datasets`, 17,171 source files). Exports **CycloneDX 1.6 CBOM**, **SARIF 2.1**, and **NIST OSCAL 1.1.2** assessment results.
2. **Outcome-Optimal & AI Remediation Planning (`/scanner` → AI Planner + `POST /v1/advise`):** Our embedded ONNX + exact subset-DP optimizer (`qrd-sim/1.0`) minimizes cumulative Quantum-Risk-Days with a Risk vs. Speed vs. Budget Pareto frontier, paired with an Adaption-compatible AI Remediation Advisor generating rank rationales and copy-ready PQC patches.
3. **Quantum Readiness Passport (`/passport`):** Produces a verifiable project/organization Passport strictly separating *discovered assets*, *assets requiring review*, *planned migration candidates* (never double-counted as completed), *independently verified PQC migrations*, and the *CBOM evidence hash*.
4. **Live NIST PQC Proof Lab (`/pqc-lab`):** Executes real **FIPS 203 (`ML-KEM`)**, **FIPS 204 (`ML-DSA`)**, and **FIPS 205 (`SLH-DSA`)** keygen, encapsulation, signing, and 1-byte tamper rejection alongside classical `Ed25519` and `ECDSA-P256` byte/latency benchmarks.
5. **On-Chain & Offline Verification (`/v`, `/ledger`, `/certify`):** Anchors hash-only commitments via 11 Solidity contracts (8 app-wired UUPS registries already deployed on **Base Sepolia** + `QTrustGovernance` 7-day `TimelockController`), verifies any Asset ID or **Base Sepolia transaction hash** directly via RPC, and issues offline Ed25519 + SHA-256 Merkle certification bundles.

### Q3. How does it fit your track?
> *Prompt: Name one track and explain why your idea belongs there.*

**Track: Open Innovation** *(also strongly aligned with Public Goods).*  
Open Innovation fits Q-Trust because it introduces a brand-new cross-cutting security infrastructure layer for Web3 rather than a conventional DeFi or token app. Q-Trust bridges four domains — code-level AI cryptographic discovery, NIST FIPS 203/204/205 verification proofs, dependency-aware migration optimization, and decentralized Base L2 evidence commitments — to protect foundational decentralized infrastructure against post-quantum transition risks.

### Q4. How does Web3 contribute to it?
> *Prompt: Say what goes on-chain and what would be lost without it.*

**What goes on-chain (Base Sepolia — 11 Solidity contracts, 8 app-wired UUPS upgradeable registries):**
- Private source code and full security logs **never go on-chain**. Only immutable cryptographic commitments and verifiable state transitions are anchored: `AssetRegistry` (`cbomHash` + `metadataURI`), `MigrationRegistry` (`fromAlgorithm → toAlgorithm` verified proofs), `VendorRegistry` (PQC product readiness claims), `AuditRegistry` (independent audit results), `RevocationAnchor` (Merkle revocation roots), and `PolicyCommitment` / `SchemaRegistry` / `TrustAnchorRegistry` governed by a **7-day `TimelockController`** (`QTrustGovernance`), with EIP-712 gasless relayer support.

**What would be lost without Web3:**
Without an open, neutral L2 verification layer, cryptographic migration assertions collapse into vendor-controlled databases where organizations could silently alter historical scans or hide revoked assessments. With Base L2 anchoring, any third party can paste an Asset ID or transaction hash on `/v` (or run `crypto-inspector verify`) to verify provenance, expiry, and revocation independently even if Q-Trust servers disappear.

### Q5. What is its business value and real-world impact?
> *Prompt: Say who pays or benefits, and how it keeps running and grows after the hackathon.*

- **Target Customers:** Web3 protocols (bridges, wallets, L2s), blockchain foundations, exchanges, custody providers, and regulated enterprise engineering teams facing NIST IR 8547 (2030/2035), CNSA 2.0 (2027), and OMB M-26-15 mandates.
- **Open-Core Distribution + Sustainable Revenue (`BUSINESS_MODEL.md`):**
  1. **Free Community Layer:** MIT-licensed scanner (`qtrust-inspector`), GitHub Action, PQC lab, and wallet-free `/passport`, `/v`, `/ledger`, and `/certify` public verifiers drive adoption across ecosystems.
  2. **Validity Reports ($15k–$40k / engagement):** Statistical ceiling & construct-validity audits plus expert-labelling plans for CISOs defending board/regulator readiness metrics.
  3. **Annual Certification Fabric ($60k–$250k / yr by estate):** Validity-gated Ed25519 + Merkle certification bundles anchored on Base L2 with revocation monitoring and OSCAL/CBOM audit exports.
  4. **OEM / Infrastructure API Licensing ($250k+ / yr):** Embedding Q-Trust's outcome planner, Passport API, and verification rails inside security vendors, foundations, and exchange compliance stacks *(target pricing model, no paying enterprise customer claimed yet)*.

---

## 2. Live Hackathon Demo Script (Finals Flow)

1. **0:00–0:45 — Problem & Live Base Sepolia Anchor (`/ledger` & `/v`):**
   - Show the live **Public Trust Ledger** (`/ledger`) with deployed Base Sepolia registries + hash chain, then verify an Asset ID or Base Sepolia transaction hash on **`/v`** without connecting any wallet.
2. **0:45–2:00 — Codebase Discovery, Compliance & OSCAL (`/scanner`):**
   - Run **Scan snippet** on `DeFiVaultBridge.sol` -> show detected `ECDSA-P256`, `RSA-2048`, `ML-KEM-768` -> inspect Risk Scores & NIST/CNSA compliance -> export **NIST OSCAL 1.1.2** / **CycloneDX CBOM**.
3. **2:00–3:15 — Outcome-Optimal Pareto Planner + AI Advisor (`/scanner` → AI Planner):**
   - Click **Pareto & outcome plan** (`POST /v1/plan/objective`) to show Exact Subset-DP QRD reduction + Risk/Speed/Budget Pareto table, then click **AI Remediation Advisor** (`POST /v1/advise`) to show rank rationales & developer PQC code patches.
4. **3:15–4:15 — NIST PQC Verification Lab (`/pqc-lab`):**
   - Run the live benchmark across all 9 algorithms (`Ed25519`, `ECDSA-P256`, `ML-KEM-512/768/1024`, `ML-DSA-44/65/87`, `SLH-DSA-SHA2-128f`), run an interactive `ML-DSA-65` + 1-byte tamper test proving fail-closed verification, and explain our explicit scope boundary (app/attestation signatures vs. L1 secp256k1 EOAs).
5. **4:15–5:00 — Quantum Readiness Passport & Close (`/passport` & `/certify`):**
   - Show **`/passport`** strictly separating discovered assets, planned candidates, and independently verified migrations + downloadable Passport JSON + trust assumptions & `/certify` offline Ed25519 bundle check.

---

## 3. Adaption AI Sponsor Challenge Integration (Optional Sponsor Track)

DeFy'27 offers an Adaption sponsor prize open to all tracks. Q-Trust's backend (`backend/src/services/advisor.ts`, `POST /v1/advise`) is already wired with `ADAPTION_API_KEY`, `ADAPTION_BASE_URL`, and `ADAPTION_MODEL`:
- Right now, it runs cleanly with deterministic NIST/CNSA fallback (`provider: "deterministic-fallback"`).
- At VIT Chennai (once your team claims the free Adaption hackathon credits), fine-tune or host a Q-Trust remediation explainer on Adaption and set those 3 env vars on Vercel backend to switch `POST /v1/advise` seamlessly to `provider: "adaption-ai"`.

---

## 4. Judge Q&A Defense Matrix & Team Split

- **Why blockchain?** Neutral counterfactual auditability: anyone can check asset commitments, revocations, trust anchors, and tx receipts on Base Sepolia even if Q-Trust goes offline.
- **Does ML-DSA protect existing Ethereum EOAs?** **No — and we never claim it does.** ML-DSA / SLH-DSA protect application/attestation envelopes, APIs, and bridges; base EVM accounts remain secp256k1 until protocol/AA upgrades land.
- **Is your detector honest?** Yes — CodeBERTa v4 (`KRISHNAPURI/q-trust-crypto-detector`) scores **0.9205** F1 on a repo-disjoint split (`eval_dedup_v4.json`, 0% leakage), and our Research page publishes why legacy leaky splits (`0.9395`) were superseded.
- **4–6 Member Onsite Role Split:**
  1. Technical Lead (AI, Scanner, Adaption Advisor)
  2. Solidity / Base L2 Contract & Relayer Lead
  3. Frontend Dashboard, Passport & UX Lead
  4. Backend APIs, PQC Lab & Verification Lead
  5. Business Model, Pitch Deck & Live Demo Operator (combine with QA/testing for 4-member teams).
