# DeFy'27 Audit — 08 Security Threat Model

Source: Agent 3 code-cited review (49 tool uses) + lead first-hand
verification of its three load-bearing gap claims. OWASP-aligned.

## Verified controls (lead-spot-checked where marked ✓)

Proxy default-deny + never lends server key to operator routes
(`api-route-policy.ts`, `route.ts:83-105`); fail-closed `requireApiKey`
(session tokens rejected for minting, `auth.ts:87-181`); two-tier CSP
(nonce tier strict; static tier keeps `unsafe-inline` — documented
residual); codeload host-pinned SSRF fix + redirect re-check
(`repo-scan.ts:143-157`); webhook SSRF: https+443-only, post-resolve
CIDR checks (`webhook.ts:27-83`); archive extraction filters
(symlink/device/traversal refusal, `scan_core.py:62-159`);
scan-root `realpath` re-check (`scanner.ts:160-177`); governance:
7-day timelock, role-grants-to-timelock-only, upgrade allowlist +
UUPS probe (`QTrustGovernance.sol:141-306` ✓ structure);
EIP-712 nonces + relayer financial guard (`attestation.ts:40-139`);
bundle verify fail-closed structure→digest→Merkle→signature→validity
(`certification.ts:582-641`). No LLM path exists (prompt-injection
surface ~zero today; becomes critical if an LLM planner is added).

## Risk register (residuals after verified controls)

| ID | Threat | Residual | Sev | Mitigation / roadmap |
|---|---|---|---|---|
| T-1 ✓ | Declared-size byte budget in extraction (`scan_core.py:97,141,164` charge `size`, not `written`) → disk DoS via lying tar headers (3 MB in ≫ 64 MB out) | budget never trips | **MED** | Charge written bytes in `_write_member` (R-4, ~1h) |
| T-2 ✓ | Wrong-commit reference: result carries ref, not resolved SHA | stale/mismatched truth | **HIGH** (integrity core) | Resolve + record SHA via API/redirect (R-1) |
| T-3 | Scanner compromise rewrites "truth" (findings pass through; no independent cross-check) | single-engine trust | HIGH | Multi-engine bundle (N-003) + engine identity in manifest |
| T-4 ✓ | Compromised issuer key: bundles valid ≤365d; revocation check opt-in (`standard:false`, `certification.ts:69`) | false assurance window | HIGH | Default-on revocation in policies; shorter max validity; UI warning |
| T-5 | Dev-open posture: no keys + non-prod = ALL operator routes open at both layers | one misconfig = anonymous FS scans/relay | HIGH (deploy risk) | Preflight doctor script + venue config checklist |
| T-6 | Operator-key holder appends fabricated evidence entries (chain validates consistency, not truth) | key blast radius | MED | Scope keys; evidence-create audit trail; multi-party attest (later) |
| T-7 | `.pt` pickle load of attacker-placed file (bridge-start RCE) — inferred | supply-chain | MED | Hash-pin model artifacts (`models.sha256` exists for .pt — enforce at load) |
| T-8 | Sentry ships request context externally on errors | exfil channel | LOW | Scrubber verify; disable in demo build if unused |
| T-9 | Rate-limit kill switch `QTRUST_RATE_LIMIT_MAX=0` | operator footgun | LOW | Document + startup warning |

## Attack tree — "false assessment publicly trusted" (Agent 3, lead-edited)

```
FALSE-TRUSTED-ASSESSMENT
├─ Steal issuer key → valid bundles ≤365d (T-4)
├─ Wrong-anchor verify (victim pins attacker DID) → client discipline
├─ Poison evidence (cheapest): operator key / scanner control / ref-swap (T-2,T-3,T-6)
├─ Governance capture (7-day public window, cancellable) → rewrite registries
└─ Silence revocation (policy opt-out, T-4)
```
Cheapest end-to-end today: ref-swap (T-2) + evidence append (T-6).
Both are roadmap P0s — and both are exactly what the commit-bound
manifest (07_) is designed to kill.

## Explicit non-claims

Contracts compiling + 430 unit tests ≠ "secure". No external audit
exists. Testnet deployment only. This model is a pre-hack hardening
list, not a safety certification.
