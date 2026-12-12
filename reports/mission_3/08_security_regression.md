# Mission 3 — 08 Security Regression (Phase 7/12)

Scope: verify Mission 3's changes introduced no security regression,
and record Phase 7's boundary findings. Missions 1–2 security fixes
(proxy invariant, CSP tiers, SSRF pinning, governance allowlist,
revocation one-shot, rate limits) were not modified this mission.

## Findings this mission

| ID | Finding | Severity | Disposition |
|---|---|---|---|
| S3-1 | Snippet responses carried false ML lineage (trust/integrity defect, not a vuln per se) | HIGH (integrity) | Fixed Phase 1: frozen pattern identity, closed schema, absence tests |
| S3-2 | Fastify default AJV scalar coercion: `{"code":42}` scanned as `"42"` instead of rejected | LOW (boundary hygiene; benign outcome — honest empty findings) | Fixed Phase 7: `ajv.customOptions.coerceTypes:false`; full suite (430p) proves no route depended on coercion |
| S3-3 | Forged identity fields in request echoed anywhere | — | Proven impossible: forged payloads 200-with-server-identity or 400; response never contains forged strings (adversarial tests) |

## Regression evidence (this session)

| Suite | Result |
|---|---|
| Backend unit (33 files) | **430 passed, 2 skipped** |
| Backend build (`tsc`) | rc 0 |
| Frontend unit (46 files) | **339 passed** |
| Frontend prod build | rc 0 |
| SDK (pytest, qt-venv) | **109 passed, 1 skipped** (includes G-11 did tests) |
| Metric Consistency Gate | PASS |
| Checkpoint manifest | 7/7 OK |

Test-count integrity note: an intermediate 432 count was traced to two
throwaway perf-probe files that survived in the tree (failed `rm` from
wrong cwd); deleted, recount clean at 430. The drift was caught by
noticing the unexplained delta — the habit this mission is about.

## Known residuals (unchanged, carried from Mission 2 §17)

- Session tokens: sliding expiry, no absolute cap.
- Fastify body-schema validation precedes auth 401 (400-before-401);
  valid bodies still require keys.
- Static-tier CSP keeps `'unsafe-inline'` (nonce tier is dynamic-only).
- Dev-open auth only when no keys + non-production (fail-closed in prod).

None re-litigated or weakened here; no test was weakened to pass —
the one failing assertion encountered (coercion probe) led to a
production fix, not a test edit.
