#!/usr/bin/env python3
"""Fail when classic branch protection and the branch ruleset disagree.

Both mechanisms enforce merges on `main` independently: either one can block a
pull request on its own. That redundancy is deliberate, but it has a failure
mode — change a required check or a review rule in one place and the weaker of
the two silently wins. GitHub has no feature that keeps them in step, so this
comparison is the only thing that can catch it. Read-only.

Requires a token with repository Administration read:

    the workflow token CANNOT do this. `permissions:` in GitHub Actions has no
    `administration` scope, so GITHUB_TOKEN is rejected no matter what the
    workflow asks for. Supply a PAT or GitHub App token via the
    PROTECTION_PARITY_TOKEN secret.

Usage:
    python3 scripts/check_protection_parity.py --selftest    # offline, no token
    GITHUB_TOKEN=<token> python3 scripts/check_protection_parity.py

Exit status:
    0  the two configurations agree on every rule that exists in both
    1  they diverge, or a configuration could not be read
    2  the token is missing or lacks Administration read. Kept distinct from 1
       so a permissions problem is never reported as a drift finding.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request

API = "https://api.github.com"
DEFAULT_REPO = "humoge7502/q-trust"


class ApiError(RuntimeError):
    def __init__(self, status: int, url: str, body: str) -> None:
        super().__init__(f"HTTP {status} from {url}: {body[:300]}")
        self.status = status


def api_get(path: str, token: str) -> object:
    req = urllib.request.Request(
        f"{API}{path}",
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "qtrust-protection-parity",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise ApiError(
            exc.code, f"{API}{path}", exc.read().decode("utf-8", "replace")
        ) from exc


def find_default_branch_ruleset(repo: str, token: str) -> dict:
    """Return the single active branch ruleset scoped to the default branch.

    More than one can match. Comparing against only the first would let a
    second, weaker ruleset widen access unnoticed, so ambiguity is fatal.
    """
    rulesets = api_get(f"/repos/{repo}/rulesets", token)
    assert isinstance(rulesets, list)
    candidates = []
    for summary in rulesets:
        if summary.get("target") != "branch":
            continue
        detail = api_get(f"/repos/{repo}/rulesets/{summary['id']}", token)
        assert isinstance(detail, dict)
        if detail.get("enforcement") != "active":
            continue
        include = detail.get("conditions", {}).get("ref_name", {}).get("include", [])
        if "~DEFAULT_BRANCH" in include:
            candidates.append(detail)

    if not candidates:
        raise ApiError(
            404,
            f"rulesets for {repo}",
            "no active branch ruleset scoped to ~DEFAULT_BRANCH; classic "
            "branch protection would be the only enforcement",
        )
    if len(candidates) > 1:
        names = ", ".join(f"{c['id']} ({c['name']})" for c in candidates)
        raise ApiError(
            409,
            f"rulesets for {repo}",
            f"more than one active default-branch ruleset: {names}. Parity "
            "against a single ruleset is meaningless here; narrow this check "
            "before trusting it.",
        )
    return candidates[0]


def rules_by_type(ruleset: dict) -> dict:
    return {rule["type"]: rule.get("parameters") or {} for rule in ruleset.get("rules", [])}


def classic_contexts(protection: dict) -> set:
    """Context names from classic protection, tolerating either API shape.

    `checks` (objects carrying app_id) supersedes `contexts` (bare strings).
    A PATCH sending only `contexts` drops the app bindings on every other
    entry, so both shapes are read rather than assuming the newer one is
    populated.
    """
    rsc = protection.get("required_status_checks") or {}
    names = {c["context"] for c in rsc.get("checks", []) if "context" in c}
    names |= set(rsc.get("contexts", []))
    return names


def ruleset_contexts(params: dict) -> set:
    return {
        c["context"] for c in params.get("required_status_checks", []) if "context" in c
    }


def compare(protection: dict, ruleset: dict) -> list:
    """Return human-readable divergences. Empty list means parity."""
    problems = []
    rules = rules_by_type(ruleset)
    classic_pr = protection.get("required_pull_request_reviews") or {}
    ruleset_pr = rules.get("pull_request")

    # ── deletion ─────────────────────────────────────────────────────────────
    classic_no_delete = not (protection.get("allow_deletions") or {}).get("enabled", True)
    ruleset_no_delete = "deletion" in rules
    if classic_no_delete != ruleset_no_delete:
        problems.append(
            f"branch deletion: classic blocks={classic_no_delete}, "
            f"ruleset blocks={ruleset_no_delete}"
        )

    # ── force pushes ─────────────────────────────────────────────────────────
    classic_no_force = not (protection.get("allow_force_pushes") or {}).get("enabled", True)
    ruleset_no_force = "non_fast_forward" in rules
    if classic_no_force != ruleset_no_force:
        problems.append(
            f"force pushes: classic blocks={classic_no_force}, "
            f"ruleset blocks={ruleset_no_force}"
        )

    # ── admin bypass ─────────────────────────────────────────────────────────
    # Classic expresses "admins are bound too" via enforce_admins; the ruleset
    # equivalent is an empty bypass_actors list. One added bypass actor is a
    # silent widening even when every other rule matches perfectly.
    classic_binds_admins = (protection.get("enforce_admins") or {}).get("enabled", False)
    ruleset_bypass = ruleset.get("bypass_actors") or []
    if classic_binds_admins and ruleset_bypass:
        actors = ", ".join(
            f"{a.get('actor_type')}:{a.get('actor_id')}" for a in ruleset_bypass
        )
        problems.append(f"admin bypass: classic binds admins, ruleset lets {actors} bypass")

    # ── pull request requirements ────────────────────────────────────────────
    if bool(classic_pr) != (ruleset_pr is not None):
        problems.append(
            f"required review: classic={'on' if classic_pr else 'off'}, "
            f"ruleset={'on' if ruleset_pr is not None else 'off'}"
        )
    elif classic_pr and ruleset_pr is not None:
        for label, c_val, r_val in [
            (
                "required_approving_review_count",
                classic_pr.get("required_approving_review_count", 0),
                ruleset_pr.get("required_approving_review_count", 0),
            ),
            (
                "dismiss_stale_reviews",
                bool(classic_pr.get("dismiss_stale_reviews", False)),
                bool(ruleset_pr.get("dismiss_stale_reviews_on_push", False)),
            ),
            (
                "require_code_owner_reviews",
                bool(classic_pr.get("require_code_owner_reviews", False)),
                bool(ruleset_pr.get("require_code_owner_review", False)),
            ),
            (
                "require_last_push_approval",
                bool(classic_pr.get("require_last_push_approval", False)),
                bool(ruleset_pr.get("require_last_push_approval", False)),
            ),
        ]:
            if c_val != r_val:
                problems.append(f"{label}: classic={c_val}, ruleset={r_val}")

    # ── conversation resolution ──────────────────────────────────────────────
    classic_threads = bool(
        (protection.get("required_conversation_resolution") or {}).get("enabled", False)
    )
    ruleset_threads = bool((ruleset_pr or {}).get("required_review_thread_resolution", False))
    if classic_threads != ruleset_threads:
        problems.append(
            f"review thread resolution: classic={classic_threads}, ruleset={ruleset_threads}"
        )

    # ── linear history ───────────────────────────────────────────────────────
    classic_linear = bool(
        (protection.get("required_linear_history") or {}).get("enabled", False)
    )
    ruleset_linear = "required_linear_history" in rules
    if classic_linear != ruleset_linear:
        problems.append(
            f"linear history: classic={classic_linear}, ruleset={ruleset_linear}"
        )

    # ── required status checks ───────────────────────────────────────────────
    classic_rsc = protection.get("required_status_checks") or {}
    ruleset_rsc = rules.get("required_status_checks")
    if bool(classic_rsc) != (ruleset_rsc is not None):
        problems.append(
            f"required status checks: classic={'on' if classic_rsc else 'off'}, "
            f"ruleset={'on' if ruleset_rsc is not None else 'off'}"
        )
    elif classic_rsc and ruleset_rsc is not None:
        c_strict = bool(classic_rsc.get("strict", False))
        r_strict = bool(ruleset_rsc.get("strict_required_status_checks_policy", False))
        if c_strict != r_strict:
            problems.append(
                f"strict status checks (branch must be up to date): "
                f"classic={c_strict}, ruleset={r_strict}"
            )

        c_names = classic_contexts(protection)
        r_names = ruleset_contexts(ruleset_rsc)
        only_classic = sorted(c_names - r_names)
        only_ruleset = sorted(r_names - c_names)
        if only_classic:
            problems.append(
                "required in classic but NOT in the ruleset (the ruleset alone "
                f"would let these through): {', '.join(only_classic)}"
            )
        if only_ruleset:
            problems.append(
                "required in the ruleset but NOT in classic (a merge blocked "
                f"today could become mergeable): {', '.join(only_ruleset)}"
            )

        # App bindings: a context bound to an app on one side and unbound on
        # the other is satisfiable by a different app's same-named check.
        c_apps = {
            c["context"]: c.get("app_id")
            for c in classic_rsc.get("checks", [])
            if "context" in c
        }
        r_apps = {
            c["context"]: c.get("integration_id")
            for c in ruleset_rsc.get("required_status_checks", [])
            if "context" in c
        }
        for name in sorted(set(c_apps) & set(r_apps)):
            if c_apps[name] != r_apps[name]:
                problems.append(
                    f"app binding for {name!r}: classic={c_apps[name]}, "
                    f"ruleset={r_apps[name]}"
                )
        for name in sorted(r_apps):
            if r_apps[name] is None:
                problems.append(
                    f"required check {name!r} has no integration_id in the "
                    "ruleset, so any app can satisfy it"
                )

    return problems


def _selftest() -> int:
    """Prove the comparison is not vacuous.

    A detector that always returns no findings looks exactly like a healthy
    repository, so the gate has to demonstrate it fires on a doctored input.
    """
    classic = {
        "allow_force_pushes": {"enabled": False},
        "allow_deletions": {"enabled": False},
        "enforce_admins": {"enabled": True},
        "required_linear_history": {"enabled": False},
        "required_conversation_resolution": {"enabled": True},
        "required_pull_request_reviews": {
            "required_approving_review_count": 1,
            "dismiss_stale_reviews": True,
            "require_code_owner_reviews": True,
            "require_last_push_approval": False,
        },
        "required_status_checks": {
            "strict": True,
            "checks": [
                {"context": "Backend Build & Test", "app_id": 15368},
                {"context": "Solidity Tests", "app_id": 15368},
            ],
        },
    }
    ruleset = {
        "name": "main-protection",
        "target": "branch",
        "enforcement": "active",
        "bypass_actors": [],
        "conditions": {"ref_name": {"include": ["~DEFAULT_BRANCH"], "exclude": []}},
        "rules": [
            {"type": "deletion"},
            {"type": "non_fast_forward"},
            {
                "type": "pull_request",
                "parameters": {
                    "required_approving_review_count": 1,
                    "dismiss_stale_reviews_on_push": True,
                    "require_code_owner_review": True,
                    "require_last_push_approval": False,
                    "required_review_thread_resolution": True,
                },
            },
            {
                "type": "required_status_checks",
                "parameters": {
                    "strict_required_status_checks_policy": True,
                    "required_status_checks": [
                        {"context": "Backend Build & Test", "integration_id": 15368},
                        {"context": "Solidity Tests", "integration_id": 15368},
                    ],
                },
            },
        ],
    }

    ok = True
    base = compare(classic, ruleset)
    if base:
        print(f"SELFTEST FAIL: parity input produced {len(base)} findings:", file=sys.stderr)
        for finding in base:
            print(f"   {finding}", file=sys.stderr)
        ok = False

    drifted = json.loads(json.dumps(ruleset))
    drifted["rules"][3]["parameters"]["required_status_checks"] = [
        {"context": "Backend Build & Test", "integration_id": 15368}
    ]
    drifted["bypass_actors"] = [{"actor_type": "RepositoryRole", "actor_id": 5}]
    findings = compare(classic, drifted)

    if not any("Solidity Tests" in f for f in findings):
        print("SELFTEST FAIL: a dropped required check was not detected", file=sys.stderr)
        ok = False
    if not any("bypass" in f for f in findings):
        print("SELFTEST FAIL: an added bypass actor was not detected", file=sys.stderr)
        ok = False

    print(
        f"selftest: parity -> 0 findings, drifted -> {len(findings)} findings; "
        f"{'PASS' if ok else 'FAIL'}"
    )
    return 0 if ok else 1


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", default=os.environ.get("GITHUB_REPOSITORY", DEFAULT_REPO))
    parser.add_argument("--branch", default="main")
    parser.add_argument("--selftest", action="store_true")
    args = parser.parse_args()

    if args.selftest:
        return _selftest()

    token = (
        os.environ.get("PROTECTION_PARITY_TOKEN")
        or os.environ.get("GITHUB_TOKEN")
        or os.environ.get("GH_TOKEN")
        or ""
    ).strip()
    if not token:
        print(
            "::error::No token. Set PROTECTION_PARITY_TOKEN to a token with "
            "repository Administration read. GITHUB_TOKEN cannot read these "
            "endpoints — `permissions:` has no `administration` scope.",
            file=sys.stderr,
        )
        return 2

    try:
        protection = api_get(f"/repos/{args.repo}/branches/{args.branch}/protection", token)
        ruleset = find_default_branch_ruleset(args.repo, token)
    except ApiError as exc:
        if exc.status in (401, 403, 404):
            print(
                f"::error::Cannot read protection settings ({exc}). The token "
                "needs repository Administration read.",
                file=sys.stderr,
            )
            return 2
        print(f"::error::{exc}", file=sys.stderr)
        return 1

    assert isinstance(protection, dict)
    problems = compare(protection, ruleset)

    c_names = classic_contexts(protection)
    r_names = ruleset_contexts(rules_by_type(ruleset).get("required_status_checks", {}))
    print(
        f"classic: {len(c_names)} required contexts | "
        f"ruleset {ruleset['id']} ({ruleset['name']}): {len(r_names)}"
    )

    if not problems:
        print("parity: agree on every compared field.")
        return 0

    print(f"\n{len(problems)} divergence(s) between classic protection and the ruleset:\n")
    for problem in problems:
        print(f"  - {problem}")
        print(f"::error::{problem}")
    print(
        "\nFix by applying the change to BOTH. Classic: PATCH "
        f"/repos/{args.repo}/branches/{args.branch}/protection. "
        f"Ruleset: PUT /repos/{args.repo}/rulesets/{ruleset['id']}."
    )
    return 1


if __name__ == "__main__":
    sys.exit(main())
