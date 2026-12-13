# 06 — SDK / Credential Trust (Phase H) + AI/ML (Phase J)

## SDK — VC fail-closed semantics (verified first-hand, Mission 1 + 2)

- `verify_credential` and `verify_credential_sync` both route through
  `_revocation_verdict`: no `credentialStatus` → valid+unchecked-flagged only when
  signature/expiry pass; `revoked is True` → invalid; **any other asserted status**
  (`"true"`, `1`, `False`, list) → invalid + unchecked. Live-probed in Mission 1.
- Assertion-key selection (`_select_assertion_key`): verificationMethod-id match →
  assertionMethod refs → fail-closed `None` when assertions are named but unresolvable →
  legacy authentication fallback only when no assertions exist.
- `_ed25519_verify` catches `(BadSignatureError, ValueError, TypeError)` → False;
  ImportError propagates with install hint. Signature length (64) enforced.
- Presenter binds `domain` to the verifier DID when specified.
- **Interop caveat (documented, not a forgery vector)**: `_signed_message` canonicalization
  is bespoke (sort-keys JSON of the pydantic dump), not JCS/RDFC. Internally consistent;
  third-party verifiers must replicate it exactly.

## SDK — did:web (audit G-7, commit `29591ee`)

`_did_to_url` never percent-decoded segments (spec violation) and accepted `..` segments
straight into the fetched URL path. Fixed: `unquote` per segment; reject empty/`.`/`..`/
slash/backslash-containing segments and slash-bearing domains with `ValueError`;
`_did_to_domain` matches (fragment stripped, lowercased). Parametrized tests cover literal
and encoded traversal (`%2E%2E`, `.%2e`), encoded slash, empty segment. Live probe
confirmed each rejection. SDK suite after fix: **102 passed, 1 skipped**.

Residual: DNS-rebinding snapshot detection still contacts the rebound host once before
comparing snapshots (pattern-inherent); redirect behavior (httpx does not follow by
default → error path) is fail-closed but untested by a dedicated case.

## Inspector — passport key (audit G-6)

Signing key was written with the default umask (world-readable). Now created via
`os.open(..., 0o600)` with best-effort chmod for pre-existing files. `cli.py` ast-parses;
full inspector suite is covered by CI (local py3.15 lacks torch_geometric support — the
Mission-1 environmental failure, CI py3.11 green).

## AI/ML accuracy & integrity (Phase J)

- All 29 `torch.load` sites pass `weights_only=True` (grep-verified Mission 2).
- Model hash ↔ artifact correspondence enforced in CI (`Verify .pt Checkpoint Manifest`
  job + `scripts/verify_models.sh` lineage). Planner verifies checkpoint before load
  (`planner/server.py` TM-PL-02).
- **Residuals (documented, unchanged)**: planner RL checkpoint verified only at boot
  (path-keyed cache); manifest enforcement is opt-in (`QTRUST_ENFORCE_MODEL_MANIFEST=1`
  not set in compose) — recommend the owner set it; scanner/planner serverless twins have
  silent heuristic fallbacks by design (embedded ONNX twin mirrors the service).
- No model artifacts were retrained or altered in Mission 2.
