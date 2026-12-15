# 11 — Web3 positioning & the January build (strategy reconciliation)

**Date:** 2026-12-12. **Source:** an external DeFy'27 winning-strategy review
recommending Q-Trust be repositioned as *"QuantumShield for Web3"* under
**Open Innovation**, centred on a Verifiable Quantum-Readiness Passport.

This file reconciles that strategy against verified reality. Where the
strategy and the repository disagreed, the repository won. Nothing below
may be pasted into Unstop without re-checking it against
`01-ROUND1-SUBMISSION.md` (the submission of record).

---

## 1. Decision taken: positioning adopted, track NOT switched

| Strategy recommendation | Adopted? | Why |
|---|---|---|
| Reposition as on-chain trust / PQC security infrastructure for Web3 | **Yes** | Already true: 8 UUPS registries live on Base Sepolia (84532), `assetCount()` = 4, EIP-712 gasless relay, Ed25519-sealed bundles. Foreground it (see §3). |
| Make the Quantum-Readiness Passport the centrepiece | **Yes, with honest status** | Passport CLI is built, tested and signed (`inspector/qtrust_inspector/passport.py`, recomputable score, expiry + revocation). The `/passport` **page is merged to `main` but returns 404 on the live site** (re-verified 2026-12-12) because the Vercel site has not been rebuilt since PR #175. Say "in this repository", never "live", until a redeploy + `verify_live_routes.mjs` pass. |
| Submit under **Open Innovation** (TRK-03) | **No — TRK-02 Public Goods stays frozen** | Frozen 2026-12-12 in `01-ROUND1-SUBMISSION.md` and `hackathon/README.md`: Round 2 must build what Round 1 proposed, so the track is a commitment, not a preference. The strategy itself rates Public Goods a "strong fit" and natural fit (open scanner, public registry, verifiable attestations). The Web3 language below is written to work *inside* Public Goods: a neutral public trust record is exactly what that track asks for. Switching now would require rewriting all five answers and re-arguing the track-fit answer with three days left — risk without benefit. |
| Rename/branding "QuantumShield for Web3" | **No as a rename; yes as a demo frame** | Q-Trust is the product name on PyPI, on-chain and in every artifact. "QuantumShield" may be used in the pitch for the Web3 demo scenario only; do not rebrand artifacts or contracts. |
| Pricing $0 / $49 / $299/mo | **No** | That tiering contradicts the unit-economics model (`06-UNIT-ECONOMICS.md`: $15k–40k report, $60k–250k/yr certification, 85% modelled gross margin at the $155k mid-band) and the founder OS offer (`ops/roadmap/OFFER-VALIDITY-REPORT.md`, $15k Validity Report). Sub-$300/mo SaaS tiers are unadopted hypotheses from the external review; importing them would undercut the only economics that have been modelled. Keep the existing "priced hypothesis, no customer yet" honesty. |
| AI model correction (legacy v1 checkpoint is leaked; quote clean v4) | **Yes — already the model of record** | `01-ROUND1-SUBMISSION.md` "Model of record" table: CodeBERTa v4, clean F1 **0.9205** (P 0.9264 / R 0.9146, 0% train/eval overlap); v1 0.9395 retracted (87.6% eval-path leakage); not reproduced, so never a result (correction note in `01-ROUND1-SUBMISSION.md`): F1 0.9525. The public browser demo loads `KRISHNAPURI/q-trust-crypto-detector`, not the legacy checkpoint — but it is a standalone HF Space, **not** wired behind a product route yet. |

## 2. Claim audit of the strategy's P0 list (verified 2026-12-12)

| Strategy P0 | Reality today | January action |
|---|---|---|
| 1. Working Base Sepolia demo (addresses, tx hash, independent verify, revocation) | **Mostly built.** 8 of 11 registries deployed on Base Sepolia with verifiable addresses (`01-ROUND1-SUBMISSION.md` Q4); `assetCount()` = 4 readable by any contract via public RPC; EIP-712 `registerCBOMSigned` + relayer with nonce/role checks; offline bundle verification works with no network. **Not yet:** a one-click "anchor this scan → show tx hash" flow in the live UI, and a live on-stage revocation transaction (revocation is signed-offline + on-chain Merkle root; the runbook already words this honestly). | Keep as Round 2 delta **A** in `09-ROUND2-SCOPE.md` (trustless verifier: attestation ID → `eth_call` → offline Ed25519/Merkle check, backend stopped). The anchor-and-tx-hash UI step joins it *only* if A lands by hour 5. |
| 2. Web3-specific scanner (Solidity API discovery, EVM dependency inventory, wallet/signature inventory) | **Not built.** Code search 2026-12-12: zero Solidity/`.sol` handling in `inspector/` and `scanner-service/`. The scanner inventories TLS, SSH, source (15 languages, none of them Solidity), manifests, binaries, configs into a CycloneDX 1.7 CBOM. | **New January candidate — scope it or drop it.** Smallest honest version: a Solidity/ECSolidity-call-pattern extractor (ecrecover, keccak usage, signature libraries, imported crypto libs) feeding the same CBOM schema, demoed on Q-Trust's own `contracts/src`. Time-box 4 hours; if it fails, do not claim it — the generic scanner + own-contract CBOM still demonstrates the pipeline. This must be named in Round 1 only as onsite scope if committed (see §4). |
| 3. Quantum-Readiness Passport page | **Built in repo, 404 live.** `passport.py` + `/passport` page merged to `main` (PR #175); live site not rebuilt (Vercel token dead — user-owned blocker). Passport contents match the strategy's spec except issuer identity is an Ed25519 key (pin via `--trust-anchor`), and it deliberately excludes the CBOM: a passport proves *counts + integrity*, the bundle carries the evidence. | Pre-event: redeploy when the Vercel token is fixed, then `node scripts/verify_live_routes.mjs https://q-trust-nu.vercel.app`. Onsite: judge opens `/passport`, sees discovered / needs-review / planned / **verified** split, expiry, revocation status — a plan never counts as a migration. |
| 4. End-to-end demo: sample protocol → scan → CBOM → risk → passport → Base tx → public verify | **Offline half built and passing.** `hackathon/demo/run_demo.py` (scan → attest → verify → tamper, ~4 s, no network) and `run_pqc.py` (ML-KEM/ML-DSA/SLH-DSA measurement → passport → verify → tamper) both pass on `main` (clean-clone gate, `scripts/clean_clone_check.sh`). The Base-tx step is the missing join. | The 24-hour demo path in `04-DEMO-AND-RUNBOOK.md` stands. Add the tx step only behind delta A; never let the live-chain step jeopardise the offline floor that cannot fail on venue wifi. |

**P1/P2 items disposition:** AI migration copilot — partial (`qtrust explain` narration +
deterministic NIST/CNSA fallback exist; Adaption fine-tune is Round 2 delta C).
Multi-protocol dashboard — sample/seed data only, must stay labelled as sample.
Security/reliability (EIP-712 replay, relayer guard, rate limiting, expiry/revocation,
permission tests) — substantially built and tested; keep out of the pitch unless asked.
ZK/selective disclosure — explicitly out of scope for 24 hours (already stated in
`01-ROUND1-SUBMISSION.md`). GitHub Action + public registry search — post-hackathon.

## 3. The positioning, as adopted (inside TRK-02)

Use this framing in the pitch and, where it strengthens Q3/Q4 without changing
any factual claim, in the submission text:

> **Q-Trust: verifiable post-quantum trust infrastructure.** Discover → Score →
> Plan → Attest. AI and static analysis run off-chain (source code and full CBOMs
> never go on-chain); Base Sepolia carries only the evidence Merkle root, issuer
> accreditation, revocation roots and policy commitments — so anyone can verify
> integrity, provenance, timestamp and revocation *without trusting Q-Trust's
> database*, and other contracts can read the attestation and gate on it.

**Mandatory honesty lines (keep in every version):**

- The passport is an *evidence-backed assessment of specified cryptographic
  controls and migration status* — not a security certification and not a
  guarantee that a protocol is safe.
- Eight registries live on Base Sepolia; three more exist in code. `/passport`,
  `/pqc-lab`, `/ledger` are in the repository, not yet on the rebuilt live site.
- No organisation pays for Q-Trust yet; all prices are modelled hypotheses.
- The detector of record is v4 at clean F1 0.9205; the v1 figure was retracted
  for leakage and is quoted only as history.

## 4. Round 1 → Round 2 delta (amended, still three commitments)

`09-ROUND2-SCOPE.md` remains the plan of record. The strategy's P0s map onto
it without adding a fourth commitment:

1. **Trustless public verifier** (delta A) — now explicitly includes the
   strategy's "judge verifies it themselves": public RPC read, offline verify,
   tamper → one red check, backend stopped — plus the contract-side gate read
   (`verifyAsset(assetId)` → `exists, active, orgDid`) on a real anchored asset.
2. **Green dependency audit** (delta B) — unchanged; threshold stays `high`.
   (Frontend lockfile already remediated locally to 0 high / 0 critical in the
   PR #186 stack; the onsite claim stands only for what is merged and green.)
3. **Adaption remediation classifier** (delta C) — unchanged; side-by-side
   baseline-vs-fine-tuned table, loss published if it loses.

Solidity scanning (§2, P0-2) joins the onsite scope **only** if it is added
to the Round 1 submission text before submitting — Round 2 must build what
Round 1 proposed. If added, it replaces nothing; it becomes a time-boxed
extension of delta A/C plumbing (same CBOM schema), with a hard 4-hour box
and a revert-or-claim decision at hour 13.

## 5. Still user-owned (not code; unchanged by this reconciliation)

- Team of 4–6 registered on Unstop and **every member checked in** at
  checkin.daocommunity.in (BharatLiquid, Heap Heap Hurray with the
  confirmation email, Adaption signup with 1,250 credits). Deadline
  **24 Dec 2026 23:59 IST (extended) — submit by 22 Dec.**
- Working Vercel token (`VERCEL_TOKEN` secret currently dead) → promotes
  `/passport`, `/pqc-lab`, `/ledger` from 404 to live; then re-run
  `scripts/verify_live_routes.mjs`.
- Rotate the Hugging Face token that was pasted in plaintext chat earlier
  (treat as compromised; rotate on huggingface.co, never paste the new one).
- PR sequence #185 → #186 merges in the normal, no-bypass order.
