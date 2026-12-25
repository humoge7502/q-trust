<!-- Q-Trust flagship README — design kit v2.0
     Recommended repo topics: cryptography, post-quantum, pqc, cbom, cyclonedx,
     blockchain, base, solidity, foundry, gnn, machine-learning, security-scanner,
     compliance, nist, cnsa, fastify, nextjs, python, typescript
     Social preview: primary assets/og-github.png (1280×640, GitHub) ·
     variants assets/og-x.png (X/Twitter) · assets/og-linkedin.png (LinkedIn) -->

<h1 align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/logo-glow.png" />
    <source media="(prefers-color-scheme: light)" srcset="assets/logo-solid.png" />
    <img src="assets/logo-glow.png" width="84" alt="Q-Trust logo" align="top" />
  </picture>
  Q-Trust
</h1>

<h3 align="center">Post-Quantum Cryptography Migration &amp; Attestation Protocol</h3>

<p align="center">
  <em>Scan your cryptographic estate · score it against NIST &amp; CNSA 2.0 ·
  plan migration with a GNN · seal tamper-proof attestations on Base L2.</em>
</p>

<div align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/hero-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="assets/hero-light.png" />
    <img width="100%" src="assets/hero-dark.png" alt="Q-Trust — the post-quantum trust protocol" />
  </picture>
</div>

### Your cryptographic estate, in one command

```bash
pip install qtrust-inspector
crypto-inspector scan-source . --cyclonedx cbom.json --risk --compliance nist,cnsa
```

A CycloneDX CBOM of every cryptographic asset in your tree — algorithms, key
sizes, quantum exposure, NIST/CNSA compliance — in about a minute. No account,
no upload ([GitHub Action](cbom-action) too).

Surface the same findings natively in GitHub's code scanning UI:

```bash
crypto-inspector scan-source . --sarif qtrust.sarif
# then: github/codeql-action/upload-sarif@v3 with sarif_file: qtrust.sarif
```

<br/>

<div align="center">
  <img src="docs/card-qtrust.svg" width="90%" alt="Q-Trust — mission card"/>
</div>

### 🎮 OPERATION: SILENT QUANTUM

| | |
|---|---|
| 🎯 **OBJECTIVE** | Migrate a live cryptographic estate before Q-Day — and prove it happened |
| 🧠 **INTEL** | CBOM scanning → NIST & CNSA 2.0 scoring → GNN migration planning → attestation on Base L2 |
| 💣 **BOSS FIGHT** | Cryptographic amnesia — you can't migrate what you can't see |
| 🏆 **LOOT** | 10 UUPS registries + governance on Base L2 · tamper-proof attestation flows · a plan a CISO can sign |
| 🎮 **DIFFICULTY** | ★★★★★ · the threat has a countdown clock |

<br/>

<div align="center">

<a href="https://github.com/humoge7502/q-trust/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/humoge7502/q-trust/ci.yml?style=for-the-badge&label=CI&logo=githubactions&logoColor=white&color=%2322C55E" alt="CI"/></a>
<a href="https://github.com/humoge7502/q-trust/actions/workflows/pqc-scan.yml"><img src="https://img.shields.io/github/actions/workflow/status/humoge7502/q-trust/pqc-scan.yml?style=for-the-badge&label=PQC%20SELF-SCAN&color=%2300D9FF" alt="PQC Self-Scan"/></a>
<a href="https://github.com/humoge7502/q-trust/releases"><img src="https://img.shields.io/github/v/release/humoge7502/q-trust?style=for-the-badge&logo=semver&logoColor=white&color=%23A855F7" alt="Release"/></a>
<a href="https://humoge7502.github.io/q-trust"><img src="https://img.shields.io/badge/DOCS-mkdocs%20material-00D9FF?style=for-the-badge&logo=readthedocs&logoColor=white" alt="Docs"/></a>
<a href="LICENSE"><img src="https://img.shields.io/badge/LICENSE-MIT-22C55E?style=for-the-badge&logo=opensourceinitiative&logoColor=white" alt="License"/></a>

</div>

<div align="center">

<a href="https://github.com/humoge7502/q-trust/actions/workflows/security.yml"><img src="https://img.shields.io/github/actions/workflow/status/humoge7502/q-trust/security.yml?style=flat-square&label=SECURITY&color=%239333EA" alt="Security"/></a>
<a href="https://github.com/humoge7502/q-trust/actions/workflows/halmos.yml"><img src="https://img.shields.io/github/actions/workflow/status/humoge7502/q-trust/halmos.yml?style=flat-square&label=HALMOS%20SYMBOLIC&color=%236366F1" alt="Halmos"/></a>
<a href="https://github.com/humoge7502/q-trust/actions/workflows/publish-docker.yml"><img src="https://img.shields.io/github/actions/workflow/status/humoge7502/q-trust/publish-docker.yml?style=flat-square&label=DOCKER&logo=docker&logoColor=white&color=%232496ED" alt="Docker"/></a>
<a href="https://github.com/humoge7502/q-trust/actions/workflows/publish-pypi.yml"><img src="https://img.shields.io/github/actions/workflow/status/humoge7502/q-trust/publish-pypi.yml?style=flat-square&label=PYPI&logo=pypi&logoColor=white&color=%233776AB" alt="PyPI"/></a>
<a href="CONTRIBUTING.md"><img src="https://img.shields.io/badge/PRs-welcome-brightgreen?style=flat-square" alt="PRs Welcome"/></a>

</div>

<div align="center">

<!-- Packages are live on PyPI (qtrust-inspector 2.2.1, qtrust-sdk 2.3.1,
     published 2026-12-14 via publish-pypi.yml). -->
<a href="https://pypi.org/project/qtrust-inspector/"><img src="https://img.shields.io/pypi/v/qtrust-inspector?style=flat-square&logo=pypi&logoColor=white&label=PyPI%20%7C%20qtrust-inspector" alt="PyPI qtrust-inspector"/></a>
<a href="https://pypi.org/project/qtrust-sdk/"><img src="https://img.shields.io/pypi/v/qtrust-sdk?style=flat-square&logo=pypi&logoColor=white&label=PyPI%20%7C%20qtrust-sdk" alt="PyPI qtrust-sdk"/></a>
<a href="https://huggingface.co/spaces/KRISHNAPURI/q-trust-scanner"><img src="https://img.shields.io/badge/%F0%9F%A4%97%20Try%20it-live%20demo-yellow?style=flat-square" alt="Live demo"/></a>
<a href="https://github.com/humoge7502/q-trust"><img src="https://tokei.rs/b1/github/humoge7502/q-trust?style=flat-square&category=code" alt="Lines of code"/></a>

</div>

<br/>

<div align="center">

<a href="#%EF%B8%8F-the-threat"><b>⚠️ The Threat</b></a> ·
<a href="#%EF%B8%8F-pipeline"><b>⚙️ Pipeline</b></a> ·
<a href="#-demo"><b>🎬 Demo</b></a> ·
<a href="#-capabilities"><b>✨ Capabilities</b></a> ·
<a href="#-architecture"><b>📐 Architecture</b></a> ·
<a href="#-measured-results"><b>📊 Results</b></a> ·
<a href="#-quick-start"><b>🚀 Quick Start</b></a> ·
<a href="#-ecosystem--packages"><b>🧩 Ecosystem</b></a> ·
<a href="#-roadmap"><b>🗺 Roadmap</b></a> ·
<a href="#-documentation"><b>📚 Docs</b></a> ·
<a href="#-contributing"><b>🤝 Contribute</b></a>

</div>

<br/>

| ⛓ **8**<br>registries live on Base Sepolia (10 built, each behind a UUPS proxy, plus a timelocked governance contract) | 🔎 **10**<br>scanner modules | 🧠 **1.0000**<br>optimum ratio on simulator-labelled plans (42-estate LOO, p=1.7e-08; ties Smith's rule) | 🧪 **255**<br>contract test functions | 🛡 **13**<br>compliance frameworks |
|:---:|:---:|:---:|:---:|:---:|
| EIP-712 gasless · 7-day timelock | TLS · SSH · source · binary | PyTorch Geometric + RL agent | unit · invariant · fuzz · attack | NIST · CNSA 2.0 · FIPS · NIS2 · FISMA · FedRAMP · CMMC |

---

## 📖 Contents

<details open>
<summary><b>Click to expand / collapse</b></summary>

- [⚠️ The Threat](#️-the-threat)
- [⚙️ Pipeline](#️-pipeline)
- [🎬 Demo](#-demo)
- [✨ Capabilities](#-capabilities)
- [📐 Architecture](#-architecture)
- [📊 Measured Results](#-measured-results)
- [🚀 Quick Start](#-quick-start)
- [⛓ On-Chain Layer](#-on-chain-layer-base-l2)
- [🧠 GPU Analytics](#-gpu-accelerated-analytics-optional)
- [🧩 Ecosystem & Packages](#-ecosystem--packages)
- [🗺 Roadmap](#-roadmap)
- [🧪 Reality Check](#-reality-check)
- [📚 Documentation](#-documentation)
- [🤝 Contributing](#-contributing)
- [🌟 Community](#-community)
- [📜 License](#-license)

</details>

---

<a name="threat"></a>
## ⚠️ The Threat

<div align="center">
<img src="https://img.shields.io/badge/NIST_IR_8547-RSA%2FECC_signatures_disallowed_after_2030%E2%80%932035-248,81,73?style=flat-square&labelColor=1F2937" alt="NIST IR 8547"/>
<img src="https://img.shields.io/badge/HNDL-harvest_now%2C_decrypt_later-F59E0B?style=flat-square&labelColor=1F2937" alt="HNDL"/>
<img src="https://img.shields.io/badge/EU_NIS2_%2F_FedRAMP-CBOM_expected-00D9FF?style=flat-square&labelColor=1F2937" alt="Regulatory"/>
</div>

<br/>

**The migration deadline is set by standards bodies, not by attackers.**

- **NIST IR 8547** disallows RSA and ECC signatures on US federal systems after **2030–2035**, and CNSA 2.0 pulls National Security Systems to ML-KEM / ML-DSA on an overlapping schedule.
- **Harvest-now-decrypt-later** makes the effective deadline for long-lived secrets *today*: traffic captured now gets decrypted the day a cryptographically-relevant quantum computer arrives.
- **EU NIS2, FISMA and FedRAMP** increasingly expect a Cryptographic Bill of Materials (CBOM) — you cannot migrate what you have not inventoried.

Every enterprise faces the same wall: cryptography is scattered across TLS endpoints, source code, package manifests, binaries and configs — owned by different teams, with **no shared evidence layer** between vendors, auditors and customers. Q-Trust closes that loop.

<div align="center">

**`discover → score → plan → attest`**

</div>

---

<a name="pipeline"></a>
## ⚙️ Pipeline

```mermaid
flowchart TB
    subgraph SCAN["① SCAN — inspector"]
        direction LR
        tls["TLS / SSH probes"]
        src["Source · Manifests<br/>Binaries · Configs"]
    end

    subgraph SCORE["② SCORE — risk engine"]
        risk["NIST SP 800-131A · CNSA 2.0 · FIPS 140-3<br/>NIS2 · FISMA · FedRAMP · CMMC"]
    end

    subgraph PLAN["③ PLAN — GNN + RL"]
        gnn["PyTorch Geometric GNN<br/>outcome-optimal sequencing · RL agent"]
    end

    subgraph ATTEST["④ ATTEST — Base L2"]
        chain["10 UUPS registries + governance<br/>EIP-712 gasless · 7-day timelock"]
    end

    SCAN -->|"CycloneDX 1.7 CBOM"| SCORE
    SCORE -->|"risk-ranked inventory"| PLAN
    PLAN -->|"migration steps"| ATTEST
    be["⚡ Fastify 5 API + indexer"] -.->|"relays & anchors"| ATTEST
    fe["🖥 Next.js 16 dashboard"] --> be
    sdk["🐍 Python SDK"] -->|"verify / attest"| be
```

---

<a name="demo"></a>
## 🎬 Demo

<div align="center">
<img src="assets/demo-terminal.gif" width="880" alt="Q-Trust live demo — scan, plan, attest" />
</div>

<sub>**Real CLI, real flow**: `crypto-inspector` scans a live endpoint and emits a CycloneDX 1.7 CBOM, the GNN planner reaches the simulation-optimal migration ordering out-of-sample (E-09), and the evidence root is anchored on Base L2.</sub>

<sub>▶ **[Try it live in your browser](https://huggingface.co/spaces/KRISHNAPURI/q-trust-scanner)** — paste code, get crypto-usage classification (runs locally via ONNX, no upload) · 📦 [datasets](https://huggingface.co/datasets/KRISHNAPURI/q-trust-datasets) · 🤖 [model](https://huggingface.co/KRISHNAPURI/q-trust-crypto-detector) (v4, canonical clean F1 0.9205 de-duplicated at gate 0.50 — the [legacy v1](https://huggingface.co/KRISHNAPURI/q-trust-codebert) is kept for lineage only; note the API snippet scanner is a separate regex pattern engine, not this model)</sub>

### ⚡ One command, end to end, offline

The whole protocol — discover, score, comply, plan, attest, verify — against a
real cryptographic estate, with no network, no Docker and no chain:

```bash
cd hackathon/demo
python build_estate.py      # real X.509 certs, real keys, real source
python run_demo.py --open   # → CBOM, signed bundle, certificate page
```

It finishes in about four seconds and proves its own seal: the last step mutates
one field on one asset after signing and shows the bundle being rejected. Verify
a bundle without trusting the issuer:

```bash
cd sdk && python -m qtrust.bundle ../hackathon/demo/out/bundle.json   # exit 0 = valid
```

<sub>Built for **DeFy'27** (VIT Chennai, Jan 2027, TRK-02 Public Goods) — see [`hackathon/`](hackathon/) for the submission, the pitch deck and the stage script.</sub>

---

<a name="capabilities"></a>
## ✨ Capabilities

<table>
<tr>
<td width="33%" align="center" valign="top">
<a href="#-on-chain-layer-base-l2"><img src="assets/feature-scan.png" width="280" alt="Enterprise scanner"/></a>
<h4>🔎 Discover</h4>
<sub><b>TLS · SSH · source · manifests · binaries · configs</b><br/><br/>
12+ source languages, 10+ manifest formats, OID extraction from binaries, cipher-suite audits — one command, one CBOM.</sub>
</td>
<td width="33%" align="center" valign="top">
<a href="#-measured-results"><img src="assets/feature-ai.png" width="280" alt="GNN planner"/></a>
<h4>🧠 Plan</h4>
<sub><b>GNN priority ranking + RL sequencing</b><br/><br/>
Out-of-sample on 42 host-disjoint estates built from real CBOMs (outcome labels from the simulator), the learned ordering attains the quantum-risk-days optimum (ratio 1.0000 vs 1.0473 for the priority formula, Wilcoxon p=1.7e-08; Smith's rule ties it); RL agent sequences migrations with cost estimates. Synthetic-scale held-out τ_b is 0.975 (labeled as such).</sub>
</td>
<td width="33%" align="center" valign="top">
<a href="#-gpu-accelerated-analytics-optional"><img src="assets/feature-chain.png" width="280" alt="On-chain anchoring"/></a>
<h4>⛓ Attest</h4>
<sub><b>Tamper-proof on-chain evidence</b><br/><br/>
Hash-chained evidence ledger anchored to Base L2 via EIP-712 gasless relays — publicly verifiable, revocable, Merkle-rooted.</sub>
</td>
</tr>
</table>

<details>
<summary><b>🔬 Scanner modules — full matrix</b></summary>
<br/>

| Module | Target | Detects |
|---|---|---|
| TLS scanner | Network endpoints | Certificate algorithms, key sizes, expiry |
| SSH scanner | Network endpoints | Host key algorithms, key types |
| Source scanner | 15 languages | Crypto API usage, hardcoded keys |
| Manifest scanner | 10+ formats | Crypto library dependencies |
| Binary scanner | Compiled artifacts | Algorithm strings, OIDs |
| Config scanner | YAML / TOML / JSON | Cipher suites, crypto settings |
| PCAP / netlog | Packet captures | HNDL exposure analysis |
| Evidence ledger | All findings | Hash-chained, tamper-evident audit trail |

**Output formats** — CycloneDX 1.7 CBOM · SARIF 2.1 (GitHub Advanced Security) · JSON risk/compliance reports · migration roadmap.

</details>

<details>
<summary><b>🧮 Compliance frameworks — 13 rule sets</b></summary>
<br/>

| Framework | Scope | Sample rules |
|---|---|---|
| NIST SP 800-131A | Algorithm deprecation | RSA key sizes, ECDSA curves, hash algorithms |
| CNSA 2.0 | NSA-approved algorithms | ML-KEM-1024, ML-DSA-87, AES-256, SHA-384+ |
| FIPS 140-3 | Module validation | Approved algorithms, key sizes, modes |
| EU NIS2 | EU cybersecurity | Crypto measures, quantum risk, incident reporting |
| FISMA | Federal systems | FIPS modules, NIST algorithms, key management |
| FedRAMP | Cloud services | CNSA Suite, TLS 1.2+, validated modules |
| CMMC | DoD supply chain | CUI protection, key management, audit trails |
| PCI DSS 4.0 | Payment card data | Req 12.3.3 cryptographic inventory, key strength |
| DORA | EU financial resilience | Art 9(3) state-of-the-art cryptographic controls |
| HIPAA | US healthcare (ePHI) | §164.312 encryption at rest / in transit, integrity, key management |
| BSI TR-02102 | German BSI technical guideline | RSA ≥ 2048, approved algorithms and modes |
| NCSC UK | UK national guidance | NIST PQC algorithms approved (ML-KEM, ML-DSA, SLH-DSA) |
| ASD ISM | Australian ISM (strictest) | ML-KEM-1024 required for key exchange |

</details>

<details>
<summary><b>📜 Certification bundles — signed, offline-verifiable assurance</b></summary>
<br/>

Issue a policy-gated, Ed25519-signed snapshot of an organisation's assets,
migrations, vendor attestations and latest audit. Verification is fail-closed and
runs offline: record digests → sorted-pair Merkle root → signature → validity
window. The same bundle verifies byte-for-byte in TypeScript and Python, and CI
diffs the committed fixture so the two implementations cannot drift.

| Policy | Audit required | Revocation root | Min verified migrations | Max validity |
|---|---|---|---|---|
| `default` | no | no | 0 | 365 d |
| `regulated` | yes | yes | 0 | 180 d |
| `strict` | yes | yes | ≥ 90% | 90 d |

When the evidence cannot support the requested claim the service **refuses to
sign** (409 with per-reason failures) instead of issuing a misleading bundle.

```bash
# Issue (operator key), then verify offline (public)
curl -sS -X POST "$QTRUST_API/v1/certify" -H "x-api-key: $QTRUST_API_KEY" \
  -H 'content-type: application/json' \
  -d '{"org":"0x1111…","policy":"regulated"}' > bundle.json

cd backend && npm run certify:verify -- ../bundle.json
cd ../sdk && python -m qtrust.bundle ../bundle.json
```

The same verification is available in the browser at **`/certify`** — paste or
load a bundle, optionally re-anchor it to Base, and read the per-check report.
The page calls the public verify endpoint; it does not re-implement any check.

See [docs/CERTIFICATION_AND_ASSURANCE.md](docs/CERTIFICATION_AND_ASSURANCE.md).

</details>

<details>
<summary><b>📊 Assurance analytics — agility, CRQC exposure, sector packs</b></summary>
<br/>

`POST /v1/assurance/report` turns a CBOM into three audit-facing views:

- **Crypto-agility grade (A–E)** — six weighted factors (posture, abstraction,
  configurability, PQC path, observability, lifecycle) with per-factor evidence.
- **CRQC / HNDL exposure** — Monte-Carlo financial exposure by CRQC arrival year,
  combining data lifetime, asset value and vulnerability class; assumptions are
  echoed in the response, never hidden.
- **Sector control crosswalks** — `cnsa-2.0`, `pci-dss-4.0`, `dora`, `hipaa`,
  `fedramp-rev5`. Controls that cannot be decided from machine evidence report
  `MANUAL`, so a pack cannot overstate readiness.

</details>

---

<a name="architecture"></a>
## 🏗 Architecture

<div align="center">
<img src="assets/architecture.png" width="100%" alt="Q-Trust layered architecture"/>
</div>

**Six independently deployable subsystems:**

| Subsystem | Stack | Role |
|---|---|---|
| `contracts/` | Solidity · Foundry | 10 UUPS registries, governance, timelock |
| `inspector/` | Python | Multi-language PQC scanner + risk engine |
| `planner/` | Python · PyTorch Geometric | GNN migration planner + RL agent |
| `backend/` | TypeScript · Fastify 5 · viem | API, indexer, gasless relayer, webhooks |
| `frontend/` | Next.js 16 | Scanner dashboard, risk gauge, roadmap UI |
| `sdk/` | Python | `QTrustClient`, risk, compliance, W3C VCs, DID |

<details>
<summary><b>📡 Deep dive — attestation lifecycle (sequence)</b></summary>
<br/>

```mermaid
sequenceDiagram
    autonumber
    participant V as Vendor
    participant SDK as Python SDK
    participant API as Fastify API
    participant R as Relayer
    participant C as EvidenceRegistry (Base L2)

    V->>SDK: sign EIP-712 attestation (nonce-bound)
    SDK->>API: POST /v1/relay/attestation
    API->>API: verify signature + nonce anti-replay
    API->>R: enqueue gasless transaction
    R->>C: submit meta-tx
    C-->>API: EvidenceRoot event (indexer)
    API-->>SDK: tx hash + public verification URL
    Note over C: admin ops behind 7-day timelock
```

</details>

<details>
<summary><b>🧩 Full component graph</b></summary>
<br/>

```mermaid
flowchart LR
    subgraph clients["Clients"]
        fe["Next.js 16<br/>dashboard"]
        sdk["Python SDK"]
        cli["crypto-inspector CLI"]
    end
    subgraph services["Services (Docker Compose)"]
        api["Fastify 5 API<br/>147.8 req/s · p95 11.3 ms"]
        wh["Webhook fan-out (API)"]
        plan["Planner microservice<br/>(GNN inference)"]
        idx["Indexer (viem watchEvent)"]
    end
    subgraph data["State"]
        pg[("Postgres 16<br/>read model")]
        rd[("Redis<br/>queues + locks")]
    end
    subgraph chain["Base L2"]
        reg["10 UUPS registries<br/>+ governance + timelock"]
    end
    fe --> api
    sdk --> api
    cli -->|CBOM| api
    api --> pg
    api --> rd
    api --> plan
    idx --> pg
    idx -->|watchEvent| reg
    api -->|EIP-712 relay| reg
    wh -->|HMAC| vendors["Vendor webhooks"]
```

</details>

---

<a name="results"></a>
## 📊 Measured Results

| Capability | Result | Source |
|---|---|---|
| Migration ranking | Kendall **τ 0.9637** vs heuristic optimum (synthetic benchmark, held-out, 3-seed mean ± 0.0002) | [`planner/results/benchmark.json`](planner/results/benchmark.json) |
| GNN v3 @ scale (synthetic) | 100K graphs · BF16 · per-graph ListMLE — held-out **τ 0.975** | [`planner/results/benchmark_v3.json`](planner/results/benchmark_v3.json) |
| **GNN v3 + real data (LOO)** | in-dist **τ 0.9710** · **out-of-sample 40-fold LOO** on host-disjoint real TLS CBOMs (280 hosts, re-run 2026-09-02 on the deterministic-kernel harness, 30-epoch fine-tune, folds sharded across **4 A100s**): **τ-b 0.7263** vs doctrine heuristic **0.7450** (Δ **−0.0188**) — **reproduces the doctrine on 38/40** held-out real CBOMs (0 wins / 38 ties / 2 losses, both small heavily-tied n≤8 graphs) · **+0.503 vs random** | [`planner/results/real_cbom_loo_40.json`](planner/results/real_cbom_loo_40.json) · in-sample suite [`benchmark_real_v3.json`](planner/results/benchmark_real_v3.json) |
| **GNN v3 + real data (42-fold LOO)** | Same protocol, re-run 2026-09-18 on the **42-CBOM / 277-host disjoint corpus** (30-epoch fine-tune, 2 A100 shards): **τ-b 0.7168** vs doctrine heuristic **0.7210** (Δ **−0.0042**, medians identical 0.7237) — **0 wins / 41 ties / 1 loss**, model top-10 **1.0** on every fold · **+0.687 vs random (0.0301)** | [`planner/results/real_cbom_loo_42.json`](planner/results/real_cbom_loo_42.json) |
| RL migration agent | **100%** completion on 40 packed real-CBOM estates (risk labels derived from the real scan fields: RSA-1024 → critical, RSA-2048 → high, expired/near-expiry raise the class) · mean reward **140.34** ± 8.13 vs doctrine heuristic **140.62** (Δ **−0.28** — **statistical tie**) vs random **136.84** (+**3.50**, +**2.6%**) — learns real risk-priority and matches the doctrine on real estates ([bit-reproducible](docs/TRUTH_AUDIT.md): 2/40 wins · 27 ties · 11 losses) | [`planner/results/rl_benchmark_real_cbom.json`](planner/results/rl_benchmark_real_cbom.json) |
| Code discovery model | CodeBERTa v4 fine-tuned on **17,171 real code files / 58 sources** incl. SolidiFI/SmartBugs/EIPs/WebAuthn blockchain contracts (seed-pinned, deterministic) — clean repo-disjoint held-out (**0 % train overlap**): **F1 0.9205** on the de-duplicated digest eval (canonical result E-CANON-V4-DET-2026-10-26 — see [`reports/mission_3/metric-registry.json`](reports/mission_3/metric-registry.json); 1,779 files; P 0.9264 / R 0.9146, gate 0.50) and **0.9235** native at gate 0.50 (2,566 files; selection split, not the headline), beating the TF-IDF+LogReg baseline (0.6675) by +0.25 F1. The legacy v1 0.9395 row is retained as a record, but `audit_eval_leakage.py` shows 87.6 % of that eval set was paths v1 trained on (E-14/E-15/E-16) | [`training_report_v4.json`](qtrust_ai/artifacts/training_report_v4.json) · [`eval_dedup_v4.json`](qtrust_ai/artifacts/eval_dedup_v4.json) · [`ensemble_scores_v4_pinned.json`](qtrust_ai/artifacts/ensemble_scores_v4_pinned.json) |
| Real-data corpus | **13,973** real code files (incl. SolidiFI/SmartBugs/EIPs/WebAuthn) · **277** live TLS hosts · **401** NVD CVEs · **54** real liboqs timing trace sets | [`scripts/build_real_datasets.py`](scripts/build_real_datasets.py) + [`scripts/expand_real_corpus.py`](scripts/expand_real_corpus.py) |
| API throughput | **147.8 req/s** @ 100 VUs · p95 **11.3 ms** (anvil, 24-core / A100) | [`docs/PERFORMANCE.md`](docs/PERFORMANCE.md) |
| Contract tests | **255** test functions in [`contracts/test`](contracts/test) — unit + invariant (1000 runs) + fuzz + attack; the count is recomputed by `scripts/verify_metric_consistency.py` | [`contracts/test`](contracts/test) |
| Scanner coverage | **12+** source languages · **10+** manifest formats | [`inspector/`](inspector/) |
| Side-channel detector | **54/54 clean traces → VERIFIED/LOW_RISK (0 false alarms)** · **51/54 leak-injected → HIGH_RISK** (3 misses, all low-sample keygen ops) — trained on 54 real liboqs trace sets (PQC + RSA/ECC baselines), loss 0.178→0.080, calibration anchors 0.000/1.000 | [`inspector/side_channel_model_real.pt`](inspector/) · `scripts/train_real_side_channel.py` |
| Crypto discovery head-to-head | CryptoAPI-Bench: usage recall **164/187 = 0.877**, file-level misuse precision **0.932** · ApacheCryptoAPI-Bench (71/121 mapped): **R 0.971 / P 0.532 / F1 0.688** — usage discovery, not misuse detection; no superiority claim over misuse SOTA | [`benchmarks/external/HEAD-TO-HEAD.md`](benchmarks/external/HEAD-TO-HEAD.md) |
| ACVP known-answer vectors | ECDSA-SigVer **196/196** · RSA-SigVer **126** (+144 oracle-skipped XOF) · EdDSA **10** (+10 preHash skipped) · SHA2-256 **516** (+1 MCT skipped) · HMAC **150** — verified against independent stack; liboqs KATs **6/6 PQC match** published hashes | [`inspector/tests/test_acvp_vectors.py`](inspector/tests/test_acvp_vectors.py) · [`inspector/data/acvp/`](inspector/data/acvp/) |

> **Validation status (honest scope):** the **flagship planner is now trained and
> evaluated on real data**: a **real code corpus of 13,973 files** (incl. 915
> real SolidiFI/SmartBugs/EIPs/WebAuthn blockchain contracts) from production
> crypto libraries (openssl, boringssl, aws-lc, mbedtls, wolfssl, nodejs,
> golang, pyca, liboqs, …), **277 live TLS-scanned hosts** converted into **40
> host-disjoint real enterprise CBOMs**, **401 real NVD CVEs**, and **5 real
> liboqs timing trace sets**. The planner's headline
> out-of-sample real-CBOM score comes from the **host-disjoint 40-fold
> leave-one-out** protocol (`scripts/eval_real_cbom_loo.py`): **tie-aware
> Kendall τ-b 0.7263** vs the doctrine heuristic **0.7450** (Δ −0.0188,
> 30-epoch fine-tune, 2,000 synthetic per fold, folds sharded across 4 A100s
> via `--fold-start/--fold-end` and merged with `--merge-shards`, re-run
> 2026-09-02 on the deterministic-kernel harness) — the GNN **reproduces the
> migration doctrine on 38 of 40 held-out real estates** (0 wins / 38 ties /
> 2 losses; the two losing folds are small heavily-tied graphs, n≤8 and n≤13,
> where one mis-ranked asset swings the whole fold); beats random by
> **+0.503**. Note: the earlier τ-b 0.7377 (39/40) figure predates the
> deterministic-kernel fix in `train_gpu.py` (seeded shuffles + cudnn
> deterministic), which changed per-fold fine-tune outcomes slightly — the
> current number is the reproducible one (verified: a fresh 3-fold run is
> bit-identical to the merged shards). The 60-epoch fine-tune variant overfits
> the synthetic mix (Δ −0.055), so 30 epochs is the best out-of-sample
> operating point.
> (Identical assets — e.g. eight RSA-2048 certs — are genuinely
> indistinguishable, so τ-b only rewards ranking the distinguishable groups;
> dense-rank τ would be meaningless here. The older **τ-b 0.807** figure in
> `benchmark_real_v3.json` is the *in-sample* fine-tune, kept only as a ceiling
> reference.)
> A serious encoder bug was fixed along the way: X.509 signature names like
> `sha256WithRSAEncryption` were being encoded as `SHA` instead of `RSA`,
> silently poisoning real-CBOM features (and `EdDSA` itself never matched its
> own map entry — both fixed in `model.py` / `model_v3.py`). Models whose labels are inherently
> proprietary (migration cost, RL trajectories) remain synthetic and say so.
> See [`docs/STRATEGIC_ANALYSIS.md`](docs/STRATEGIC_ANALYSIS.md) for the full
> developer roadmap and [`docs/design/`](docs/design/) for target design mockups.

> **Validation status (honest scope):** synthetic-graph τ and RL rewards
> (factory models) demonstrate fidelity to the doctrine rule on generated
> data — not superiority on real estates. Real-CBOM suites are exercised by
> `planner/qtrust_planner/eval_harness.py --real-cbom` and the RL real-CBOM
> benchmark (`scripts/retrain_rl_real_cbom.py` + `scripts/eval_rl_real_cbom.py`,
> risk labels derived from the real scan fields). A 2026-09-02 audit found the
> archived "RL beats the heuristic on real estates" figure (130.20 vs 112.40)
> was **not reproducible** — every real TLS asset carried the builder's
> blanket `criticality: medium`, so real-CBOM environments had no reward
> signal for sequencing (all completing policies scored identically). After
> deriving risk labels from the real certificates (RSA-1024 → critical,
> RSA-2048 → high, expired/near-expiry raise the class), the honest benchmark
> is: agent **140.34** vs doctrine heuristic **140.62** (tie, Δ −0.28) vs
> random **136.84** (+2.6%) — the agent *learns* real risk-priority and
> reproduces the doctrine, like the GNN planner. Breaking the ceiling on
> either model needs expert pairwise labels (`QTrust-RiskBench`), per
> [`docs/DEVELOPER_ROADMAP.md`](docs/DEVELOPER_ROADMAP.md).

> Full methodology: [docs/PERFORMANCE.md](docs/PERFORMANCE.md) · [docs/GPU_FEATURES.md](docs/GPU_FEATURES.md)

---

<a name="quickstart"></a>
## 🚀 Quick Start

### ⏱ 60 seconds — scan something real (no clone needed)

```bash
pip install qtrust-inspector

# Scan a live TLS endpoint → risk + compliance report
crypto-inspector scan example.com --risk --compliance nist,cnsa

# Full evidence trail → CycloneDX 1.7 CBOM + migration roadmap
crypto-inspector scan example.com --cyclonedx cbom.json \
    --evidence ledger.json --roadmap plan.json
```

> Prefer zero-install? Try the [live in-browser demo](https://huggingface.co/spaces/KRISHNAPURI/q-trust-scanner)
> (model runs locally in your browser) or the [60-second Colab](showcase/qtrust_quickstart.ipynb).
> Building from source still works: `git clone … && cd q-trust/inspector && pip install -e .`

### 🐳 2 minutes — zero-config demo stack (no `.env` needed)

```bash
cd q-trust
docker compose -f docker-compose.demo.yml up -d --build
```

Frontend at `http://localhost:3000` · API at `http://localhost:3001` (loopback-only).
This standalone demo file needs **no secrets and no `.env`**: in-memory stores,
dev posture, public verification open to every visitor. Operator-gated routes
stay closed (the demo holds no admin key). See `docs/DEMO_RUNBOOK.md` for the
judge walkthrough.

### 🐳 10 minutes — full production stack on Docker

```bash
cd q-trust
cp .env.example .env      # set REDIS_PASSWORD, POSTGRES_PASSWORD, GRAFANA_PASSWORD
docker compose up -d --build
./scripts/verify_all.sh   # 9-step full-stack verification
```

Dashboard at `http://localhost:3000` · API at `http://localhost:3001` · Grafana at `http://localhost:3002` · public verification page at `/v/<asset-id>`.

### 📜 2 minutes — issue and verify a certification bundle

With the backend running (`QTRUST_API_KEY` set):

```bash
# Issue a policy-gated, Ed25519-signed assurance bundle (operator key)
curl -sS -X POST http://localhost:3001/v1/certify \
  -H "x-api-key: $QTRUST_API_KEY" -H 'content-type: application/json' \
  -d '{"org":"0x1111111111111111111111111111111111111111","policy":"default"}' \
  > bundle.json

# Verify offline with either implementation — exit 0 means all checks passed
cd backend && npm run certify:verify -- ../bundle.json
cd ../sdk && pip install -e . && python -m qtrust.bundle ../bundle.json   # the repo root's qtrust/ (ML factory) shadows sdk/qtrust
```

`CERTIFIED` bundles verify without trusting the issuer's database: the evidence
records travel with the bundle and are committed through a Merkle root and an
Ed25519 proof. Expiry, tampering and policy refusals are first-class outcomes.

<details>
<summary><b>🧩 Per-component development setup</b></summary>
<br/>

```bash
# Contracts (Foundry — 255 test functions incl. invariant + fuzz + attack)
cd contracts && forge test

# Planner (PyTorch Geometric)
cd planner && python -m qtrust_planner.train
python -m qtrust_planner.predict /tmp/bank_cbom.json

# SDK
pip install -e ./sdk && python -c "from qtrust import QTrustClient; print('OK')"

# Backend (Fastify 5)
cd backend && npm install && npm run build

# Frontend (Next.js 16)
cd frontend && npm install && npm run dev
```

</details>

<details>
<summary><b>🐍 Use the Python SDK</b></summary>
<br/>

```python
from qtrust import QTrustClient, CBOM, CBOMEntry, RiskScoringEngine

client = QTrustClient(rpc_url="https://sepolia.base.org")

# Verify an on-chain CBOM registration
exists, active, org_did = client.verify_asset("0x...")

# Score a finding locally
engine = RiskScoringEngine()
score = engine.calculate({"algorithm": "RSA-2048", "hndl_exposure_score": 0.5})
print(score.risk_level, score.overall_risk_score)
```

</details>

---

<a name="onchain"></a>
## ⛓ On-Chain Layer (Base L2)

Ten UUPS-upgradeable registries behind a **7-day timelock**, governed through a separate governance contract, with **EIP-712 gasless submission** paths for all write types. Design decisions are recorded as [ADRs](docs/adr/).

<details>
<summary><b>📋 The 10 registries and the governance contract</b></summary>
<br/>

| Contract | Purpose |
|---|---|
| `AssetRegistry` | CBOM hash registration & verification |
| `VendorRegistry` | PQC-readiness attestations |
| `MigrationRegistry` | Migration step recording |
| `AuditRegistry` | Third-party audit attestations |
| `EvidenceRegistry` | Evidence ledger root anchoring |
| `ComplianceAttestation` | Compliance score attestation |
| `TrustAnchorRegistry` | Issuer accreditation |
| `RevocationAnchor` | Merkle-root revocation |
| `PolicyCommitment` | Versioned policy hashes |
| `SchemaRegistry` | Schema registration |
| `QTrustGovernance` | Timelock-controlled admin |

Key ADRs: [ADR-0002 — EIP-712 gasless relay](docs/adr/0002-eip712-gasless-relay-all-writes.md) · [ADR-0003 — UUPS + timelock](docs/adr/0003-uups-timelock-governance.md) · [ADR-0001 — Base L2 selection](docs/adr/0001-base-l2-selection.md)

</details>

---

<a name="gpu"></a>
## 🧠 GPU-Accelerated Analytics (optional)

On CUDA hardware (`QTRUST_GPU_ENABLED=true`), Q-Trust unlocks **six GPU features**:

| # | Feature | Hardware |
|---|---|---|
| 1 | 100K-graph BF16 GNN training | A100-class |
| 2 | Timing side-channel analysis of PQC implementations (liboqs traces) | A100-class |
| 3 | Shor quantum-threat estimation & simulation | A100-class |
| 4 | RL migration agent training (vectorized PPO, 4K×64 env rollouts) | A100-class |
| 5 | GPU-batch risk scoring for enterprise scans | any CUDA |
| 6 | CBOM anomaly detection | any CUDA |

Exposed via REST (`/v1/gpu/*`) and surfaced in the dashboard's **Side Channel** tab. Methodology & checkpoints: [docs/GPU_FEATURES.md](docs/GPU_FEATURES.md).

---

<a name="ecosystem"></a>
## 🧩 Ecosystem & Packages

Q-Trust ships as an installable repo plus two published PyPI packages. Both are live — `qtrust-inspector` **2.2.1** and `qtrust-sdk` **2.3.1**, re-checked against the PyPI API on 2026-12-14 — so `pip install` is enough to use the scanner or the SDK. Clone the monorepo when you want to change Q-Trust itself; the backend and planner services run as containers, and the full protocol lives on the docs site. Take the piece you need:

**🐍 `qtrust-sdk` — the Python client: on-chain CBOM registration, gasless attestations, risk & compliance engines, W3C VCs + DIDs**

```bash
pip install qtrust-sdk
# or, from a monorepo checkout:
# git clone https://github.com/humoge7502/q-trust && cd q-trust && pip install -e ./sdk
```

```python
from qtrust import QTrustClient, CBOM, CBOMEntry

client = QTrustClient(
    private_key="0x...",
    rpc_url="https://sepolia.base.org",
    asset_registry_address="0x...",
)

cbom = CBOM(
    org_did="did:ethr:0x...",
    generated_at=1700000000,
    scanner_version="1.1.0",
    assets=[CBOMEntry(asset_type="tls_cert", algorithm="RSA-2048", location="example.com:443")],
)
asset_id, cid = client.register_cbom(cbom)   # → on-chain attestation + IPFS CID
```

**🔎 `qtrust-inspector` — the `crypto-inspector` CLI: all 10 scanner modules, one command**

```bash
pip install qtrust-inspector
# or, from a monorepo checkout:
# git clone https://github.com/humoge7502/q-trust && cd q-trust/inspector && pip install -e .
```

```bash
crypto-inspector scan example.com --risk --compliance nist,cnsa
```

| Package | What it does | PyPI | Docs |
|---|---|---|---|
| `qtrust-sdk` | Python client — CBOM registration, EIP-712 gasless signing, risk & compliance engines, W3C VCs + DIDs | [2.3.1](https://pypi.org/project/qtrust-sdk/) | [sdk/README.md](sdk/README.md) |
| `qtrust-inspector` | `crypto-inspector` CLI — 10 scanner modules → risk report, CycloneDX 1.7 CBOM, SARIF 2.1 | [2.2.1](https://pypi.org/project/qtrust-inspector/) | [inspector/README.md](inspector/README.md) |
| Docker images | Fastify API + relayer and GNN planner microservices — `ghcr.io/humoge7502/qtrust-backend` · `qtrust-planner` | GHCR — built by [publish-docker.yml](.github/workflows/publish-docker.yml) on `vX` tags | [docker-compose.yml](docker-compose.yml) |
| Docs site | Whitepaper, ADRs, deployment guides, runbooks, performance methodology | — | [humoge7502.github.io/q-trust](https://humoge7502.github.io/q-trust) |

> 📦 PyPI releases flow through [`publish-pypi.yml`](.github/workflows/publish-pypi.yml) (trusted publishing) · GHCR images through [`publish-docker.yml`](.github/workflows/publish-docker.yml) on `vX` tags.
>
> 🚧 Docs v2 — a VitePress site is staged in [`docs-v2/`](docs-v2/), migration-ready.

---

<a name="roadmap"></a>
## 🗺 Roadmap

```mermaid
gantt
    title Q-Trust Roadmap (dates indicative)
    dateFormat YYYY-MM
    axisFormat %b %Y

    section Landed
    Registries, governance, tests    :done, 2025-11, 2026-02
    v2.0 scanner (10 modules)        :done, 2026-02, 2026-05
    GNN planner (synthetic τ 0.975)    :done, 2026-03, 2026-06
    7 CI pipelines + docs site       :done, 2026-05, 2026-07
    Base Sepolia deployment (8/10)   :done, 2026-08, 2026-10

    section In flight
    External security audit          :active, 2026-10, 2026-12

    section Next
    Multi-chain anchoring            :2026-12, 2027-03
    ZK compliance proofs             :2027-01, 2027-06
    Enterprise pilot expansion       :2027-03, 2027-09
```

| Status | Milestone |
|:---:|---|
| ✅ | v2.0 — 10-module scanner, 13 compliance frameworks, CycloneDX 1.7 + SARIF 2.1 |
| ✅ | GNN planner (synthetic τ 0.975; real-estate optimum E-09) + RL migration agent |
| ✅ | Bank pilot end-to-end demo (`pilot/`) |
| ✅ | Base Sepolia deployment (8 of 10 registries live; 4 assets anchored) + public verification page at `/v` |
| 🔄 | Independent security audit |
| ⬜ | Multi-chain anchoring beyond Base |
| ⬜ | ZK compliance proofs (private attestations) |

---

<a name="reality"></a>
## 🧪 Reality Check

Read this before trusting the stack with anything real:

- **No independent audit** — contracts have never been reviewed by an external firm; treat them as reference implementations.
- **Testnet deployment only** — 8 of the 10 UUPS registries are live on Base Sepolia (chain 84532), verified 2026-12-11 (all return bytecode; `assetCount()` = 4). Not deployed to mainnet; local-anvil addresses in `.env.example` are for development only.
- **Relayer trust** — all gasless writes flow through a backend-held key; the timelock controller is currently administered by the deployer EOA.

Found a security issue? Follow the [responsible-disclosure policy](SECURITY.md) — SLA: critical **48 h** / high **72 h**.

> 💬 **Maintainer's note:** this repo runs [pqc-scan.yml](.github/workflows/pqc-scan.yml) on itself every Monday — the protocol eats its own cooking.

---

<a name="docs"></a>
## 📚 Documentation

<div align="center">

<b>Full docs site → <a href="https://humoge7502.github.io/q-trust">humoge7502.github.io/q-trust</a></b>

</div>

| Doc | What it covers |
|---|---|
| [Whitepaper](docs/WHITEPAPER.md) | Protocol specification and threat model |
| [Architecture](docs/ARCHITECTURE.md) | System design, data flow, trust model |
| [Repository layout](docs/REPOSITORY_LAYOUT.md) | Directory conventions, artifact policy and staged cleanup |
| [Project history](reports/project-history/README.md) | Dated engineering reports, roadmaps and scorecard |
| [ADRs](docs/adr/) | All 7 architecture decision records |
| [Deployment guides](docs/deployment/) | Base Sepolia, multi-chain, go-live checklist |
| [Runbooks](docs/runbook/) | Incident response, backup & restore |
| [Performance](docs/PERFORMANCE.md) | k6 load tests, GPU latencies |
| [Case study](docs/case-studies/) | `example.com` — TLS → CBOM → on-chain → verify |
| [Bank pilot](pilot/) | End-to-end PQC migration demo |

> 🚧 **VitePress v2 site** — staged in [`docs-v2/`](docs-v2/), migration-ready (brand-dark, Mermaid-native).

---

<a name="factory"></a>
## 🏭 ML Factory — Labelled Data Pipeline for Migration Decisions

> **Stop thinking "How do I train my GNN on more data?" → Start thinking "How do I build a trustworthy labeled dataset?"**

Q-Trust's **64-section ML strategy** is laid out in the [ML Factory strategy](qtrust/README_FACTORY.md) and `qtrust/`. Each item below names the module that exists for it. This is a plan with code behind parts of it, not a completed programme — see [PROJECT_SCORECARD.md](reports/project-history/PROJECT_SCORECARD.md) for what has been measured:

```
                         Q-TRUST ML
   DISCOVERY ML          RISK ML              GRAPH ML
   └─ crypto detection  ├─ exposure          ├─ blast radius
                        ├─ HNDL              └─ prioritization
                        └─ business impact
                 MIGRATION INTELLIGENCE → CP-SAT/RL → DIGITAL TWIN
```

**Factory pipeline `qtrust/` + `qtrust_bench/` + `dvc.yaml`:**

* **Data:** `qtrust_data/raw → bronze → silver → gold → splits` (GitHub/packages/CodeQL/Semgrep/AST/runtime → weak labeling → human gold 7 dims: algorithm/primitive/role/location/reachability/sensitivity/criticality) — DVC versioned, hash-anchored → Merkle → on-chain (`qtrust/data/lineage.py:16`).
* **Labeling:** Weak LFs → training, gold → validation (never mix, `qtrust/labeling/weak.py:76`), active learning uncertain → human → retrain (`qtrust/labeling/active_learning.py:27`).
* **Anti-circular:** Risk NOT trained on own risk formula (`qtrust/models/risk/model.py:10`) — designed for expert pairwise preferences (`QTrust-RiskBench` schema, §12) → LambdaMART/GNN → Kendall τ vs experts, not heuristic. **Not yet collected:** the only preference data in the repo is a labelled synthetic demo (`qtrust_data/gold/riskbench-v1`, 10,000 pairs), not human annotation.
* **Progressive GNN:** synthetic → open-source → real → expert → temporal (`qtrust/models/graph/model.py:25`), Temporal predicts future crypto debt (§46, `qtrust/models/temporal/model.py:18`).
* **Benchmarks:** 5 levels (§31, `qtrust/benchmarks/`): synthetic (heuristic allowed), open-source (unseen repos), expert (pairwise), temporal (2026), adversarial (obfuscation §40) + migration outcomes (git-history mining §17). Report ranking metrics with their sample sizes (critical recall, NDCG@50), not "Accuracy 97%" (`qtrust/evaluation/metrics.py:33`). The figures in `qtrust_bench/README.md` are targets to reach, not measurements.
* **What-If Engine** (`qtrust/models/what_if.py:13`): "If I replace RSA-2048 with ML-DSA-65 → Risk 87→12, Cost 43h, Failure 8.2% → Recommended? 94%".
* **MLOps:** Versioned `risk-v3.2 + dataset hash` → Merkle → chain (`qtrust/mlops/registry.py:29`), shadow mode `rule→prod, ML→shadow 30-60d` (§53), gates `Critical Recall≥97%, ECE≤0.05` (`qtrust/mlops/registry.py:36`).

**Run factory:**
```bash
dvc repro
python scripts/train_factory.py --phase all
python -m qtrust.evaluation.run_all --splits qtrust_data/splits --out qtrust_bench/evaluation/report.json
```

**What exists today (not a comparison with other vendors):** TLS inventories from 277 public endpoints (42 host-disjoint CBOMs), a source-disjoint code corpus (17,171 files from 58 sources), **F1 0.9205** clean code detector (0 % train/eval path overlap), doctrine-labeled ranking (the expert pairwise-label loop is the open roadmap item, not a shipped claim), LayerNorm GNN **τ 0.97 on the synthetic-scale suite** (real-estate LOO τ-b 0.7263 — a tie with the doctrine heuristic), side-channel detector on real liboqs traces, and closed-loop twin feeding outcomes back to training (§48). Dataset > architecture.

See `qtrust/README.md` and the [ML Factory strategy](qtrust/README_FACTORY.md) for the full 64-section plan and its status.

---

<a name="contributing"></a>
## 🤝 Contributing

PRs are welcome — read [CONTRIBUTING.md](CONTRIBUTING.md) for dev setup, pre-commit hooks and PR conventions.

**CI runs on every push & PR:**

| Pipeline | Checks |
|---|---|
| `ci.yml` | Foundry unit/invariant/fuzz/attack · pytest · vitest · Playwright · Hypothesis |
| `security.yml` | npm audit · pip-audit · secret scanning |
| `halmos.yml` | EVM symbolic execution (blocking) |
| `pqc-scan.yml` | Weekly post-quantum self-scan of this repo |
| `publish-*.yml` | Docker (GHCR) · PyPI (`qtrust-sdk`, `qtrust-inspector`) |
| `docs.yml` | MkDocs Material → GitHub Pages |

Good first issues: [`good first issue`](https://github.com/humoge7502/q-trust/labels/good%20first%20issue) · Discussions: [Q&A](https://github.com/humoge7502/q-trust/discussions)

---

<a name="community"></a>
## 🌟 Community

Maintainer: [@humoge7502](https://github.com/humoge7502) · contributions welcome via [CONTRIBUTING.md](CONTRIBUTING.md).

📝 Essays: [*Why we published a benchmark we tied*](docs/essays/why-we-published-a-tie.md) — our evaluation philosophy.

---

<a name="license"></a>
## 📜 License

MIT — see [LICENSE](LICENSE). © Q-Trust Contributors.

<div align="center">
<img src="assets/wave-divider.svg" width="100%" alt=""/>

<br/>

<img src="assets/orbit-badge.svg" width="120" alt="Q-Trust orbit badge"/>

<b>Q-Trust</b> — trust, proven post-quantum.

<a href="#%EF%B8%8F-the-threat"><img src="https://img.shields.io/badge/%E2%AC%86_BACK_TO_TOP-00D9FF?style=for-the-badge" alt="Back to top"/></a>

<sub>Built with ❤️ and an unreasonable love for cryptographic inventory.</sub>

</div>

