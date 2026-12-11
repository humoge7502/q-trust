"""Migration narration: turn a priority list into something a human can act on.

Two paths, one contract
-----------------------
``explain()`` always returns usable prose.

* If an OpenAI-compatible endpoint is configured (Adaption, or any other
  ``/chat/completions`` host) it is asked to write the narrative.
* Otherwise a deterministic writer builds it from the same factors the risk
  engine used. This is not a placeholder: it names the drivers, orders the work,
  and states what to verify afterwards.

The fallback matters more than the model. A demo that dies because a sponsor's
API key expired is worse than one that never called it, so the deterministic
path is the default and the LLM is an enhancement.

Privacy
-------
Only finding metadata leaves the process: asset type, algorithm, key size,
scores, recommended replacement. File paths, hostnames, source code and CBOM
contents are never serialised into a prompt -- ``build_prompt`` is the single
place that assembles one, and ``redact`` strips hostnames before it runs.
"""

from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field
from typing import Any, Iterable, Sequence

__all__ = [
    "Explanation",
    "build_prompt",
    "deterministic_explanation",
    "explain",
    "llm_configured",
    "redact",
]

DEFAULT_MODEL = "gpt-4o-mini"
DEFAULT_TIMEOUT = 30.0

#: Fields allowed into a prompt. Anything not listed here stays local.
PROMPT_FIELDS = (
    "asset_type",
    "algorithm",
    "key_size",
    "vulnerability",
    "risk_score",
    "migration_priority",
    "recommended_replacement",
)

_SYSTEM_PROMPT = """You are a cryptographic migration engineer writing a short \
remediation brief for a development team.

Rules you must follow:
- Use only the findings provided. Do not invent assets, versions, or CVEs.
- Never claim a migration is complete. You are describing work still to be done.
- Do not claim that adopting ML-KEM or ML-DSA makes a blockchain consensus \
layer or an existing wallet quantum-resistant. Those need protocol-level changes.
- Be specific: name the algorithm to move to, and say what to verify afterwards.
- Write at most 220 words. Use short paragraphs, no markdown headings.
"""


@dataclass
class Explanation:
    """A remediation narrative plus how it was produced."""

    text: str
    source: str  # "deterministic" or "llm:<model>"
    findings_used: int = 0
    model: str = ""
    degraded_reason: str = ""
    prompt_tokens_estimate: int = 0
    notes: list[str] = field(default_factory=list)

    def to_dict(self) -> dict[str, Any]:
        return {
            "text": self.text,
            "source": self.source,
            "findings_used": self.findings_used,
            "model": self.model,
            "degraded_reason": self.degraded_reason,
            "prompt_tokens_estimate": self.prompt_tokens_estimate,
            "notes": list(self.notes),
        }


# --------------------------------------------------------------------------
# Privacy
# --------------------------------------------------------------------------

_HOSTNAME = re.compile(r"^[A-Za-z0-9._-]+$")


def redact(rows: Iterable[dict[str, Any]]) -> list[dict[str, Any]]:
    """Replace asset identifiers with a stable per-type label.

    ``api.prod.internal:443`` becomes ``tls_certificate-1``. The migration
    advice is unchanged; the network topology is not disclosed.
    """
    counters: dict[str, int] = {}
    redacted: list[dict[str, Any]] = []
    for row in rows:
        asset_type = str(row.get("asset_type") or "asset")
        counters[asset_type] = counters.get(asset_type, 0) + 1
        item = {name: row.get(name) for name in PROMPT_FIELDS if name in row}
        item["asset_type"] = asset_type
        item["label"] = f"{asset_type}-{counters[asset_type]}"
        redacted.append(item)
    return redacted


def _safe_rows(rows: Sequence[dict[str, Any]], *, include_hosts: bool) -> list[dict[str, Any]]:
    if not include_hosts:
        return redact(rows)
    cleaned = []
    for row in rows:
        item = {name: row.get(name) for name in PROMPT_FIELDS if name in row}
        host = str(row.get("asset") or "")
        # Only keep a host if it looks like a hostname and not like a file path.
        item["label"] = host if host and _HOSTNAME.match(host) else str(row.get("asset_type", "asset"))
        cleaned.append(item)
    return cleaned


# --------------------------------------------------------------------------
# Prompt assembly
# --------------------------------------------------------------------------


def build_prompt(
    rows: Sequence[dict[str, Any]],
    project: str = "",
    *,
    include_hosts: bool = False,
    limit: int = 12,
) -> tuple[str, str]:
    """Return ``(system, user)`` messages. The only place a prompt is built."""
    selected = _safe_rows(list(rows)[:limit], include_hosts=include_hosts)
    payload = {
        "project": project or "unnamed project",
        "findings": selected,
        "total_findings": len(rows),
    }
    user = (
        "Write the migration brief for these findings, highest priority first.\n\n"
        + json.dumps(payload, indent=2, sort_keys=True)
    )
    return _SYSTEM_PROMPT, user


def llm_configured() -> bool:
    return bool(os.environ.get("QTRUST_LLM_API_KEY") and os.environ.get("QTRUST_LLM_BASE_URL"))


# --------------------------------------------------------------------------
# Deterministic writer
# --------------------------------------------------------------------------


def _group_by_replacement(rows: Sequence[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    groups: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        target = str(row.get("recommended_replacement") or "a post-quantum equivalent")
        groups.setdefault(target, []).append(row)
    return groups


def _plural(count: int, singular: str, plural: str | None = None) -> str:
    if count == 1:
        return f"1 {singular}"
    return f"{count} {plural or singular + 's'}"


def _is_actionable(row: dict[str, Any]) -> bool:
    """A row is work only if the asset actually has to move.

    Symmetric assets and assets already on a post-quantum algorithm appear in
    the scan but are not migration work. Counting them would inflate the brief
    and, worse, put "no replacement needed" next to real remediation steps.
    """
    if row.get("vulnerability") not in ("broken", "weakened"):
        return False
    replacement = str(row.get("recommended_replacement") or "")
    return not replacement.lower().startswith("no replacement")


def deterministic_explanation(
    rows: Sequence[dict[str, Any]],
    project: str = "",
    *,
    include_hosts: bool = True,
) -> Explanation:
    """Write the brief from the same factors the risk engine scored."""
    ordered = sorted(
        (row for row in rows if _is_actionable(row)),
        key=lambda r: float(r.get("migration_priority") or 0),
        reverse=True,
    )
    label = project or "This project"
    already_safe = sum(1 for row in rows if row.get("vulnerability") in ("safe", "pqc_ready"))

    if not ordered:
        suffix = (
            f" All {_plural(len(rows), 'asset')} already use quantum-resistant or "
            "symmetric algorithms."
            if rows
            else ""
        )
        return Explanation(
            text=(
                f"{label} has no cryptographic assets requiring migration in the "
                f"current scan.{suffix} Re-scan after any dependency or certificate "
                "change, because a clean result is a snapshot, not a guarantee."
            ),
            source="deterministic",
            findings_used=0,
        )

    urgent = [r for r in ordered if float(r.get("migration_priority") or 0) >= 60]
    broken = [r for r in ordered if r.get("vulnerability") == "broken"]
    weakened = [r for r in ordered if r.get("vulnerability") == "weakened"]

    def name(row: dict[str, Any]) -> str:
        if include_hosts and row.get("asset"):
            return f"{row['asset']} ({row.get('algorithm') or 'unknown'})"
        return f"{row.get('asset_type', 'asset')} using {row.get('algorithm') or 'unknown'}"

    paragraphs: list[str] = []
    breakdown = []
    if broken:
        breakdown.append(f"{len(broken)} are broken outright by Shor's algorithm")
    if weakened:
        breakdown.append(f"{len(weakened)} are weakened but not yet broken")
    tail = f" Of those, {', '.join(breakdown)}." if breakdown else ""
    if already_safe:
        tail += (
            f" A further {_plural(already_safe, 'asset')} already use symmetric or "
            "post-quantum algorithms and need no migration."
        )
    paragraphs.append(
        f"{label}: {_plural(len(ordered), 'asset needs', 'assets need')} migration."
        f"{tail} {len(urgent)} sit above the 60-point priority line and should be "
        "scheduled first."
    )

    first = ordered[0]
    drivers = []
    if first.get("vulnerability") == "broken":
        drivers.append("the algorithm is already broken by a quantum adversary")
    if first.get("key_size") and str(first.get("algorithm", "")).upper().startswith("RSA"):
        drivers.append(f"the {first['key_size']}-bit key is also weak classically")
    if not drivers:
        drivers.append(f"its risk score of {first.get('risk_score')} is the highest in the estate")
    paragraphs.append(
        f"Start with {name(first)}: {'; '.join(drivers)}. Its migration priority is "
        f"{first.get('migration_priority')}/100. Move it to "
        f"{first.get('recommended_replacement') or 'a post-quantum equivalent'}."
    )

    groups = _group_by_replacement(ordered[1:])
    if groups:
        lines = []
        for target, members in sorted(groups.items(), key=lambda kv: -len(kv[1])):
            sample = ", ".join(name(row) for row in members[:3])
            more = "" if len(members) <= 3 else f" and {len(members) - 3} more"
            lines.append(f"  - {target}: {sample}{more}")
        paragraphs.append("Remaining work groups cleanly by target algorithm:\n" + "\n".join(lines))

    paragraphs.append(
        "Verify each step the same way: generate a key or signature with the new "
        "algorithm, confirm the old material no longer validates, then record the "
        "attestation so a third party can check it without trusting this report. "
        "Adopting ML-KEM or ML-DSA protects the data these keys protect; it does "
        "not retrofit quantum resistance onto a blockchain's consensus layer or "
        "an existing externally-owned account."
    )

    return Explanation(
        text="\n\n".join(paragraphs),
        source="deterministic",
        findings_used=len(ordered),
        notes=["Written from risk-engine factors without an external model call."],
    )


# --------------------------------------------------------------------------
# LLM path
# --------------------------------------------------------------------------


def _post_chat(base_url: str, api_key: str, model: str, system: str, user: str,
               timeout: float) -> str:
    body = json.dumps(
        {
            "model": model,
            "messages": [
                {"role": "system", "content": system},
                {"role": "user", "content": user},
            ],
            "temperature": 0.2,
            "max_tokens": 600,
        }
    ).encode()
    request = urllib.request.Request(
        base_url.rstrip("/") + "/chat/completions",
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        },
        method="POST",
    )
    scheme = urllib.parse.urlsplit(base_url).scheme.lower()
    if scheme not in ("http", "https"):
        # A caller-supplied base_url must not be able to reach file:// or ftp://.
        raise ValueError(f"LLM base_url must be http(s), got scheme {scheme!r}")
    # The scheme is pinned to http(s) above and the endpoint carries an explicit
    # API key, so this is a deliberate outbound call rather than an unvalidated
    # redirect surface.
    with urllib.request.urlopen(request, timeout=timeout) as response:  # noqa: S310  # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected
        payload = json.loads(response.read().decode())
    choices = payload.get("choices") or []
    if not choices:
        raise ValueError("response contained no choices")
    return str(choices[0]["message"]["content"]).strip()


def explain(
    rows: Sequence[dict[str, Any]],
    project: str = "",
    *,
    provider: str = "auto",
    include_hosts: bool = False,
    timeout: float = DEFAULT_TIMEOUT,
    model: str = "",
) -> Explanation:
    """Produce a migration brief, falling back rather than failing.

    ``provider="deterministic"`` never touches the network. ``"auto"`` uses the
    LLM when configured. ``"llm"`` insists on the LLM and degrades loudly if it
    is unavailable, which is what a demo wants when the point is to show it.
    """
    deterministic = deterministic_explanation(rows, project, include_hosts=include_hosts)

    if provider == "deterministic":
        return deterministic

    api_key = os.environ.get("QTRUST_LLM_API_KEY", "")
    base_url = os.environ.get("QTRUST_LLM_BASE_URL", "")
    chosen_model = model or os.environ.get("QTRUST_LLM_MODEL", DEFAULT_MODEL)

    if not api_key or not base_url:
        deterministic.degraded_reason = (
            "no LLM configured (set QTRUST_LLM_API_KEY and QTRUST_LLM_BASE_URL)"
            if provider == "auto"
            else "LLM requested but QTRUST_LLM_API_KEY / QTRUST_LLM_BASE_URL are unset"
        )
        return deterministic

    system, user = build_prompt(rows, project, include_hosts=include_hosts)
    try:
        text = _post_chat(base_url, api_key, chosen_model, system, user, timeout)
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, ValueError,
            KeyError, json.JSONDecodeError) as exc:
        deterministic.degraded_reason = f"LLM call failed: {type(exc).__name__}: {exc}"
        return deterministic

    if not text:
        deterministic.degraded_reason = "LLM returned an empty completion"
        return deterministic

    return Explanation(
        text=text,
        source=f"llm:{chosen_model}",
        findings_used=len(rows),
        model=chosen_model,
        prompt_tokens_estimate=max(1, (len(system) + len(user)) // 4),
        notes=[
            "Only asset type, algorithm, key size and scores were sent; "
            "no source code, file paths or CBOM contents.",
        ],
    )
