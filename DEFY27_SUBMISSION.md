# DeFy'27 Submission & Pitch Playbook — Q-Trust

**Hackathon:** DeFy'27 (4th Edition, VIT Chennai — The DAO Community × BIC)  
**Round 1 Deadline (Unstop):** December 15, 2026, 11:59 PM IST  
**Round 2 Onsite & Finals:** January 9–10, 2027, Kasturba Auditorium, VIT Chennai  
**Recommended Track:** **Public Goods** (*"Infrastructure, identity, governance and access. The things everything else stands on."*)

---

## 1. Unstop Round 1 Answers (Copy-Paste Ready)

### Q1. What problem are you solving?
> *Prompt: Name who has the problem, how they cope with it today and why that falls short.*

Every Web3 protocol (wallets, bridges, RPC nodes, rollups), fintech, and regulated enterprise today relies on RSA, ECDSA (`secp256k1` / P-256), and TLS 1.2/1.3. Under **Harvest-Now-Decrypt-Later (HNDL)** attacks and looming Cryptographically Relevant Quantum Computers (CRQCs), NIST IR 8547, CNSA 2.0 (2027–2030), and OMB M-26-15 mandate a full transition to Post-Quantum Cryptography (ML-KEM, ML-DSA, SLH-DSA).  
Today, teams cope with fragmented regex scripts, manual spreadsheets, or expensive consulting PDFs that:
1. **Miss cryptographic usage** buried across polyglot codebases, smart contracts, manifests, and TLS endpoints;
2. **Sort remediation blindly** instead of minimizing cumulative quantum exposure over time; and
3. **Produce un-auditable PDF claims** that auditors, regulators, or counterparties cannot independently verify without trusting the vendor.

### Q2. What is your solution?
> *Prompt: Say what you will build and how someone would use it.*

**Q-Trust** is an end-to-end, verifiable Post-Quantum Cryptography (PQC) migration and attestation protocol: **Scan → Score → Optimize → Attest → Verify**.
1. **Discover:** Run `crypto-inspector` (PyPI `qtrust-inspector`), the GitHub Action (`cbom-action`), or paste code in the web scanner to detect classical/PQC primitives across 12+ languages (backed by our open CodeBERTa v4 detector `KRISHNAPURI/q-trust-crypto-detector`, F1 0.9205 on a 0%-leakage repo-disjoint split, and `KRISHNAPURI/q-trust-datasets`, 17,171 source files).
2. **Comply & Export:** Score exposure against NIST SP 800-131A and CNSA 2.0, exporting **CycloneDX 1.6 CBOM**, **SARIF 2.1**, and **NIST OSCAL 1.1.2** assessment packs.
3. **Plan (Outcome-Optimal + Pareto):** Our embedded GNN/ONNX + exact subset-DP planner (`qrd-sim/1.0`) orders migrations to minimize cumulative Quantum-Risk-Days (QRD) across dependency graphs and surfaces a Risk vs. Speed vs. Cost Pareto frontier.
4. **Attest & Verify:** Anchor hash-only CBOM commitments, migration steps, and vendor PQC readiness on **Base L2** (11 Solidity contracts — 8 app-wired UUPS upgradeable registries deployed on Base Sepolia plus `QTrustGovernance` 7-day `TimelockController` and EIP-712 gasless relayer), issue offline-verifiable Ed25519+Merkle certification bundles (`/certify`), and let anyone verify claims on the **Public Trust Ledger** (`/ledger` & `/v/[id]`) with zero wallet or account.

### Q3. How does it fit your track?
> *Prompt: Name one track and explain why your idea belongs there.*

**Track: Public Goods.**  
DeFy'27 defines Public Goods as *"Infrastructure, identity, governance and access. The things everything else stands on."*  
Cryptography is the foundational root of trust for all of Web3 and digital infrastructure — if underlying signatures, TLS keys, and dependencies fall to quantum attacks, DeFi, DAOs, and identity protocols all break together. Q-Trust ships its core discovery engine (`qtrust-inspector` & `qtrust-sdk` on PyPI, MIT-licensed), ML benchmarks & datasets (`KRISHNAPURI/q-trust-datasets` & `qtrust-crypto-detector` on HuggingFace), GitHub CI crypto gate, and public on-chain verification surface (`/v`, `/certify`, `/ledger`) as permanently free, open-source public-good security infrastructure.

### Q4. How does Web3 contribute to it?
> *Prompt: Say what goes on-chain and what would be lost without it.*

**What goes on-chain (Base L2 — 11 Solidity contracts, 8 app-wired UUPS registries on Base Sepolia):**
- **Only cryptographic commitments, never raw source code or secrets:** `AssetRegistry` stores `cbomHash` + `metadataURI`; `MigrationRegistry` records verified classical-to-PQC transitions (`RSA-2048 → ML-KEM-768`); `VendorRegistry` stores signed PQC product readiness claims; `AuditRegistry` records third-party audit verdicts; `RevocationAnchor` publishes Merkle revocation roots; `PolicyCommitment`, `SchemaRegistry`, and `TrustAnchorRegistry` govern valid policies and accredited issuers under a **7-day `TimelockController`** (`QTrustGovernance`).
- **EIP-712 Gasless Relayer:** Orgs sign typed attestations off-chain while the relayer handles Base L2 gas, eliminating UX friction.

**What would be lost without Web3:**
Without an immutable, shared, neutral L2 ledger, migration claims collapse back into vendor-controlled PDFs and mutable databases. An organization could silently backdate scans, hide failed audits, or alter historical compliance state, and a counterparty or regulator would have to trust a centralized SaaS vendor's database. On-chain commitments + Merkle revocation roots + Ed25519 certification bundles make compliance **counterparty-verifiable without trusting Q-Trust**.

### Q5. What is its business value and real-world impact?
> *Prompt: Say who pays or benefits, and how it keeps running and grows after the hackathon.*

- **Market & Regulatory Forcing Function:** The PQC market is projected to compound at ~39–46% CAGR through 2030 ($0.42B–$0.88B base to $2.84B–$4.6B), propelled by mandatory deadlines: **OMB M-26-15** (inventories + phased migration plans *with evidence*), **CNSA 2.0** (NSS acquisitions starting 2027), and **NIST IR 8547** (2030 deprecation / 2035 disallowance).
- **Who benefits for free (Distribution Flywheel):** Open-source maintainers, Web3 protocols, and developers get the MIT scanner, GitHub CI gate, PyPI packages, and public verification pages free forever.
- **Who pays & how it sustains (`BUSINESS_MODEL.md`):**
  1. **Validity Reports ($15k–$40k / engagement):** Ceiling & construct-validity audits plus expert-labelling plans for CISOs defending board-level readiness numbers.
  2. **Annual Certification Fabric ($60k–$250k / yr by estate):** Validity-gated (fail-closed) Ed25519+Merkle certification bundles anchored on Base L2 with revocation monitoring. High switching moat because historical on-chain provenance lives on the protocol.
  3. **OEM / MSSP Licensing ($250k+ / yr + royalty):** Embedding our outcome planner and validity gate inside enterprise security vendors' tools (62% of orgs expect vendors to handle PQC migration).

---

## 2. Live 3-Minute Finals Demo Flow (Kasturba Auditorium)

1. **0:00–0:35 — The Hook & Problem (`/why-now` & `/evidence`):**
   - Frame HNDL + CNSA 2.0 / OMB M-26-15 countdown: "Every bridge and enterprise runs ECDSA/RSA today, and everyone sells PDF promises."
2. **0:35–1:25 — Live Zero-Friction Scan + OSCAL (`/scanner`):**
   - Open `/scanner`, click **"Scan snippet"** on `DeFiVaultBridge.sol` (works live in <1s without needing a local tunnel!).
   - Show detected `ECDSA-P256`, `RSA-2048`, `ML-KEM-768` → switch to **Risk Scores** & **Compliance** → click **OSCAL 1.1.2** / **CycloneDX CBOM** export.
3. **1:25–2:05 — Outcome-Optimal Pareto Planner (`/scanner` → AI Planner tab):**
   - Click **"Pareto & outcome plan"** (`POST /v1/plan/objective`) → show Exact Subset-DP beating heuristic QRD, the 1–4 parallel team Pareto frontier (Risk vs Speed vs Budget), and per-asset *"Why this rank?"* attribution.
4. **2:05–2:40 — On-Chain Attestation & Public Trust Ledger (`/ledger` & `/v/[id]` & `/certify`):**
   - Create an Evidence Record on the Evidence tab → open **`/ledger`** to show the live SHA-256 hash chain, all Base Sepolia UUPS contract addresses, issuer key history, and click a live Base Sepolia Asset ID (`/v/0x125f...`) to show wallet-free verification + **`/certify`** offline Merkle+Ed25519 verification!
5. **2:40–3:00 — Open Science, Business Model & Close (`/research` & `/pricing`):**
   - Highlight real shipped artifacts: PyPI (`qtrust-inspector`, `qtrust-sdk`), HuggingFace (`KRISHNAPURI/q-trust-crypto-detector`, `KRISHNAPURI/q-trust-codebert` v1 lineage, `KRISHNAPURI/q-trust-datasets`), 11 Solidity contracts (8 app-wired Base Sepolia UUPS registries + 7-day timelock governance), and the open-core → Certification → OEM revenue model.

---

## 3. Pre-Event Operational Checklist

- [ ] Redeploy `frontend/` and `backend/` on Vercel (`vercel --prod`) with updated `main` so `q-trust-nu.vercel.app` serves `/ledger`, snippet scanner, Pareto planner, OSCAL export, and Lattice UI.
- [ ] Verify Base Sepolia env vars (`QTRUST_*_ADDRESS`, `QTRUST_VC_ISSUER_KEY`, `QTRUST_PG_URL`) are synced in Vercel.
- [ ] Keep `KRISHNAPURI/q-trust-scanner` HF Space warm before pitching.
