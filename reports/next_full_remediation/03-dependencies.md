# 03 — Dependency & Supply-Chain Remediation (Phase C)

## Executed (`d14664b` + agent audit, spot-checked)

- Frontend `npm audit fix`: 12 vulns (1 crit/11 mod) → **3 moderate, 0 crit/high**
  (cross-spawn 7.1.2 via eslint fixed; remaining 3 are rainbowkit/typescript-eslint/
  vanilla-extract chains needing majors, `fixAvailable: false`).
- Backend: 6 moderate unchanged — `npm audit fix` crashes on this tree
  (`Cannot read properties of null (reading 'edgesOut')`, npm bug; `--force` same).
  Chains need majors: `@fastify/static→glob` (14.0.6), `minimatch` (11.0.8), stryker `qs` (no fix).
- My pushes auto-resolve alert groups: next ×7 (16.5.1), cross-spawn ×3, hono ×5
  (already at 4.13.24 ≥ patched 4.13.16 via porto←wagmi connectors).
- Genuinely open: `css-what` 6.2.2→8.1.0 (rainbowkit→vanilla-extract, major),
  dompurify high in docs-v2 (PR #170 red), node-forge in demo-estate (PR #172 red).

## Dependabot posture (39 open PRs at audit time)

- **Green/clearing** (owner may merge): #173 cross-spawn (now moot), #169 next (superseded
  by my 16.5.1), #166 hono, #177 glob/fastify-static, #79 fastify patch, #82 viem, #83/#84/#85/#86
  Actions patch/minor, #98 node:25, #100/#102/#105/#106/#107 Python minors, #168 python:3.15.
- **Red/do-not-merge**: #170 dompurify (high CVE fix blocked by 3 failures — debug first),
  #172 node-forge, #9/#10/#11/#14/#17/#64 stale/broken, #69/#72/#99/#101/#103.
- **Crypto majors — explicit sign-off required**: #62 noble/curves 2.x, #64 @noble/curves,
  scure/base majors (backend PQC depends on them directly), #17 wagmi 3, #142 TS 5→7.
- **No Dependabot PR was merged by the agent** (not authorized). Same-version-safe bumps
  applied locally on the branch instead.

## Supply-chain audit findings (verified)

- All 15 workflows: actions pinned to full 40-char SHAs; least-privilege `permissions:`;
  no `pull_request_target` anywhere. ✓
- Dead config: dependabot `requirements-gpu.txt` entry references a nonexistent manifest (LOW).
- `deploy/demo-estate/package.json`: no lockfile + bogus `"tls": "0.0.1"` dep (demo-only, LOW).
- Version skew: Node 20 (CI backend) vs 22 (frontend/image) vs PR #98 → 25;
  Python 3.11/3.12 CI, 3.14 planner image, PR #168 → 3.15; viem 2.57.11 (FE) vs 2.58.13 (BE);
  @noble/curves at 5 nested versions — tracked, not ED-actioned (§17).
- Unpinned tool installs remain: `pip install build/twine/pip-audit/ruff`, `vercel@latest`,
  Foundry `stable`, semgrep rules `--config auto` (image pinned, rules mutable).

## pip posture

pip-audit clean on sdk/inspector/planner/scanner-service locks (uv-compiled, delta-lock ML
overlay with torch==2.15.0 CPU). planner-service pip-audit local failure is a Python-3.15
resolution artifact (CI uses 3.12), not a vulnerability signal.
