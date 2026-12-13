# Mission 4.1 — Contract Security & Upgrade Review (Phase 4)

## Storage layout (forge inspect, this session)

`ComplianceAttestation` slots: _roles 0 · _paused 1 · _attestations 2 ·
_attestationsByOrg 3 · _attestationsByFramework 4 · _domainSeparator 5 ·
nonces 6 · _cachedChainId 7 · _latestAttestation 8 · **_manifestBindings 9**
(appended by Mission 4; Initializable namespaced separately).
**Verdict: append-only, no collision with pre-existing state — UUPS-safe**
provided the upgrade adds no new variables before slot 9 (future rule:
new state goes at slot ≥10).

## Invariants (new this mission, 256 runs × calls)

Handler `ManifestBindingHandler` + suite `ManifestBindingInvariantTest`:

1. Bound digest never changes after bind (bind-once; poison-marker check).
2. `getAssessmentStatus` always in-enum; unknown id → Unknown (no crash).
3. Revoked attestation never reports Active.
4. Ghost bind successes == on-chain bound count.

Result: **PASS** (1 suite, 26.5s). Two test-harness bugs found+fixed along
the way (prank expiry across external-call boundary; fuzzer targeting
address-taking helpers) — recorded here because invariant harnesses fail
silently in exactly these ways; the fixes (startPrank, index-bounded
attestAs) are the durable pattern.

## Gas (forge gas-report, this session)

| Function | Median | Max | Note |
| --- | ---: | ---: | --- |
| attestCompliance | 367,717 | 367,717 | pre-existing path, unchanged |
| bindAssessmentManifest | 151,304 | 185,815 | new; ~2 string writes + mapping slots |
| getAssessmentStatus | 16,472 | 23,610 | read; supersession scan is O(org attestations) — fine at registry scale |

No packing/assembly optimization introduced: measured costs are modest and
the readable layout is worth more than ~30k gas at this scale. Trade-off
documented rather than silently optimized.

## Upgrade readiness

- ABI: ComplianceAttestation now bound in generator (11 contracts, F1).
- Storage diff: single appended mapping (above).
- Procedure (owner): deploy impl → timelock schedule (7-day
  TimelockController; upgrade selectors allowlisted per M2 G-2) → execute →
  verify `proxiableUUID()` + slot-9 binding readback on Sepolia fork first.
- Rollback: UUPS re-upgrade to previous impl via timelock (state at slots
  0–8 untouched; slot 9 ignorable by old impl).
- **Not executed** — owner key + timelock path required (§17).
