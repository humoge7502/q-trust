# Mission 4.1 — Release Readiness (draft, finalized at freeze)

## Readiness assessment

| Area | State | Evidence |
| --- | --- | --- |
| Code regressions | GREEN | 466b + 339f + 233 forge + 521 py (§14) |
| Verifier independence | PROVEN (offline + fixtures) | §06 CLI package, 17 tests, 15-probe red team |
| Multi-engine | PROVEN (live 2-engine) | §08 digest `ffffc12c…`, reproducible |
| Contracts | PROVEN invariants; upgrade NOT executed | §07 (slot-9 append, gas, invariants) |
| EAS live anchoring | NOT EXECUTED (owner key) | §05 readiness template — the single biggest remaining proof gap |
| Docker demo | Compose-valid + frontend image built; container-run pending backend image | §09 |
| Security | No P0/P1 open; RT-3/RT-4 fixed | §11 |

## Release gate recommendation

**Code-ready for owner-gated live steps.** The release sequence that
converts this into a 90+-claimable state:

1. Owner: EAS Sepolia registration + one attestation (§04 runbook) →
   capture chain-grade evidence into §05.
2. Owner: timelock UUPS upgrade (rehearse on fork) → slot-9 readback.
3. Container-run screenshots + 200-health captures (§09/§13).
4. Commit + PR (owner authorization) → CI green → merge (owner).

Until step 1 lands, external claims must read "anchor-ready,
independently verifiable offline" — never "publicly anchored".
