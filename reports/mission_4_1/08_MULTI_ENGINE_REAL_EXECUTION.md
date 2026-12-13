# Mission 4.1 — Multi-Engine Real Execution (Phase 5)

## Root cause of Mission 4 trivy failures

Trivy downloads a 147.61 MiB OCI vulnerability DB with **no resume** and a
5-minute default timeout (`TRIVY_TIMEOUT`). On this network the default
mirror (`mirror.gcr.io/aquasec/trivy-db:2`) trickled at ~250–550 KiB/s and
died (OCI copy EOF / context deadline) three times. Official troubleshooting
(trivy.dev) prescribes: longer `--timeout`, alternate registry, proxy envs.

## Fix applied (`backend/src/scripts/multi-engine-scan.ts`)

Runner now defaults (env-overridable):
- `TRIVY_DB_REPOSITORY=ghcr.io/aquasecurity/trivy-db:2` (official GHCR path)
- `TRIVY_TIMEOUT=20m`
- Warm-up `trivy fs --download-db-only`, then scans with `--skip-db-update`

## Genuine two-engine result (this session, fixture repo)

Fixture: `hashlib.md5` calls (.py+.js) + `requirements.txt` pinning
`requests==2.19.1`, `urllib3==1.24.1`.

```
multi_engine=true findings=20
run=[semgrep@1.187.0:2, Trivy@0.76.2:18] unavailable=[]
digest=ffffc12c25b7f785bd71fd874c721e6fdaaf6503815c58f491f4411f01d71063
semgrep semgrep:qtrust-weak-hash-md5 (x2, medium)
Trivy   Trivy:CVE-2018-18074 (high), CVE-2018-25091, … (18 total)
```

Reproduced identically on re-run (same digest). Evidence:
`evidence/multi-engine-two-engine.json`, `evidence/trivy-raw.sarif`
(raw trivy SARIF, driver "Trivy" 0.76.2, 18 results).

## Honesty notes

- This is a REAL two-engine execution over the same fixture tree — the
  first genuine `multi_engine=true` in project history. Mission 4's
  single-engine labeling was correct behavior for its conditions.
- Engine identities preserved verbatim (semgrep rule ids prefixed,
  Trivy CVE rule ids prefixed); severity mapping error→high/warning→medium
  verified against trivy's own level mapping (CRITICAL/HIGH→error).
- Trivy license Apache-2.0, actively maintained (v0.77.0 current; we run
  0.76.2 — DB schema :2 compatible).
- No third engine integrated: semgrep (SAST) + trivy (SCA vulns) already
  cover disjoint, material classes. Adding more would be feature-count
  inflation at this stage.
