# 15 — PLI Learning Addendum (§18; teaching record, QUICK mode)

This mission ran in QUICK LEARNING mode: deliver first, teach compactly at milestones.
Project vault updated at freeze (`~/.local/share/pli/projects/q-trust/`).

## Key concepts demonstrated by the work (not claimed as user-demonstrated)

- **Advisory-DB gates**: Next's build gate queries npm's bulk advisory API per installed
  version — a version can contain the critical fixes yet still fail on newer moderates.
  Always read the advisory ranges, not just the gate's mood (§02).
- **Nonce CSP ⇄ rendering mode**: nonces exist only where a request exists at render time.
  Policy follows architecture; forcing dynamic rendering to satisfy a header is buying
  security theatre with performance (§02).
- **String-prefix ≠ address validation**: IPv6 has many spellings per address. Expand to
  canonical hextets, then range-check numerically — and judge embedded-IPv4 forms
  (::ffff:, NAT64) by the embedded address (§05).
- **Ports are attack surface**: honoring user-chosen ports in a pinned fetcher is a
  port-scan oracle even when DNS is perfectly pinned (§05).
- **Timelock ergonomics**: a 7-day delay is only as strong as the path that queues calls.
  Allowlisting the upgrade target + probing UUPS compatibility at schedule time converts
  "review harder" into code (§07).
- **Fail-closed error shapes**: an unconfigured dependency must answer a *typed* 503, not a
  500 with internals — and the frontend must preserve machine codes to render it honestly
  (§11 G-9/G-10).
- **Agent evidence discipline**: subagent reports are hypotheses until reproduced against
  source. Two hallucinated reports cost less than one trusted falsehood (§01, §14).

## Next learning steps for the user (suggested, not assigned)

1. Hands-on: run `expandIpv6` mentally on `64:ff9b::a9fe:a9fe` and predict the verdict
   before checking (§05).
2. Trace one full timelocked upgrade: `scheduleUpgrade` → 7 days → permissionless
   `execute` → `proxiableUUID` check at execution (§07).
3. Reproduce the G-9 bug locally by unsetting registry addresses and observing the 503
   path end-to-end (backend route → ApiError code → page branch).

Understanding is recorded only from demonstrated evidence; nothing above is marked
"demonstrated" from explanation alone.
