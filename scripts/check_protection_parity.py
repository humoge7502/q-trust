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
import fnmatch
import json
import os
import re
import sys
import urllib.error
import urllib.request

API = "https://api.github.com"
DEFAULT_REPO = "humoge7502/q-trust"

# Path segments are interpolated into a URL that carries a bearer token, so a
# caller-supplied value must not be able to reshape it. This admits exactly the
# `owner/repo` and numeric/name path segments this script builds, and nothing
# that could introduce a traversal, a query, a fragment, or another host.
_SAFE_PATH = re.compile(r"^(/[A-Za-z0-9._-]+)+$")


class ApiError(RuntimeError):
    def __init__(self, status: int, url: str, body: str) -> None:
        super().__init__(f"HTTP {status} from {url}: {body[:300]}")
        self.status = status


class NoDefaultRulesetError(RuntimeError):
    """No single active ruleset is scoped to the default branch.

    A distinct type, not an `ApiError(404)`: the repository answering fine and
    having no default-branch ruleset is a *configuration* finding, while a 404
    from the API usually means the token cannot see the repository. Conflating
    them told the operator to fix their token when the real answer was "there
    is nothing to compare against".
    """


class RedirectRefusedError(RuntimeError):
    """The API answered with a redirect instead of the requested document."""


class _RefuseRedirects(urllib.request.HTTPRedirectHandler):
    """Refuse every redirect rather than follow it.

    urllib re-sends the original headers -- including `Authorization` -- on a
    redirect, and by default it does so across hosts. api.github.com does not
    redirect the endpoints this script reads, so a redirect here is either a
    misconfiguration or an attempt to move a bearer token to another host.
    Refusing keeps the token on the host api_url() pinned.
    """

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D102
        raise RedirectRefusedError(
            f"refusing to follow HTTP {code} redirect from {req.full_url} to "
            f"{newurl}; the request carries a bearer token"
        )


_OPENER = urllib.request.build_opener(_RefuseRedirects)


def api_url(path: str) -> str:
    """Return an absolute api.github.com URL for `path`, or refuse.

    `--repo` is caller-supplied, and this URL carries a bearer token. Without
    this check a value like `../../x` or `@evil.test/x` would let the caller
    redirect an authenticated request somewhere else. Refusing is the only
    safe outcome: the token must never reach a host the caller picks.
    """
    if not _SAFE_PATH.match(path):
        raise ValueError(
            f"refusing to build a GitHub API URL from unsafe path {path!r}; "
            "expected segments of [A-Za-z0-9._-] only"
        )
    # "." and ".." consist of characters the pattern above allows, so they have
    # to be rejected by name: GitHub normalises dot segments, which would let a
    # caller walk the authenticated request onto a different endpoint.
    if {"..", "."} & set(path.split("/")):
        raise ValueError(
            f"refusing to build a GitHub API URL from unsafe path {path!r}; "
            "dot segments are not permitted"
        )
    return f"{API}{path}"


def api_get(path: str, token: str) -> object:
    url = api_url(path)
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {token}",
            "Accept": "application/vnd.github+json",
            "X-GitHub-Api-Version": "2022-11-28",
            "User-Agent": "qtrust-protection-parity",
        },
    )
    try:
        # api_url() pins the host, and _OPENER refuses redirects, so a 30x
        # response cannot carry the bearer token to a host the caller did not
        # choose.
        with _OPENER.open(req, timeout=30) as resp:  # noqa: S310  # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        raise ApiError(
            exc.code, url, exc.read().decode("utf-8", "replace")
        ) from exc


def _ref_matches(pattern: str, branch: str) -> bool:
    if pattern == "~DEFAULT_BRANCH":
        return True
    ref = f"refs/heads/{branch}"
    return fnmatch.fnmatchcase(branch, pattern) or fnmatch.fnmatchcase(ref, pattern)


def ruleset_applies(detail: dict, branch: str) -> bool:
    """True when the ruleset's ref_name conditions cover `branch`.

    Inclusion alone is not enough: a ruleset can include `~DEFAULT_BRANCH`
    yet exclude the audited branch, in which case it protects nothing here
    and comparing against it would report parity for a guard that does not
    apply. Exclusions win.
    """
    ref_name = detail.get("conditions", {}).get("ref_name", {})
    include = ref_name.get("include") or []
    exclude = ref_name.get("exclude") or []
    if any(_ref_matches(p, branch) for p in exclude):
        return False
    return any(_ref_matches(p, branch) for p in include)


def find_default_branch_ruleset(repo: str, token: str) -> dict:
    """Return the single active branch ruleset scoped to the default branch.

    More than one can match. Comparing against only the first would let a
    second, weaker ruleset widen access unnoticed, so ambiguity is fatal.
    """
    repo_detail = api_get(f"/repos/{repo}", token)
    branch = repo_detail.get("default_branch") or "main"
    rulesets = api_get(f"/repos/{repo}/rulesets", token)
    if not isinstance(rulesets, list):
        raise ApiError(
            502,
            f"/repos/{repo}/rulesets",
            f"expected a JSON array of rulesets, got {type(rulesets).__name__}",
        )
    candidates = []
    for summary in rulesets:
        if summary.get("target") != "branch":
            continue
        detail = api_get(f"/repos/{repo}/rulesets/{summary['id']}", token)
        if not isinstance(detail, dict):
            raise ApiError(
                502,
                f"/repos/{repo}/rulesets/{summary['id']}",
                f"expected a JSON object, got {type(detail).__name__}",
            )
        if detail.get("enforcement") != "active":
            continue
        if ruleset_applies(detail, branch):
            candidates.append(detail)

    if not candidates:
        raise NoDefaultRulesetError(
            f"no active branch ruleset scoped to ~DEFAULT_BRANCH in {repo}; "
            "classic branch protection would be the only enforcement"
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

    def _actor_label(actor: dict) -> str:
        return (
            f"{actor.get('actor_type')}:{actor.get('actor_id')}:"
            f"{actor.get('bypass_mode', 'always')}"
        )

    if classic_binds_admins:
        if ruleset_bypass:
            actors = ", ".join(_actor_label(a) for a in ruleset_bypass)
            problems.append(
                "admin bypass: classic binds admins (enforce_admins=true), "
                f"but the ruleset lets {actors} bypass"
            )
    elif not ruleset_bypass:
        # Both directions matter: classic lets admins bypass while the
        # ruleset binds everyone, so each side is stricter than the other in
        # a different direction and a one-way check reports nothing.
        problems.append(
            "admin bypass: the ruleset binds everyone (no bypass_actors), "
            "but classic lets admins bypass (enforce_admins=false)"
        )
    elif not (
        len(ruleset_bypass) == 1
        and ruleset_bypass[0].get("actor_type") == "RepositoryAdmin"
        and ruleset_bypass[0].get("bypass_mode", "always") == "always"
    ):
        # enforce_admins=false maps onto exactly one full RepositoryAdmin
        # bypass. Any other actor or mode (an integration, a team, a
        # pull_request-only bypass) is a different policy: report it rather
        # than declaring agreement between two things that merely both
        # contain the word "bypass".
        actors = ", ".join(_actor_label(a) for a in ruleset_bypass)
        problems.append(
            "admin bypass: classic lets admins bypass "
            "(enforce_admins=false), but the ruleset bypass actors "
            f"({actors}) are not the equivalent full RepositoryAdmin "
            "bypass; the two policies cannot be mapped onto each other, "
            "so parity is not established"
        )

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

    # The opposite direction, which the original one-way check could not see:
    # classic lets admins bypass while the ruleset binds everyone. Each side is
    # stricter than the other in a different direction, so a detector that only
    # asks "did the ruleset add a bypass actor?" reports nothing.
    inverse = json.loads(json.dumps(classic))
    inverse["enforce_admins"] = {"enabled": False}
    inverse_findings = compare(inverse, ruleset)
    if not any("admin bypass" in f for f in inverse_findings):
        print(
            "SELFTEST FAIL: admin enforcement loosened on the classic side only "
            "was not detected",
            file=sys.stderr,
        )
        ok = False

    # Bypass-actor equivalence: only a full RepositoryAdmin bypass maps onto
    # enforce_admins=false. Any other actor (or restricted mode) is a
    # different policy and must produce a finding, not silent agreement.
    equivalent = json.loads(json.dumps(ruleset))
    equivalent["bypass_actors"] = [
        {"actor_type": "RepositoryAdmin", "actor_id": 1, "bypass_mode": "always"}
    ]
    if any("admin bypass" in f for f in compare(inverse, equivalent)):
        print(
            "SELFTEST FAIL: a full RepositoryAdmin bypass was not recognised "
            "as equivalent to enforce_admins=false",
            file=sys.stderr,
        )
        ok = False
    inequivalent = json.loads(json.dumps(ruleset))
    inequivalent["bypass_actors"] = [
        {"actor_type": "Integration", "actor_id": 9, "bypass_mode": "always"}
    ]
    if not any("admin bypass" in f for f in compare(inverse, inequivalent)):
        print(
            "SELFTEST FAIL: a non-admin bypass actor was not detected "
            "against enforce_admins=false",
            file=sys.stderr,
        )
        ok = False

    # A ruleset that includes the default branch but excludes it must not be
    # selected: exclusions win over inclusion.
    excluded = {
        "conditions": {
            "ref_name": {"include": ["~DEFAULT_BRANCH"], "exclude": ["refs/heads/main"]}
        }
    }
    if ruleset_applies(excluded, "main"):
        print("SELFTEST FAIL: an excluded ruleset was treated as applicable", file=sys.stderr)
        ok = False
    included = {
        "conditions": {"ref_name": {"include": ["~DEFAULT_BRANCH"], "exclude": []}}
    }
    if not ruleset_applies(included, "main"):
        print("SELFTEST FAIL: an included ruleset was treated as inapplicable", file=sys.stderr)
        ok = False

    # The redirect handler is the only thing keeping the bearer token on the
    # host api_url() pinned, so its refusal is proven rather than assumed.
    try:
        _RefuseRedirects().redirect_request(
            urllib.request.Request(f"{API}/repos/o/r"),
            None,
            302,
            "Found",
            {},
            "https://evil.example/steal",
        )
    except RedirectRefusedError:
        pass
    else:
        print("SELFTEST FAIL: a redirect was not refused", file=sys.stderr)
        ok = False

    # The URL guard is security-relevant, so both directions are asserted: the
    # paths this script actually builds must pass through unchanged, and shapes
    # that a caller could use to retarget an authenticated request must not.
    accepted = [
        "/repos/humoge7502/q-trust/rulesets",
        "/repos/humoge7502/q-trust/rulesets/30411220",
        "/repos/humoge7502/q-trust/branches/main/protection",
    ]
    refused = [
        "/repos/../../x",  # traversal onto another endpoint
        "/repos/o/r/../../../user",  # traversal, deeper
        "/repos/o%2Fr/rulesets",  # encoded separator
        "/repos/o/r?per_page=1",  # query injection
        "/repos/o/r#frag",  # fragment
        "/repos//rulesets",  # empty segment
        "/repos/o/r/",  # trailing slash
        "",  # nothing at all
    ]
    for path in accepted:
        try:
            built = api_url(path)
        except ValueError:
            print(
                f"SELFTEST FAIL: api_url refused a legitimate path {path!r}",
                file=sys.stderr,
            )
            ok = False
            continue
        if built != f"{API}{path}":
            print(
                f"SELFTEST FAIL: api_url rewrote an accepted path {path!r} -> {built}",
                file=sys.stderr,
            )
            ok = False
    for path in refused:
        try:
            api_url(path)
        except ValueError:
            continue
        print(
            f"SELFTEST FAIL: api_url accepted an unsafe path {path!r}",
            file=sys.stderr,
        )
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
    except NoDefaultRulesetError as exc:
        # A configuration finding, not a credential one: the API answered and
        # told us there is nothing to compare against.
        print(f"::error::{exc}", file=sys.stderr)
        return 1
    except RedirectRefusedError as exc:
        print(f"::error::{exc}", file=sys.stderr)
        return 1
    except ApiError as exc:
        # 401/403 mean the token cannot read these endpoints. A 404 does not:
        # /branches/{branch}/protection answers 404 when the branch simply has
        # no classic protection. That is a policy finding and a legitimate
        # state, not a reason to tell the operator to reissue their token.
        if exc.status in (401, 403):
            print(
                f"::error::Cannot read protection settings ({exc}). The token "
                "needs repository Administration read.",
                file=sys.stderr,
            )
            return 2
        if exc.status == 404:
            print(
                f"::error::No classic branch protection on {args.branch!r} "
                f"({exc}). Either the branch is unprotected -- nothing to "
                "compare, and the ruleset is the only enforcement -- or the "
                "token cannot see the repository.",
                file=sys.stderr,
            )
            return 1
        print(f"::error::{exc}", file=sys.stderr)
        return 1

    if not isinstance(protection, dict):
        print(
            "::error::Expected a JSON object from the protection endpoint, got "
            f"{type(protection).__name__}",
            file=sys.stderr,
        )
        return 1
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
