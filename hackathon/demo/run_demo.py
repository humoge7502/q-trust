#!/usr/bin/env python3
"""Q-Trust end-to-end demo — one command, no infrastructure, nothing to fail.

Runs the real pipeline against a real cryptographic estate:

    scan -> score -> comply -> plan -> attest -> verify -> tamper-test

Every step uses the shipped code paths (``qtrust_inspector`` for discovery,
risk and compliance, ``qtrust.bundle`` for the Merkle commitment and Ed25519
proof). Nothing is mocked and no network is touched, which is the point: this
is the demo that survives a venue with no wifi.

Outputs land in ``out/``:
    cbom.json        CycloneDX 1.7 Cryptographic Bill of Materials
    bundle.json      qtrust.certification.v1 — signed, offline-verifiable
    evidence.html    self-contained certificate page (open in any browser)

Usage:
    python run_demo.py                 # full run, opens nothing
    python run_demo.py --open          # also open evidence.html
    python run_demo.py --quiet         # artifacts only
"""
from __future__ import annotations

import argparse
import hashlib
import json
import secrets
import sys
import webbrowser
from collections import Counter, defaultdict
from datetime import datetime, timedelta, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "inspector"))
sys.path.insert(0, str(HERE.parents[1] / "sdk"))

from rich.console import Console  # noqa: E402
from rich.panel import Panel  # noqa: E402
from rich.table import Table  # noqa: E402
from rich.text import Text  # noqa: E402

from qtrust_inspector.compliance import ComplianceEngine, ComplianceFramework  # noqa: E402
from qtrust_inspector.cyclonedx import generate_cyclonedx  # noqa: E402
from qtrust_inspector.manifest_scanner import scan_manifest  # noqa: E402
from qtrust_inspector.models import ScanResult  # noqa: E402
from qtrust_inspector.risk_engine import (  # noqa: E402
    calculate_migration_priority,
    calculate_risk_score,
)
from qtrust_inspector.roadmap import generate_roadmap  # noqa: E402
from qtrust_inspector.scanner import scan_directory  # noqa: E402
from qtrust_inspector.source_scanner import scan_source_directory  # noqa: E402

from qtrust.bundle import (  # noqa: E402
    BUNDLE_SCHEMA,
    bundle_digest,
    canonical_json,
    evidence_leaf_hash,
    merkle_root,
    verify_bundle,
)

# The stage output uses box-drawing characters and circled numerals (①②③).
# A Windows console defaults to cp1252, where those code points do not exist, so
# printing the first banner raises UnicodeEncodeError. Reconfigure the streams
# to UTF-8 (with replacement, never a crash) before rich touches them.
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):  # redirected to a non-text stream
        pass

console = Console(highlight=False, emoji=False)

ORG = "0x7A3f9C21bE45d8Aa10c4F6e2D9bB3c8107Ee5a42"
ORG_NAME = "Bharat Payments Ltd"
SENSITIVITY = 4          # payment-card data: high
DATA_LIFETIME = 10       # years a settlement record must stay confidential


# ---------------------------------------------------------------------------
# crypto plumbing for the attestation
# ---------------------------------------------------------------------------

def new_issuer() -> tuple[object, str]:
    """Create a fresh Ed25519 issuer key and its did:key identifier."""
    import base58
    from nacl.signing import SigningKey

    sk = SigningKey.generate()
    raw = b"\xed\x01" + bytes(sk.verify_key)
    return sk, "did:key:z" + base58.b58encode(raw).decode("ascii")


def sha256_hex(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def build_bundle(sk, issuer: str, records: list[dict], claims: dict) -> dict:
    leaves = []
    for rec in records:
        body = rec["record"]
        leaves.append(
            {
                "kind": rec["kind"],
                "id": rec["id"],
                "digest": sha256_hex(canonical_json(body)),
                "record": body,
            }
        )

    now = datetime.now(timezone.utc).replace(microsecond=0)
    bundle = {
        "schema": BUNDLE_SCHEMA,
        "bundle_id": "qtrust-" + secrets.token_hex(8),
        "issuer": issuer,
        "subject": {"org": ORG, "name": ORG_NAME},
        "issued_at": now.isoformat(),
        "valid_from": (now - timedelta(minutes=1)).isoformat(),
        "valid_until": (now + timedelta(days=90)).isoformat(),
        "verdict": claims["verdict"],
        "claims": claims,
        "caveats": [
            "Estate was discovered by static inspection; runtime-only crypto is out of scope.",
            "Quantum risk is modelled from published NIST and CNSA 2.0 guidance, not measured.",
        ],
        "evidence": {
            "hash_algorithm": "sha256",
            "leaves": leaves,
            "leaf_count": len(leaves),
            "merkle_root": merkle_root([evidence_leaf_hash(leaf) for leaf in leaves]),
        },
    }
    bundle["digest"] = bundle_digest(bundle)

    payload = canonical_json(bundle).encode("utf-8")
    bundle["proof"] = {
        "type": "Ed25519Signature2020",
        "verificationMethod": f"{issuer}#key-1",
        "proofValue": sk.sign(payload).signature.hex(),
    }
    return bundle


# ---------------------------------------------------------------------------
# pipeline
# ---------------------------------------------------------------------------

def scan_estate(root: Path) -> ScanResult:
    result = scan_directory(str(root))
    for f in scan_source_directory(str(root)):
        result.findings.append(f)
    for f in scan_manifest(str(root)):
        result.findings.append(f)
    # Drop exact duplicate (asset_type, host, algorithm) triples so the estate
    # count reflects assets, not scanner overlap.
    seen: set[tuple] = set()
    unique = []
    for f in result.findings:
        key = (f.asset_type, f.host, f.algorithm)
        if key in seen:
            continue
        seen.add(key)
        unique.append(f)
    result.findings = unique
    return result


def score_estate(scan: ScanResult):
    scored = []
    for f in scan.findings:
        rs = calculate_risk_score(f, data_sensitivity=SENSITIVITY, data_lifetime_years=DATA_LIFETIME)
        pr = calculate_migration_priority(
            f, rs, data_sensitivity=SENSITIVITY, data_lifetime_years=DATA_LIFETIME
        )
        scored.append((f, rs, pr))
    scored.sort(key=lambda p: -p[2])
    return scored


def comply(scan: ScanResult):
    engine = ComplianceEngine()
    out = {}
    for fw in (ComplianceFramework.NIST_SP_800_131A, ComplianceFramework.CNSA_2_0):
        results = [engine.evaluate(f, fw) for f in scan.findings]
        total = sum(r.total_rules for r in results)
        ok = sum(r.compliant_count for r in results)
        out[fw.value] = {
            "score": round(100 * ok / total, 1) if total else 100.0,
            "rules": total,
            "compliant": ok,
            "non_compliant": sum(r.non_compliant_count for r in results),
        }
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--estate", default=str(HERE / "estate"))
    ap.add_argument("--out", default=str(HERE / "out"))
    ap.add_argument("--open", action="store_true")
    ap.add_argument("--quiet", action="store_true")
    args = ap.parse_args()

    estate = Path(args.estate)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)

    if not estate.exists():
        console.print("[red]No estate found. Run: python build_estate.py[/red]")
        return 2

    say = (lambda *a, **k: None) if args.quiet else console.print

    if not args.quiet:
        console.print()
        console.print(
            Panel(
                Text.from_markup(
                    "[bold]Q-TRUST[/bold]  [dim]post-quantum migration & attestation protocol[/dim]\n"
                    f"[dim]estate:[/dim] {ORG_NAME}   [dim]subject:[/dim] {ORG}\n"
                    "[dim]mode:[/dim] offline, deterministic, no chain, no network"
                ),
                border_style="cyan",
                padding=(1, 2),
            )
        )

    # ---- 1. SCAN -----------------------------------------------------------
    say("\n[bold cyan]① DISCOVER[/bold cyan]  walking the cryptographic estate")
    scan = scan_estate(estate)
    by_type = Counter(f.asset_type for f in scan.findings)
    say(
        f"   [green]{len(scan.findings)}[/green] cryptographic assets across "
        f"[green]{len(by_type)}[/green] asset classes: "
        + ", ".join(f"{k} ({v})" for k, v in by_type.most_common())
    )

    # ---- 2. SCORE ----------------------------------------------------------
    say("\n[bold cyan]② SCORE[/bold cyan]     quantum exposure per asset")
    scored = score_estate(scan)
    levels = Counter(rs.risk_level.value for _, rs, _ in scored)
    say(
        "   exposure: "
        + "  ".join(
            f"[{'red' if lv in ('CRITICAL', 'HIGH') else 'yellow' if lv == 'MEDIUM' else 'green'}]{lv}[/] {n}"
            for lv, n in levels.most_common()
        )
        + "   [dim](all asymmetric crypto is quantum-broken — exposure alone cannot rank)[/dim]"
    )
    if not args.quiet:
        t = Table(box=None, pad_edge=False, show_header=True, header_style="dim")
        t.add_column("asset", overflow="fold", max_width=40)
        t.add_column("algorithm", width=11)
        t.add_column("class", width=14)
        t.add_column("q-vuln", width=9)
        t.add_column("prio", justify="right", width=5)
        t.add_column("migrate to", width=15)
        for f, rs, pr in scored[:7]:
            t.add_row(
                Path(f.host).name if "\\" in f.host or "/" in f.host else f.host,
                f.algorithm or "-",
                f.asset_type.replace("_", " "),
                rs.quantum_vulnerability.value,
                f"{pr:.0f}",
                (rs.recommended_replacement or "-").split(" or ")[0],
            )
        console.print(t)

    # ---- 3. COMPLY ---------------------------------------------------------
    say("\n[bold cyan]③ COMPLY[/bold cyan]    against the frameworks that set the deadline")
    compliance = comply(scan)
    for name, c in compliance.items():
        bar = "█" * int(c["score"] / 5) + "░" * (20 - int(c["score"] / 5))
        say(f"   {name:<22} {bar} {c['score']:>5.1f}%   ({c['compliant']}/{c['rules']} rules)")

    # ---- 4. PLAN -----------------------------------------------------------
    say("\n[bold cyan]④ PLAN[/bold cyan]      an order a CISO can sign")
    roadmap = generate_roadmap(scan, daily_rate_usd=1200.0)
    phases = roadmap.get("phases") or roadmap.get("roadmap") or []
    total_effort = roadmap.get("total_effort_days") or roadmap.get("total_days")
    if isinstance(phases, list):
        for ph in phases[:5]:
            if isinstance(ph, dict):
                name = ph.get("name") or ph.get("phase") or "phase"
                n = len(ph.get("tasks") or ph.get("assets") or [])
                days = ph.get("effort_days")
                say(f"   {str(name)[:44]:<44} {n:>3} assets" + (f"   [dim]{days:.0f}d[/dim]" if days else ""))
    cost = roadmap.get("estimated_cost")
    say(f"   [dim]estimated effort: {total_effort} engineer-days"
        + (f" · ${cost:,.0f} at $1,200/day[/dim]" if cost else "[/dim]"))

    # ---- 5. ATTEST ---------------------------------------------------------
    say("\n[bold cyan]⑤ ATTEST[/bold cyan]    seal the evidence, sign it, commit it")
    records = []
    for i, (f, rs, pr) in enumerate(scored):
        records.append(
            {
                "kind": "asset",
                "id": f"asset-{i:03d}",
                "record": {
                    "asset_type": f.asset_type,
                    "location": Path(f.host).name if ("\\" in f.host or "/" in f.host) else f.host,
                    "algorithm": f.algorithm,
                    "key_size": f.key_size,
                    "quantum_vulnerability": rs.quantum_vulnerability.value,
                    "exposure_score": rs.overall_risk_score,
                    "migration_priority": pr,
                    "risk_level": rs.risk_level.value,
                    "recommended_replacement": rs.recommended_replacement,
                },
            }
        )
    records.append(
        {
            "kind": "audit",
            "id": "audit-000",
            "record": {
                "framework_scores": compliance,
                "assets_total": len(scan.findings),
                "critical_count": levels.get("CRITICAL", 0),
                "high_count": levels.get("HIGH", 0),
                "engine": "qtrust-inspector",
            },
        }
    )

    verdict = "QUALIFIED" if levels.get("CRITICAL", 0) == 0 else "AT_RISK"
    pqc_ready = sum(
        1 for _, rs, _ in scored
        if rs.quantum_vulnerability.value == "pqc_ready"
    )
    claims = {
        "verdict": verdict,
        "pqc_ready": pqc_ready,
        "assets_total": len(scan.findings),
        "critical": levels.get("CRITICAL", 0),
        "high": levels.get("HIGH", 0),
        "nist_800_131a_score": compliance.get("NIST SP 800-131A", {}).get("score"),
        "cnsa_2_0_score": compliance.get("CNSA 2.0", {}).get("score"),
        "method": "qtrust.certification.v1",
    }

    sk, issuer = new_issuer()
    bundle = build_bundle(sk, issuer, records, claims)
    say(f"   evidence leaves : [green]{bundle['evidence']['leaf_count']}[/green]")
    say(f"   merkle root     : [dim]{bundle['evidence']['merkle_root'][:34]}…[/dim]")
    say(f"   issuer          : [dim]{issuer[:34]}…[/dim]")

    # ---- 6. VERIFY ---------------------------------------------------------
    say("\n[bold cyan]⑥ VERIFY[/bold cyan]    the part nobody else can do: check it without trusting us")
    verification = verify_bundle(bundle)
    checks = verification.checked
    for label, ok in (
        ("structure", checks.structure),
        ("digest", checks.digest),
        ("merkle commitment", checks.merkle),
        ("ed25519 signature", checks.signature),
        ("validity window", checks.validity),
    ):
        say(f"   {'[green]PASS[/green]' if ok else '[red]FAIL[/red]'}  {label}")

    # ---- 7. TAMPER ---------------------------------------------------------
    say("\n[bold cyan]⑦ TAMPER TEST[/bold cyan]  prove the seal actually holds")
    forged = json.loads(json.dumps(bundle))
    forged["evidence"]["leaves"][0]["record"]["exposure_score"] = 0.0
    tampered = verify_bundle(forged)
    say(
        f"   one field changed on one asset → bundle valid = "
        f"[red]{tampered.valid}[/red]  [dim]({tampered.reasons[0] if tampered.reasons else 'rejected'})[/dim]"
    )

    # ---- artifacts ---------------------------------------------------------
    risk_map = {f.host: int(rs.overall_risk_score // 10) for f, rs, _ in scored}
    cbom = generate_cyclonedx(scan, risk_map)
    (out_dir / "cbom.json").write_text(json.dumps(cbom, indent=2), encoding="utf-8")
    (out_dir / "bundle.json").write_text(json.dumps(bundle, indent=2), encoding="utf-8")

    html = render_html(bundle, scored, compliance, roadmap, estate, verification, tampered)
    (out_dir / "evidence.html").write_text(html, encoding="utf-8")

    if not args.quiet:
        console.print()
        console.print(
            Panel(
                Text.from_markup(
                    f"[bold green]CERTIFIED[/bold green]  verdict [bold]{verdict}[/bold]  "
                    f"· {len(scan.findings)} assets · {levels.get('CRITICAL', 0)} critical\n"
                    f"[dim]artifacts:[/dim] {out_dir / 'cbom.json'}\n"
                    f"[dim]           [/dim] {out_dir / 'bundle.json'}\n"
                    f"[dim]           [/dim] {out_dir / 'evidence.html'}"
                ),
                border_style="green",
                padding=(1, 2),
            )
        )

    if args.open:
        webbrowser.open((out_dir / "evidence.html").resolve().as_uri())

    return 0 if verification.valid and not tampered.valid else 1


# ---------------------------------------------------------------------------
# the certificate page
# ---------------------------------------------------------------------------

def render_html(bundle, scored, compliance, roadmap, estate, verification, tampered) -> str:
    leaves = bundle["evidence"]["leaves"]
    assets = [l["record"] for l in leaves if l["kind"] == "asset"]
    audit = next((l["record"] for l in leaves if l["kind"] == "audit"), {})

    level_color = {
        "CRITICAL": "#ef4444",
        "HIGH": "#f97316",
        "MEDIUM": "#eab308",
        "LOW": "#22c55e",
        "NONE": "#64748b",
    }

    rows = []
    for a in sorted(assets, key=lambda x: -x["migration_priority"]):
        c = level_color.get(a["risk_level"], "#64748b")
        rows.append(
            f"""<tr>
      <td class="mono ellipsis">{a['location']}</td>
      <td>{a['asset_type'].replace('_', ' ')}</td>
      <td class="mono">{a['algorithm'] or '—'}{(' / ' + str(a['key_size'])) if a['key_size'] and not (a['algorithm'] or '').startswith('Ed') else ''}</td>
      <td class="mono dim">{a['quantum_vulnerability']}</td>
      <td class="num"><span class="score">{a['migration_priority']:.0f}</span></td>
      <td><span class="pill" style="--c:{c}">{a['risk_level']}</span></td>
      <td class="mono dim target">{a['recommended_replacement'] or '—'}</td>
    </tr>"""
        )

    bars = []
    for name, c in compliance.items():
        bars.append(
            f"""<div class="bar-row">
      <div class="bar-label">{name}</div>
      <div class="bar-track"><div class="bar-fill" style="width:{c['score']}%"></div></div>
      <div class="bar-val">{c['score']:.1f}%<span class="dim"> · {c['compliant']}/{c['rules']} rules</span></div>
    </div>"""
        )

    checks = verification.checked
    check_rows = "".join(
        f"""<div class="check {'ok' if ok else 'bad'}">
        <span class="tick">{'✓' if ok else '✕'}</span><span>{label}</span></div>"""
        for label, ok in (
            ("Document structure", checks.structure),
            ("Content digest (SHA-256)", checks.digest),
            ("Merkle commitment over evidence", checks.merkle),
            ("Ed25519 signature", checks.signature),
            ("Validity window", checks.validity),
        )
    )

    phases = roadmap.get("phases") or roadmap.get("roadmap") or []
    phase_html = ""
    if isinstance(phases, list):
        for i, ph in enumerate(phases[:5]):
            if not isinstance(ph, dict):
                continue
            name = ph.get("name") or ph.get("phase") or f"Phase {i + 1}"
            n = len(ph.get("tasks") or ph.get("assets") or [])
            days = ph.get("effort_days")
            meta = f"{n} assets" + (f" · {days:.0f}d" if days else "")
            phase_html += f"""<div class="phase"><div class="phase-n">{i + 1:02d}</div>
        <div><div class="phase-name">{name}</div><div class="dim">{meta}</div></div></div>"""

    issued = bundle["issued_at"][:19].replace("T", " ")
    valid = bundle["valid_until"][:10]

    return f"""<!DOCTYPE html>
<html lang="en" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Q-Trust · Certification bundle {bundle['bundle_id']}</title>
<style>
  :root {{
    --bg:#070a10; --panel:#0d1219; --panel-2:#111823; --line:#1e2836;
    --fg:#e8eef7; --dim:#7d8ea6; --accent:#22d3ee; --ok:#22c55e; --bad:#ef4444;
    --mono:ui-monospace,SFMono-Regular,"SF Mono",Menlo,Consolas,monospace;
    --sans:-apple-system,BlinkMacSystemFont,"Segoe UI",Inter,Roboto,sans-serif;
  }}
  @media (prefers-color-scheme: light) {{
    html[data-theme="dark"] {{ }}
  }}
  * {{ box-sizing:border-box; }}
  body {{
    margin:0; background:var(--bg); color:var(--fg); font-family:var(--sans);
    font-size:14px; line-height:1.55;
    background-image:radial-gradient(900px 500px at 15% -10%,rgba(34,211,238,.10),transparent 60%),
                     radial-gradient(700px 400px at 95% 0%,rgba(139,92,246,.09),transparent 60%);
  }}
  .wrap {{ max-width:1120px; margin:0 auto; padding:48px 28px 80px; }}
  .eyebrow {{ font-family:var(--mono); font-size:11px; letter-spacing:.18em;
    text-transform:uppercase; color:var(--accent); }}
  h1 {{ font-size:34px; letter-spacing:-.02em; margin:10px 0 6px; font-weight:650; }}
  .sub {{ color:var(--dim); font-size:15px; }}
  .verdict {{ display:inline-flex; align-items:center; gap:9px; margin-top:18px;
    padding:8px 16px; border-radius:999px; font-family:var(--mono); font-size:12.5px;
    letter-spacing:.1em; border:1px solid rgba(239,68,68,.35); color:#fca5a5;
    background:rgba(239,68,68,.08); }}
  .verdict .dot {{ width:7px; height:7px; border-radius:50%; background:var(--bad);
    box-shadow:0 0 12px var(--bad); }}
  .grid {{ display:grid; grid-template-columns:repeat(4,1fr); gap:12px; margin:32px 0; }}
  .stat {{ background:var(--panel); border:1px solid var(--line); border-radius:12px; padding:16px 18px; }}
  .stat .k {{ font-family:var(--mono); font-size:10.5px; letter-spacing:.14em;
    text-transform:uppercase; color:var(--dim); }}
  .stat .v {{ font-size:26px; font-weight:640; margin-top:6px; letter-spacing:-.02em; }}
  .stat .v.warn {{ color:#f97316; }} .stat .v.bad {{ color:var(--bad); }}
  section {{ margin-top:44px; }}
  h2 {{ font-family:var(--mono); font-size:11px; letter-spacing:.18em;
    text-transform:uppercase; color:#9db0c8; font-weight:500;
    border-bottom:1px solid var(--line); padding-bottom:10px; margin:0 0 18px; }}
  table {{ width:100%; border-collapse:collapse; font-size:13px; }}
  th {{ text-align:left; font-family:var(--mono); font-size:10px; letter-spacing:.12em;
    text-transform:uppercase; color:var(--dim); font-weight:500; padding:8px 10px;
    border-bottom:1px solid var(--line); }}
  td {{ padding:9px 10px; border-bottom:1px solid rgba(30,40,54,.55); vertical-align:middle; }}
  tr:hover td {{ background:rgba(34,211,238,.035); }}
  .mono {{ font-family:var(--mono); font-size:12px; }}
  .dim {{ color:var(--dim); }}
  .num {{ text-align:right; }}
  .score {{ font-family:var(--mono); font-weight:600; }}
  .ellipsis {{ max-width:230px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }}
  .target {{ max-width:200px; white-space:normal; line-height:1.4; }}
  .pill {{ font-family:var(--mono); font-size:10px; letter-spacing:.08em; padding:3px 8px;
    border-radius:5px; color:var(--c); background:color-mix(in srgb,var(--c) 14%,transparent);
    border:1px solid color-mix(in srgb,var(--c) 32%,transparent); }}
  .bar-row {{ display:grid; grid-template-columns:200px 1fr 200px; align-items:center;
    gap:16px; padding:9px 0; }}
  .bar-label {{ font-size:13px; }}
  .bar-track {{ height:7px; background:var(--panel-2); border-radius:99px; overflow:hidden; }}
  .bar-fill {{ height:100%; border-radius:99px;
    background:linear-gradient(90deg,#0e7490,#22d3ee); }}
  .bar-val {{ font-family:var(--mono); font-size:12.5px; text-align:right; }}
  .checks {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:10px; }}
  .check {{ display:flex; align-items:center; gap:10px; padding:11px 14px;
    border-radius:9px; border:1px solid var(--line); background:var(--panel); font-size:13px; }}
  .check.ok {{ border-color:rgba(34,197,94,.28); }}
  .check.bad {{ border-color:rgba(239,68,68,.32); }}
  .tick {{ font-family:var(--mono); font-weight:700; }}
  .check.ok .tick {{ color:var(--ok); }} .check.bad .tick {{ color:var(--bad); }}
  .proof {{ background:var(--panel); border:1px solid var(--line); border-radius:12px;
    padding:18px 20px; font-family:var(--mono); font-size:11.5px; line-height:2; }}
  .proof .k {{ color:var(--dim); display:inline-block; width:150px; }}
  .proof .v {{ color:#a5f3fc; word-break:break-all; }}
  .phases {{ display:grid; grid-template-columns:repeat(auto-fit,minmax(200px,1fr)); gap:10px; }}
  .phase {{ display:flex; gap:13px; align-items:flex-start; padding:14px;
    background:var(--panel); border:1px solid var(--line); border-radius:10px; }}
  .phase-n {{ font-family:var(--mono); font-size:11px; color:var(--accent);
    border:1px solid rgba(34,211,238,.3); border-radius:5px; padding:1px 6px; }}
  .phase-name {{ font-size:13px; font-weight:520; }}
  .tamper {{ border:1px solid rgba(239,68,68,.3); background:rgba(239,68,68,.05);
    border-radius:12px; padding:18px 20px; }}
  .tamper h3 {{ margin:0 0 8px; font-size:14px; color:#fca5a5; font-weight:600; }}
  .tamper p {{ margin:0; color:var(--dim); font-size:13px; }}
  .tamper code {{ font-family:var(--mono); font-size:12px; color:#fca5a5; }}
  footer {{ margin-top:56px; padding-top:20px; border-top:1px solid var(--line);
    display:flex; justify-content:space-between; flex-wrap:wrap; gap:12px;
    font-family:var(--mono); font-size:11px; color:var(--dim); }}
  @media (max-width:820px) {{
    .grid {{ grid-template-columns:repeat(2,1fr); }}
    .bar-row {{ grid-template-columns:1fr; gap:6px; }}
    .bar-val {{ text-align:left; }}
    h1 {{ font-size:26px; }}
  }}
</style>
</head>
<body>
<div class="wrap">

  <div class="eyebrow">Q-Trust · certification bundle</div>
  <h1>Post-quantum readiness certificate</h1>
  <div class="sub">{bundle['subject']['name']} · <span class="mono">{bundle['subject']['org']}</span></div>
  <div class="verdict"><span class="dot"></span>{bundle['verdict'].replace('_', ' ')} · {bundle['claims']['critical']} critical assets outstanding</div>

  <div class="grid">
    <div class="stat"><div class="k">assets discovered</div><div class="v">{bundle['claims']['assets_total']}</div></div>
    <div class="stat"><div class="k">critical exposure</div><div class="v bad">{bundle['claims']['critical']}</div></div>
    <div class="stat"><div class="k">post-quantum ready</div><div class="v bad">{bundle['claims'].get('pqc_ready', 0)}</div></div>
    <div class="stat"><div class="k">evidence leaves</div><div class="v">{bundle['evidence']['leaf_count']}</div></div>
  </div>

  <section>
    <h2>Quantum exposure by asset</h2>
    <table>
      <thead><tr>
        <th>location</th><th>class</th><th>algorithm</th><th>quantum</th>
        <th class="num">priority</th><th>level</th><th>migrate to</th>
      </tr></thead>
      <tbody>{''.join(rows)}</tbody>
    </table>
  </section>

  <section>
    <h2>Regulatory posture</h2>
    {''.join(bars)}
  </section>

  <section>
    <h2>Migration sequence</h2>
    <div class="phases">{phase_html or '<div class="dim">no phases emitted</div>'}</div>
  </section>

  <section>
    <h2>Independent verification</h2>
    <div class="checks">{check_rows}</div>
  </section>

  <section>
    <h2>Tamper evidence</h2>
    <div class="tamper">
      <h3>Altered bundle rejected</h3>
      <p>One field on one asset was changed after signing. Re-verification failed with
      <code>{tampered.reasons[0] if tampered.reasons else 'rejected'}</code>.
      The seal is not decorative — it is the only thing that makes the claim checkable.</p>
    </div>
  </section>

  <section>
    <h2>Cryptographic commitment</h2>
    <div class="proof">
      <div><span class="k">bundle id</span><span class="v">{bundle['bundle_id']}</span></div>
      <div><span class="k">merkle root</span><span class="v">{bundle['evidence']['merkle_root']}</span></div>
      <div><span class="k">digest</span><span class="v">{bundle['digest']}</span></div>
      <div><span class="k">issuer did</span><span class="v">{bundle['issuer']}</span></div>
      <div><span class="k">signature</span><span class="v">{bundle['proof']['proofValue'][:96]}…</span></div>
      <div><span class="k">issued</span><span class="v">{issued} UTC</span></div>
      <div><span class="k">valid until</span><span class="v">{valid}</span></div>
    </div>
  </section>

  <footer>
    <div>qtrust.certification.v1 · Ed25519Signature2020 · sha256 Merkle</div>
    <div>verify offline: <span style="color:#a5f3fc">python -m qtrust.bundle bundle.json</span></div>
  </footer>
</div>
</body>
</html>"""


if __name__ == "__main__":
    raise SystemExit(main())
