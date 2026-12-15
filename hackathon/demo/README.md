# Q-Trust demo — reproducible in one clean clone

Three scripts, no cloud account, no API key, no model checkpoint. If any step
below fails on a fresh clone, that is a defect, not a setup quirk: open an issue.

## Requirements

- Python 3.10+ (a **64-bit** interpreter; 32-bit builds have no `cryptography` wheels)
- The `pqc` extra (`pqcrypto`, PQClean wheels) supplies the real ML-KEM/ML-DSA/SLH-DSA
  primitives. Without it `run_pqc.py` stops with an explicit "no post-quantum
  backend" message rather than faking a result.
- No network access is required at run time

## Run it

```bash
git clone https://github.com/humoge7502/q-trust.git
cd q-trust
python -m venv .venv
# Windows: .venv\Scripts\activate     macOS/Linux: source .venv/bin/activate
pip install './inspector[pqc]' ./sdk

cd hackathon/demo
python build_estate.py     # writes estate/ — a synthetic 24-file estate
python run_demo.py         # discovery → scoring → sealed evidence bundle
python run_pqc.py          # real FIPS 203/204/205 ops → signed passport → tamper test
```

Or run all of it in an isolated export, the way the Phase 1 gate is checked:

```bash
bash scripts/clean_clone_check.sh .          # from the repository root
```

## What each stage proves

| Stage | Output | What it demonstrates |
|---|---|---|
| `build_estate.py` | `estate/` | A realistic mixed estate with known-weak and post-quantum-ready assets |
| `run_demo.py` | `out/cbom.json`, sealed bundle | Discovery, risk scoring, CycloneDX CBOM and a verifiable bundle |
| `run_pqc.py` | `out/pqc-transition.json`, `out/passport.json`, `passport.pub` | Real ML-KEM/ML-DSA/SLH-DSA operations, a signed readiness claim a stranger can recompute, and tamper detection |

## Expected results (recorded 12 December 2026)

- NIST post-quantum readiness: **61.5 % (16/26 assets)**
- CNSA 2.0 readiness: **0/60**
- Evidence verification: **5/5 checks pass**
- Tamper test: editing one byte flips the bundle to `bundle valid = False`

If your numbers differ from these, the estate or the scanner changed — say so in
the pull request rather than editing the numbers here.

## Optional: the live on-chain read (needs network)

```bash
python prove_composability.py   # reads the deployed AssetRegistry on Base Sepolia
```

Calls `assetCount()`, then `getAllAssetIds(0, count)` and `verifyAsset(assetId)`
for every anchored asset with the same calldata a Solidity consumer emits.
Expected (verified 2026-12-14): **4/4 anchored assets return exists=true,
active=true** — the gate condition a lending or listing contract enforces.
No API key, no account, no permission from the issuer.

## Notes

- `out/passport.key` is a demo issuer key. Never ship it; the public anchor is
  `out/passport.pub`.
- `python run_pqc.py --iterations 5` repeats the primitive measurements.
- The estate is synthetic by design. Do not present its numbers as a customer
  assessment.
