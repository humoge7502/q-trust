# Q-Trust — Bound Assessment Manifest Schema (Mission 4, R-1)

Source of truth: `backend/src/services/assessment-manifest.ts`.

## Fields

| Field | Type | Meaning |
| --- | --- | --- |
| `schema_version` | `1` | Manifest schema version. Anything else → UNSUPPORTED verdict. |
| `assessment_id` | sha256 hex | Content-derived: sha256 over the identity tuple below (excludes `created_at`). Same inputs → same id. |
| `repository` | `owner/name` | Canonical GitHub repository. |
| `commit_sha` | 40-hex | **Resolved immutable commit SHA** — never a branch/tag name. |
| `ref_input?` | string | The ref the caller asked for (audit trail only; not identity). |
| `scanner.engine_id` | string | e.g. `qtrust-inspector`, `semgrep`, `qtrust-pattern-ast-v1`. |
| `scanner.engine_type` | `pattern\|ast\|ml\|saas` | `model_id` may be non-null ONLY when `ml`. |
| `scanner.engine_version` | string | Tool version, verbatim. |
| `scanner.config_hash` | sha256\|null | Hash of effective scan config. |
| `scanner.model_id` | string\|null | Real checkpoint id; null for deterministic engines. |
| `assessment_policy` | string | e.g. `nist-sp800-131a+cnssa-2.0`. |
| `scan_type` | `source\|manifests\|full\|snippet` | What was scanned. |
| `findings_count` | uint | Number of findings in the evidence. |
| `findings_digest` | sha256 hex | Over {algorithm, severity, file, line} projection. |
| `evidence_digest` | sha256 hex | SHA-256 of the scanned archive bytes (repo scans). |
| `created_at` | ISO string | Assessment time. Excluded from `assessment_id` by design. |
| `supersedes` | sha256\|null | Previous assessment in this lineage, or null. |
| `issuer_did?` | string | Optional issuer DID. |

## Identity & digest rules

- **Canonical JSON:** recursive sorted keys, `undefined` dropped
  (same algorithm family as `evidence-store.ts`).
- **`manifestDigest`** = sha256(canonical manifest JSON). This is the
  anchored commitment — change any bound field, digest changes.
- **`assessment_id`** = sha256(canonical identity tuple:
  schema_version, repository, commit_sha, scanner, assessment_policy,
  scan_type, findings_count, findings_digest, evidence_digest, supersedes).
  `created_at` excluded → re-assessing the same commit with the same
  evidence reproduces the same assessment (deterministic).
- **Validation is strict** (`validateManifest`): mutable refs rejected
  (40-hex required), `model_id` on a non-ML engine rejected, unknown
  `schema_version` → UNSUPPORTED, `assessment_id` recomputed and compared
  (tamper → INCOMPLETE verdict in the standalone verifier).

## Sample (generated this session, `evidence/qt-manifest-sample.json`)

```json
{
  "schema_version": 1,
  "assessment_id": "…(sha256 of identity tuple)…",
  "repository": "humoge7502/q-trust",
  "commit_sha": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "scanner": { "engine_id": "qtrust-inspector", "engine_type": "ast",
               "engine_version": "1.0.0", "config_hash": null, "model_id": null },
  "assessment_policy": "nist-sp800-131a+cnssa-2.0",
  "scan_type": "source",
  "findings_count": 2,
  "findings_digest": "bbbb…(64 hex)",
  "evidence_digest": "cccc…(64 hex)",
  "created_at": "2026-12-12T00:00:00.000Z",
  "supersedes": null
}
```
Manifest digest of the sample: `85c22095a415aa819fa27dc9bc8e1aaf767468564261fc52e7f8f55011ca9024`
(deterministic — recomputed via `manifestDigest()`; `assessment_id`
excludes `created_at`, so re-issue at a different time yields the same id).

## Tamper evidence (exercised this session)

Setting `findings_count: 99` on the sample → standalone verifier returns
`INCOMPLETE / "assessment_id does not match identity fields (tampered or
stale)"`, CLI exit code 2. The id check catches any bound-field edit
without needing the chain at all.
