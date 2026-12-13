# Q-Trust — Multi-Engine SARIF Evidence (Mission 4, Phase 7 / R-10)

## Design (`backend/src/services/sarif-multi-engine.ts`)

Pure normalizer/merger (no I/O). Callers run tools; this module merges.

- **Identity preservation is absolute:** engine name/version come from each
  SARIF run's driver verbatim. The caller-supplied expected name is only a
  cross-check; on mismatch the document's identity wins and the mismatch
  is surfaced (`identity_mismatch` → recorded in `engines_unavailable`
  with the reason, findings still attributed to the real tool).
- **Rule ids** are prefixed with the engine (`semgrep:qtrust-weak-hash-md5`,
  `trivy:CVE-…`) so ids from different tools can never collide; the raw id
  is kept alongside.
- **Severity** maps SARIF levels (error→high, warning→medium, note→low,
  else→info) with fallback to the rule's `defaultConfiguration.level`.
- **Honest labeling:**
  - `multi_engine` is true **only** when ≥2 engines actually produced runs.
  - Engines requested but unavailable/failed/invalid appear in
    `engines_unavailable` with a reason — never silently omitted.
  - Invalid SARIF counts as unavailable, not as a clean zero-finding run.
- **Deterministic:** findings sorted by (engine, rule, file, line);
  `findings_digest` = sha256 over the canonical projection — input order
  does not change the digest (tested).

## Runner (`backend/src/scripts/multi-engine-scan.ts`)

Runs installed engines against a target directory:

- **semgrep** with the pinned local rulepack
  `backend/rules/qtrust-crypto.yaml` (3 rules: weak-hash-md5,
  weak-hash-sha1, insecure-random). Local + pinned beats `--config auto` /
  registry packs for reproducibility: semgrep 1.187.0's `auto` config
  refuses to run with metrics off, and registry packs failed here.
- **trivy fs** SARIF when binary + vulnerability DB are available.

`--metrics=off` is used for semgrep (no phone-home); the npm-spawned
process is timeout-bounded (240s semgrep / 300s trivy) and any spawn
failure becomes an explicit unavailable entry.

## Live evidence (this session, fixture repo with MD5 calls in .py + .js)

```
multi_engine=false findings=2 run=[semgrep@1.187.0:2] unavailable=[trivy]
digest=981859ec22375b1118230878eaff391fb629d76559a1712b0b6cf95b5b37077b
semgrep:qtrust-weak-hash-md5  src/a.py:2  medium
semgrep:qtrust-weak-hash-md5  src/b.js:2  medium
```

Full merged document: `evidence/qt-multi.json`.

**Trivy honesty note:** trivy's 148.35 MiB vulnerability DB download
repeatedly failed on this network (OCI copy EOF, context deadline across
three attempts). The runner therefore reports trivy as *unavailable* —
the correct, honest output — and the merged evidence is labeled
single-engine. On a network where the DB downloads, the same runner
produces a genuine two-engine merge with no code change. (Unit tests
cover the two-engine path with a synthetic trivy SARIF.)

## Tests (`backend/tests/sarif-multi-engine.test.ts`, 9 tests)

- Identity + prefixed rule ids preserved; levels mapped; rule-default
  fallback.
- Identity mismatch: document wins, mismatch surfaced.
- Single-engine ⇒ `multi_engine=false`; two engines ⇒ `true`;
  unavailable listed with reason; invalid SARIF ⇒ unavailable.
- Determinism: shuffled input order → identical findings + digest.
