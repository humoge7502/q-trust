# 12 — Independent Red-Team Review (Phase O, §16)

Method: a fresh adversarial reviewer agent (no authorship of the changes) was given the
cumulative Mission-2 diff (`d14664b..HEAD`) with instructions to reproduce — not speculate:
every finding required file:line plus a concrete input→output reproduction. All surviving
findings were then re-verified first-hand by the lead agent before inclusion here.

<!-- REDTEAM-VERDICTS: inserted on reviewer completion -->
**Status: reviewer running at package-draft time; verdicts appended verbatim with lead-agent re-verification notes. No finding is accepted on the reviewer's word alone.**

## Lead-agent first-hand spot-checks (already completed)

1. **SSRF edge battery** (real `isPrivateIp`, backend twin): `0:0:0:0:0:0:0:1`→blocked,
   `::ffff:7f00:1`→blocked, `64:ff9b::a9fe:a9fe` (NAT64→169.254.169.254)→blocked,
   `fe80::1%25lo0`→blocked, `2001:4860:4860::8888`→allowed, malformed
   (`:::`, 9-hextet, `::ffff:999.1.1.1`)→blocked fail-closed. **HOLDS.**
2. **Unguarded sentinel routes**: grep of `CONTRACTS.` in `read.ts` — revocation, policy,
   schema (×2), trust-anchor all carry `isZeroAddress` guards; asset routes gained them in
   G-9. **HOLDS** (no remaining unguarded chain call in read.ts).
3. **Nonce replay**: per-request `crypto.randomUUID()` nonce; response differs per request
   (captured headers mismatch across calls). **HOLDS.**
4. **GPU hook scope**: `server.register(registerGPURoutes)` encapsulation confirmed.
   **HOLDS.**

## Attack-scenario coverage map (§16 list)

Proxy key-lending, traversal, planner DoS, SSRF rebinding/port-scan, CSP injection,
governance upgrade abuse, revocation rollback, dev-grantee env, VC status spoofing,
DID path traversal, key-file exposure, rate-limit evasion, error-shape info leak,
session minting from session token — each either fixed in Mission 1/2 with regression
tests, or dispositioned with evidence in §04–§07. Remaining named residuals are
consolidated in §17 (honest open list, no silent drops).
