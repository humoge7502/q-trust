# Mission 3 — 11 Owner Actions

Everything below needs the owner (repo/HF/Vercel authority). Nothing
here was done unilaterally. Ordered by leverage.

| ID | Action | Why | Effort |
|---|---|---|---|
| O-1 | **Unpause the Vercel deployment** (or confirm pause is intended) | Live acceptance is BLOCKED on it (`DEPLOYMENT_PAUSED`, Phase 8); site currently 503s for everyone | minutes |
| O-2 | **2-minute Space inference check**: open the HF Space, scan an md5 snippet + a pandas snippet, screenshot | Converts live inference NOT VERIFIED → VERIFIED (Phase 4) | 2 min |
| O-3 | **Regenerate or delete datasets `SHA256SUMS.txt`** | Current file covers an old layout, verifies nothing current (Phase 3/5) | small script run |
| O-4 | **Canonical-copy decision for v1 duplicate safetensors** (root vs `crypto_codebert/`), then delete the other | Byte-identical duplicates proven (Phase 5); ambiguity + 334 MB listing noise | HF repo edit |
| O-5 | **Base-model license sentence** on v4/v1 cards (cite CodeSearchNet terms or state position) | `CodeBERTa-small-v1` card declares no license; fine-tune cards assert MIT/Apache (Phase 5) | card edit |
| O-6 | **Whitepaper "production-ready" wording** review | Flagged NEEDS-QUALIFIER in claims audit C-9; investor-facing prose is owner's call | edit |
| O-7 | **Merge PRs**: #187 (Mission-2 package + HF audit + G-11) and this Mission-3 PR | Merge authority is owner-only by mission rules | review + click |
| O-8 | (Optional follow-up PR) Fix hardcoded Windows paths in 3 eval scripts (`DATASETS` env/arg) | Unblocks fresh-clone eval re-runs (Phase 3) | ~30 lines |
| O-9 | (Optional) Start Docker daemon / tag a `v*` release | Exercises image builds (Phase 8 BLOCKED) | machine-side |

## Explicitly NOT requested / not needed from owner

- No tokens or credentials (all checks above are dashboard-side).
- No paid services; HF assets are public-RPS-free.
- No decision needed on registry numbers — E-CANON is designated;
  disagreeing means proposing a different canonical policy with
  evidence, which the registry format supports.
