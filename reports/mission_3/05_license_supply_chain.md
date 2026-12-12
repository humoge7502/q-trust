# Mission 3 — 05 License & Supply-Chain (Phase 5)

All license claims below were read from live HF cards/API this session
(not from prior notes). Deletion of any public artifact remains
owner-only; this phase proposes, never deletes.

## License provenance table

| Artifact | Declared license (live) | Source of truth | Gap |
|---|---|---|---|
| Repo (GitHub) | MIT | `LICENSE` (© 2024 Q-Trust Contributors) | — |
| `q-trust-crypto-detector` (v4) | **apache-2.0** | card frontmatter + API tags | Base-model terms unstated (below) |
| `q-trust-code-corpus-v4` | **apache-2.0** (packaging) | card body: *"License follows the upstream repositories… individual source files retain their original licenses"* | Honest deferral; per-file terms not enumerated |
| `q-trust-datasets` | **mit** | card frontmatter + API tags | Corpus files are redistributions of upstream OSS code — MIT claim over third-party code is only as good as each upstream license (per-file audit NOT VERIFIED) |
| `q-trust-codebert` (v1 legacy) | **mit** | card frontmatter + API tags | Same base-model gap as v4 |
| Space `q-trust-scanner` | apache-2.0 | card frontmatter `license: apache-2.0` | — |
| **Base `huggingface/CodeBERTa-small-v1`** | **none stated** | Hub API tags: no license tag; card README: no license section (checked this session) | **Real gap:** fine-tune cards (MIT/Apache) assert terms over weights derived from a base whose card declares none. CodeSearchNet upstream terms should be cited next to any weight license |

## Duplicate analysis (v1 repo)

`model.safetensors` (333,822,200 B) and
`crypto_codebert/model.safetensors` (333,822,200 B) share LFS oid
`f025d70e…` — proven byte-identical via `/tree?expand=true` **and**
independent HEAD `x-linked-etag` probes. Same for `config.json` pair
(689 B, identical size; tokenizer pair 3,705,799 B identical size).
The duplication doubles v1 storage (~334 MB wasted of 762 MB).

**Safe cleanup proposal (owner executes, nothing deleted here):**
1. Designate root copy canonical (it's what loaders resolving the repo
   root get; `crypto_codebert/` looks like a nested-checkpoint upload
   artifact).
2. Confirm no consumer pins the nested path: repo grep for
   `crypto_codebert/` in code/config (Phase 6 claims sweep will cover
   docs; code grep in this phase: only `models.sha256`-adjacent
   references — verify before action).
3. Delete nested safetensors (keep nested config/tokenizer only if a
   consumer needs the subdir layout), or replace with a symlink-free
   README pointer. HF LFS dedups storage server-side only within… —
   actually LFS stores by oid, so **storage cost may already be
   single-copy server-side**; the cost is user download confusion +
   repo size listing. Either way, one canonical path removes ambiguity.

## Supply-chain integrity cross-checks (this session)

- Repo `models.sha256` ↔ local files: **7/7 OK** (Phase 0).
- HF v1 `reports/models.sha256` == repo manifest: verified in HF audit
  (Mission 2) — re-confirmed file exists, 1,047 B.
- Corpus-v3 download SHA-256 == LFS oid: **VERIFIED**.
- Published datasets `SHA256SUMS.txt`: **stale** (old layout, no
  root-corpora lines) — regenerate or remove (owner action O-3 in
  `11_owner_actions.md`).

## Supply-chain risks worth naming

1. **License assertion risk** on fine-tuned weights (base card silent).
2. **Stale checksum file** giving false integrity comfort.
3. **Duplicate-path ambiguity** in legacy repo (two "canonical" weights).
4. **Unpinned CDN** in Space: transformers.js pinned by version
   (3.7.2) — good; no SRI hash possible on module import — residual,
   low (jsDelivr serves immutable version URLs).

## Verdicts

| Item | Verdict |
|---|---|
| Declared licenses read live for all 5 HF repos + root | VERIFIED |
| Base-model license gap | VERIFIED GAP (owner decision: cite CodeSearchNet terms or re-declare) |
| Duplicate safetensors byte-identity | VERIFIED (oid + etag) |
| Per-file upstream license audit of corpora | NOT VERIFIED (would require per-record source-repo license mapping — scoped as owner/follow-up work) |
