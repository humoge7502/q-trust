# 05 — IPFS / SSRF Hardening (Phase G, audit G-5)

## Bug class found (both twins)

Frontend `src/lib/ipfs-fetch.ts` and backend `src/services/webhook.ts` both matched IPv6
ranges by **raw string prefix** on the unnormalized address. Spellings such as
`0:0:0:0:0:0:0:1` (::1) evaded every guard; NAT64 `64:ff9b::/96` was unblocked entirely.
Separately, both dialers **honored attacker-chosen URL ports** (`url.port`), turning
pinned fetches into a port-scan oracle against public hosts (`:22`, `:2375`, …).

## Fix (commit `3ad0d79`, both files mirrored)

- `expandIpv6()`: parse to eight zero-padded hextets (handles `::` compression, embedded
  IPv4 tails, zone-id stripping; rejects malformed input fail-closed).
- Range checks on numeric hextets: unspecified/loopback, fc00::/7, fe80::/10, fec0::/10,
  ff00::/8, discard 100::/64, documentation 2001:db8::/32.
- `::ffff:a.b.c.d` and NAT64 `64:ff9b::/96` judged by their **embedded IPv4** against the
  IPv4 CIDR table.
- Port pinned to 443 in both dialers; `isPublicHttpsUrl` rejects non-443 at subscribe time;
  Host header no longer carries the attacker port. Redirects remain unfollowed
  (3xx → null) — safe and intentional.
- Backend URL gate now discriminates IP literals from DNS names before calling
  `isPrivateIp` (a hostname must not be judged by the fail-closed address predicate);
  names are still validated against resolved addresses at connect time.

## Verification

- First-hand edge probe (node, real function): `0:0:0:0:0:0:0:1`→blocked,
  `64:ff9b::a9fe:a9fe` (NAT64 metadata)→blocked, `::ffff:7f00:1`→blocked,
  `2001:4860:4860::8888`→allowed, malformed (`:::`, `1:2:…:9`, `::ffff:999.1.1.1`)→blocked.
- Tests: frontend ipfs-fetch 30/30 (+11), backend webhook 16/16 (+2 cases); full suites
  backend 423p, frontend 338p→339p after later changes; tsc clean.
- Evidence: `evidence/ssrf-g5.txt`.

## Residuals

- `CID_V1` regex remains loose (`/^b[a-z2-7]{58,}$/`) — accepted: fetch target is a fixed
  gateway host and the address is still DNS-validated/pinned; tightening risks rejecting
  valid CIDs for negligible gain. Documented, not changed.
- Detection-after-fetch in SDK DID resolution contacts a rebound host once (snapshot
  compare afterwards) — inherent to that pattern; see §06.
