# Q-Trust Production Release Checklist

- **Target Release:** Production Release Candidate (`gemini/production-platform`)
- **Last Updated:** 2026-12-24

## Engineering & Local Verification Gates

- [x] Existing repository functionality preserved (no rewrites, no deleted models/contracts/evidence)
- [x] Frozen DeFy'27 Public Goods track (`TRK-02`) untouched
- [x] Historical `reports/mission_*/` untouched; uncommitted user work preserved
- [x] Backend TypeScript compiles cleanly (`npm --prefix backend run build`)
- [x] Frontend TypeScript compiles cleanly (`npx --prefix frontend tsc --noEmit`)
- [x] All backend unit & integration tests pass (including new 6-role RBAC, What-If Simulator, CycloneDX CBOM, and cross-tenant isolation tests)
- [x] All frontend unit & policy tests pass (including `SiteHeader` and `EnterpriseDashboard` tests)
- [x] Gitleaks secret scanning passes with 0 leaks across `main..HEAD` and recent 55 commits
- [x] Proxy authorization invariant preserved (`api-route-policy.ts`)
- [x] ML honesty invariant enforced (`qtrust-pattern-ast-v1` clearly labeled as deterministic, not CodeBERTa inference)
- [x] Server-side logout revocation wired in Enterprise Command Center (`POST /v1/enterprise/auth/logout`)
- [x] Database Migration `004_enterprise_roles_expansion.sql` created and mounted in `docker-compose.yml`
- [x] Production documentation suite authored under `docs/production/`

## External / Owner-Gated Release Requirements (NOT Claimed Complete)

- [ ] **Owner Action Required:** Run `npm --prefix frontend run build` in an online environment (offline sandbox blocked Google Fonts fetch for `Inter`, `Inter Tight`, `JetBrains Mono`)
- [ ] **Owner Action Required:** Run `forge test --root contracts` on a host/CI runner with Foundry installed (`forge` not installed on this Windows host)
- [ ] **Owner Action Required:** Run full Python pytest online so `sdk/tests/test_client.py::TestCleartextRpcGuardHardening::test_https_remote_allowed` reaches `https://sepolia.base.org`
- [ ] **Owner Action Required:** Review and merge `gemini/production-platform` via protected PR workflow (never push directly to `main`)
- [ ] **Owner Action Required:** Provision managed cloud hosting (Postgres 16, Redis 7, container runtime) and production secrets to eliminate laptop/quick-tunnel dependencies
- [ ] **Owner Action Required:** Approve commercial pricing and configure live Stripe credentials + webhook signing secret before enabling paid plan activation
- [ ] **Owner Action Required:** Commission independent third-party smart-contract and application security audit before mainnet / general enterprise launch
- [ ] **Owner Action Required:** Execute live staging deployment, backup/restore drill, and load-test baseline against staging infrastructure
