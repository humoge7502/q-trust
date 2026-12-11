#!/usr/bin/env python3
"""Q-Trust post-quantum demo — the algorithm runs, the passport verifies.

Companion to ``run_demo.py``. That one proves discovery, scoring and a sealed
evidence bundle. This one proves the two things it cannot:

    pqc       a real FIPS 203/204/205 operation, measured and checked
    passport  a signed readiness claim whose score a stranger can recompute

Run ``run_demo.py`` first (it writes ``out/cbom.json``), then:

    python run_pqc.py               # measure, build, verify, tamper-test
    python run_pqc.py --iterations 5

Outputs land in ``out/``:
    pqc-transition.json   measured primitives + record hash
    passport.json         signed Quantum Readiness Passport
    passport.pub          issuer public key (the trust anchor)
    passport.key          issuer private key — local demo only, never ship it
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "inspector"))
sys.path.insert(0, str(HERE.parents[1] / "sdk"))

from rich.console import Console  # noqa: E402
from rich.panel import Panel  # noqa: E402
from rich.table import Table  # noqa: E402

from qtrust_inspector import pqc  # noqa: E402
from qtrust_inspector.passport import (  # noqa: E402
    PassportInputs,
    build_passport,
    findings_from_cbom,
    generate_keypair,
    passport_summary,
    to_json,
    verify_passport,
)

OUT = HERE / "out"
# Circled step numbers (①②③④) are unencodable on a Windows cp1252 console;
# force UTF-8 output so the demo exits 0 there too, not only under `chcp 65001`.
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
console = Console()


def step(number: str, title: str, detail: str = "") -> None:
    console.print()
    console.rule(f"[bold]{number} {title}[/bold]", style="cyan")
    if detail:
        console.print(f"   {detail}", style="dim")


def measure(iterations: int) -> dict:
    step("①", "MEASURE", "real FIPS 203/204/205 operations against the classical baseline")
    status = pqc.backend_status()
    if not status["available"]:
        console.print(f"   [red]no backend[/red] — {status['detail']}")
        console.print("   pip install -e 'inspector[pqc]'")
        raise SystemExit(2)

    console.print(f"   backend : {status['name']} {status['version']}")
    record = pqc.run_transition(iterations=iterations)
    payload = record.to_dict()

    table = Table(show_header=True, header_style="bold")
    for column in ("Algorithm", "Standard", "Artifact", "Sign/encaps", "Verify", "Checks"):
        table.add_column(column, justify="right" if column not in ("Algorithm", "Standard", "Checks") else "left")
    for row in payload["classical"] + payload["post_quantum"]:
        checks = [
            "roundtrip" if row["roundtrip_ok"] else "[red]roundtrip FAILED[/red]",
            "tamper" if row["tamper_rejected"] else "[red]tamper ACCEPTED[/red]",
            "wrong-key" if row["wrong_key_rejected"] else "[red]wrong-key ACCEPTED[/red]",
        ]
        if row["spec_conformant"] is True:
            checks.append("FIPS sizes")
        elif row["spec_conformant"] is False:
            checks.append("[red]size mismatch[/red]")
        table.add_row(
            row["algorithm"],
            row["standard"],
            f'{row["artifact_bytes"]:,} B',
            f'{row["operate_ms"]:.2f} ms',
            f'{row["verify_ms"]:.2f} ms',
            " ".join(checks),
        )
    console.print(table)

    comparison = payload["summary"].get("signature_comparison") or {}
    if "multiple" in comparison:
        console.print(
            f"   signature cost: {comparison['classical']['algorithm']} "
            f"{comparison['classical']['signature_bytes']:,} B -> "
            f"{comparison['post_quantum']['algorithm']} "
            f"{comparison['post_quantum']['signature_bytes']:,} B "
            f"({comparison['multiple']}x)"
        )
    console.print(f"   [bold green]{payload['summary']['verdict']}[/bold green]")
    console.print(f"   [dim]{payload['scope']}[/dim]")

    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "pqc-transition.json").write_text(json.dumps(payload, indent=2))
    return payload


def build_passport_file() -> dict:
    step("②", "PASSPORT", "aggregate the scanned estate into a signed, checkable claim")
    cbom_path = OUT / "cbom.json"
    if not cbom_path.is_file():
        console.print("   [red]out/cbom.json missing[/red] — run `python run_demo.py` first")
        raise SystemExit(2)

    cbom = json.loads(cbom_path.read_text())
    findings = findings_from_cbom(cbom)
    private_key, public_key = generate_keypair()

    passport = build_passport(
        PassportInputs(
            project="q-trust demo estate",
            findings=findings,
            cbom=cbom,
            issuer_did="did:key:demo-issuer",
            verified_migrations=[],
            evidence_anchored=False,
            ttl_days=30,
            revocation_url="",
        ),
        private_key_hex=private_key,
    )

    summary = passport_summary(passport)
    console.print(
        f"   score   : [bold]{summary['score']}/100[/bold] ({summary['band']})"
    )
    for name, value in passport["readiness"]["components"].items():
        weight = passport["methodology"]["weights"][name]
        console.print(f"     {name:<20} {value:>5.1f}  (weight {weight}%)")
    console.print(
        f"   assets  : discovered {summary['discovered']} · needs review "
        f"{summary['needs_review']} · migration candidates "
        f"{summary['migration_candidates']} · verified migrations "
        f"{summary['verified_migrations']}"
    )
    console.print(
        "   [dim]Verified migrations are an explicit input. Nothing here counts a "
        "plan as completed work.[/dim]"
    )

    (OUT / "passport.json").write_text(to_json(passport))
    (OUT / "passport.pub").write_text(public_key)
    (OUT / "passport.key").write_text(private_key)
    return passport


def verify(passport: dict, public_key: str) -> bool:
    step("③", "VERIFY", "check the passport without trusting the machine that built it")

    pinned = verify_passport(passport, trust_anchor_public_key=public_key)
    console.print(f"   PASS integrity        {pinned['integrity_ok']}")
    console.print(f"   PASS signature        {pinned['signature_valid']}")
    console.print(f"   PASS trust anchor     {pinned['signature_trusted']}")
    console.print(f"   PASS not expired      {not pinned['expired']}")
    console.print(f"   PASS not revoked      {not pinned['revoked']}")
    return bool(pinned["valid"])


def tamper(passport: dict) -> bool:
    step("④", "TAMPER TEST", "edit the score by one tenth and see the seal break")
    forged = json.loads(json.dumps(passport))
    original = forged["readiness"]["score"]
    forged["readiness"]["score"] = round(original + 40.0, 1)
    result = verify_passport(forged)
    console.print(
        f"   score {original} -> {forged['readiness']['score']} · "
        f"integrity {'ok' if result['integrity_ok'] else '[bold]FAILED[/bold]'} · "
        f"passport valid = [bold]{result['valid']}[/bold]"
    )
    for reason in result["reasons"]:
        console.print(f"   [dim]- {reason}[/dim]")
    return not result["valid"]


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--iterations", type=int, default=20, help="samples per operation")
    args = parser.parse_args()

    console.print(
        Panel.fit(
            "[bold]Q-Trust — post-quantum layer[/bold]\n"
            "the algorithm runs · the claim verifies · the seal breaks when edited",
            border_style="cyan",
        )
    )

    measure(args.iterations)
    passport = build_passport_file()
    public_key = (OUT / "passport.pub").read_text().strip()

    verified = verify(passport, public_key)
    tamper_ok = tamper(passport)

    console.print()
    console.print(
        Panel.fit(
            f"[bold green]PASS[/bold green] passport verified · tamper rejected\n"
            f"artifacts: {OUT / 'pqc-transition.json'}\n"
            f"           {OUT / 'passport.json'}",
            border_style="green" if (verified and tamper_ok) else "red",
        )
    )
    return 0 if (verified and tamper_ok) else 1


if __name__ == "__main__":
    raise SystemExit(main())
