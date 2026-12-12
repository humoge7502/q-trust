from __future__ import annotations

import importlib.util
import ipaddress
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

import typer
from rich.console import Console
from rich.progress import Progress, SpinnerColumn, TextColumn
from rich.table import Table

from .models import ScanResult
from .scanner import scan_directory, scan_host, scan_network

app = typer.Typer(
    name="crypto-inspector",
    help="Enterprise PQC migration scanner -- discover, score, comply, plan.",
    no_args_is_help=True,
    rich_markup_mode="rich",
)
console = Console()

# Create sub-command groups
mcp_app = typer.Typer(help="MCP server for AI coding agents")
app.add_typer(mcp_app, name="mcp")

pqc_app = typer.Typer(help="Post-quantum algorithm verification lab (FIPS 203/204/205)")
app.add_typer(pqc_app, name="pqc")

passport_app = typer.Typer(help="Quantum Readiness Passport: build, sign, verify")
app.add_typer(passport_app, name="passport")

def _load_sdk() -> tuple[object | None, object | None]:
    """Load the SDK without letting the repository ML package shadow it."""
    try:
        from qtrust import QTrustClient as client_class
        from qtrust.schema import CBOM as cbom_class
        return client_class, cbom_class
    except ImportError:
        sdk_root = Path(__file__).resolve().parents[2] / "sdk" / "qtrust"
        init_path = sdk_root / "__init__.py"
        if not init_path.is_file():
            return None, None
        spec = importlib.util.spec_from_file_location(
            "_qtrust_sdk", init_path, submodule_search_locations=[str(sdk_root)]
        )
        if spec is None or spec.loader is None:
            return None, None
        module = importlib.util.module_from_spec(spec)
        # Relative imports inside sdk/qtrust (for example .client) resolve
        # against the package name used by the import spec.
        sys.modules[spec.name] = module
        try:
            spec.loader.exec_module(module)
        except (ImportError, ModuleNotFoundError):
            return None, None
        return getattr(module, "QTrustClient", None), getattr(module, "CBOM", None)


QTrustClient, CBOM = _load_sdk()
SDK_AVAILABLE = QTrustClient is not None and CBOM is not None


@app.callback(invoke_without_command=True)
def _root(
    ctx: typer.Context,
    detectors: bool = typer.Option(
        False,
        "--detectors",
        help="Print active AST/regex detector capabilities as JSON and exit.",
    ),
):
    if detectors:
        from .ast_scanner import DETECTOR_CAPABILITIES
        typer.echo(json.dumps(DETECTOR_CAPABILITIES))
        raise typer.Exit()
    if ctx.invoked_subcommand is None and ctx.params.get("detectors") is None:
        raise typer.Exit()


def _get_client():
    if not SDK_AVAILABLE:
        console.print(
            "[red]qtrust-sdk is not installed.[/red] Install with:\n"
            "  pip install -e sdk/\n"
        )
        raise typer.Exit(1)
    try:
        return QTrustClient()
    except ValueError as e:
        console.print(f"[red]{e}[/red]")
        raise typer.Exit(1)


@app.command()
def host(
    hostname: str = typer.Argument(..., help="Hostname to scan"),
    ports: str = typer.Option("443,8443,22", "--ports", "-p"),
    output: Optional[Path] = typer.Option(None, "--output", "-o"),
    risk: bool = typer.Option(True, "--risk/--no-risk", help="Include risk scoring"),
    compliance: Optional[str] = typer.Option(None, "--compliance", "-c", help="Comma-separated frameworks: nist,cnsa,fips,nis2,fisma,fedramp,cmmc,pci,bsi,ncsc,asd,dora,hipaa (13 total)"),
    cyclonedx: Optional[Path] = typer.Option(None, "--cyclonedx", help="Export CycloneDX 1.7 CBOM"),
    sarif_out: Optional[Path] = typer.Option(None, "--sarif", help="Export SARIF 2.1 for GitHub"),
    register: bool = typer.Option(False, "--register"),
):
    """Scan a single host for cryptographic assets."""
    try:
        port_list = [int(p.strip()) for p in ports.split(",")]
    except ValueError as e:
        console.print(f"[red]Invalid port format: {e}[/red]")
        raise typer.Exit(1)
    with Progress(SpinnerColumn(), TextColumn("[progress.description]{task.description}"), transient=True) as progress:
        progress.add_task(description=f"Scanning {hostname}...", total=None)
        result = scan_host(hostname, port_list)
    _display(result)
    _apply_outputs(result, output, risk, compliance, cyclonedx, sarif_out, register)


@app.command()
def directory(
    path: Path = typer.Argument(..., help="Directory to scan"),
    output: Optional[Path] = typer.Option(None, "--output", "-o"),
    source: bool = typer.Option(True, "--source/--no-source", help="Scan source code for crypto APIs"),
    manifests: bool = typer.Option(True, "--manifests/--no-manifests", help="Scan package manifests"),
    binaries: bool = typer.Option(True, "--binaries/--no-binaries", help="Scan binaries/archives for embedded crypto artifacts"),
    ast: bool = typer.Option(True, "--ast/--no-ast", help="Enable AST-based crypto API detection (merged with regex results)"),
    risk: bool = typer.Option(True, "--risk/--no-risk", help="Include risk scoring"),
    compliance: Optional[str] = typer.Option(None, "--compliance", "-c"),
    cyclonedx: Optional[Path] = typer.Option(None, "--cyclonedx", help="Export CycloneDX 1.7 CBOM"),
    sarif_out: Optional[Path] = typer.Option(None, "--sarif", help="Export SARIF 2.1 for GitHub"),
):
    """Scan a directory for cryptographic assets (certs, keys, source, manifests)."""
    with Progress(SpinnerColumn(), TextColumn("[progress.description]{task.description}"), transient=True) as progress:
        progress.add_task(description=f"Scanning {path}...", total=None)
        result = scan_directory(str(path))
        if source:
            from .source_scanner import scan_source_directory
            for finding in scan_source_directory(str(path)):
                result.findings.append(finding)
        if manifests:
            from .manifest_scanner import scan_manifest
            for finding in scan_manifest(str(path)):
                result.findings.append(finding)
        if binaries:
            from .binary_scanner import scan_binaries_in_directory
            for finding in scan_binaries_in_directory(str(path)):
                result.findings.append(finding)
        if ast:
            from .ast_scanner import merge_findings_dedupe, scan_source_directory_ast
            result.findings = merge_findings_dedupe(
                result.findings,
                scan_source_directory_ast(str(path)),
            )
    _display(result)
    _apply_outputs(result, output, risk, compliance, cyclonedx, sarif_out, False)


@app.command()
def scan(
    target: str = typer.Argument(..., help="Target: hostname, directory path, or CIDR range"),
    output: Optional[Path] = typer.Option(None, "--output", "-o"),
    source: bool = typer.Option(True, "--source/--no-source"),
    manifests: bool = typer.Option(True, "--manifests/--no-manifests"),
    binaries: bool = typer.Option(True, "--binaries/--no-binaries"),
    ast: bool = typer.Option(True, "--ast/--no-ast", help="Enable AST-based crypto API detection (merged with regex results)"),
    risk: bool = typer.Option(True, "--risk/--no-risk"),
    compliance: Optional[str] = typer.Option(None, "--compliance", "-c"),
    cyclonedx: Optional[Path] = typer.Option(None, "--cyclonedx"),
    sarif_out: Optional[Path] = typer.Option(None, "--sarif"),
    evidence: Optional[Path] = typer.Option(None, "--evidence", help="Hash-chained evidence ledger path"),
    roadmap_out: Optional[Path] = typer.Option(None, "--roadmap", help="Migration roadmap output"),
    daily_rate: float = typer.Option(1500.0, "--daily-rate", help="Daily rate for cost estimation"),
    ci_gate: Optional[str] = typer.Option(
        None,
        "--ci-gate",
        help="Exit 1 when a finding meets or exceeds this criticality (critical|high|medium). Outputs are written before the gate trips so SARIF still uploads.",
    ),
):
    """Universal scan command -- auto-detects target type and runs all scanners."""
    results: list[ScanResult] = []
    # Fail loudly on a mistyped path: a directory-shaped target that does not
    # exist must not silently fall through to the network scanner and produce
    # a misleading "0 findings" clean report (exit 0 in CI pipelines).
    if Path(target).exists() and not Path(target).is_dir() and not _is_cidr(target) and _looks_like_path(target):
        console.print(f"[red]Error: target '{target}' is a file, not a directory, host, or CIDR range.[/red]")
        console.print("[yellow]Hint: directories are scanned with `crypto-inspector scan <dir>`, hosts by hostname.[/yellow]")
        raise typer.Exit(code=2)
    if not Path(target).exists() and _looks_like_path(target) and not _is_cidr(target):
        console.print(f"[red]Error: target path '{target}' does not exist.[/red]")
        console.print("[yellow]Hint: typo in the path? A missing path must not scan as clean.[/yellow]")
        raise typer.Exit(code=2)
    if Path(target).is_dir():
        with Progress(SpinnerColumn(), TextColumn("[progress.description]{task.description}"), transient=True) as progress:
            progress.add_task(description=f"Scanning directory {target}...", total=None)
            result = scan_directory(target)
            if source:
                from .source_scanner import scan_source_directory
                for finding in scan_source_directory(target):
                    result.findings.append(finding)
            if manifests:
                from .manifest_scanner import scan_manifest
                for finding in scan_manifest(target):
                    result.findings.append(finding)
            if binaries:
                from .binary_scanner import scan_binaries_in_directory
                for finding in scan_binaries_in_directory(target):
                    result.findings.append(finding)
            if ast:
                from .ast_scanner import merge_findings_dedupe, scan_source_directory_ast
                result.findings = merge_findings_dedupe(
                    result.findings,
                    scan_source_directory_ast(target),
                )
            results.append(result)
    elif _is_cidr(target):
        with Progress(SpinnerColumn(), TextColumn("[progress.description]{task.description}"), transient=True) as progress:
            progress.add_task(description=f"Scanning network {target}...", total=None)
            results = scan_network([target])
    else:
        with Progress(SpinnerColumn(), TextColumn("[progress.description]{task.description}"), transient=True) as progress:
            progress.add_task(description=f"Scanning host {target}...", total=None)
            result = scan_host(target)
            results.append(result)

    combined = _merge_results(results)
    _display(combined)

    if evidence:
        _write_evidence(combined, evidence)
    if roadmap_out:
        _write_roadmap(combined, roadmap_out, daily_rate)
    _apply_outputs(combined, output, risk, compliance, cyclonedx, sarif_out, False)

    if ci_gate:
        _run_ci_gate(combined, ci_gate)


@app.command()
def risk_score(
    scan_file: Path = typer.Argument(..., help="Path to a scan result JSON file"),
):
    """Calculate risk scores for a scan result."""
    data = json.loads(scan_file.read_text())
    findings = data.get("findings", [])
    from .risk_engine import calculate_risk_score
    from .models import AssetFinding
    table = Table(title="Risk Scores")
    table.add_column("Type", style="cyan")
    table.add_column("Algorithm", style="yellow")
    table.add_column("Location", style="green")
    table.add_column("Quantum", style="red")
    table.add_column("NIST", style="magenta")
    table.add_column("HNDL", style="blue")
    table.add_column("Risk", style="bold red")
    table.add_column("Action", style="white")
    for f_data in findings:
        finding = AssetFinding(**f_data)
        rs = calculate_risk_score(finding)
        nist = "YES" if rs.nist_800_131a_compliant else "NO"
        table.add_row(
            finding.asset_type,
            finding.algorithm or "-",
            finding.location,
            rs.quantum_vulnerability,
            nist,
            f"{rs.hndl_exposure_score:.0f}",
            rs.risk_level,
            rs.recommended_action[:50],
        )
    console.print(table)


@app.command()
def compliance_check(
    scan_file: Path = typer.Argument(..., help="Path to a scan result JSON file"),
    framework: str = typer.Option("nist,cnsa,fips", "--framework", "-f", help="Comma-separated frameworks"),
):
    """Evaluate compliance against PQC frameworks."""
    from .compliance import ComplianceEngine, ComplianceFramework
    from .models import AssetFinding
    engine = ComplianceEngine()
    fw_map = {
        "nist": ComplianceFramework.NIST_SP_800_131A,
        "cnsa": ComplianceFramework.CNSA_2_0,
        "fips": ComplianceFramework.FIPS_140_3,
        "nis2": ComplianceFramework.EU_NIS2,
        "fisma": ComplianceFramework.FISMA,
        "fedramp": ComplianceFramework.FEDRAMP,
        "cmmc": ComplianceFramework.CMMC,
        "pci": ComplianceFramework.PCI_DSS_4_0,
        "bsi": ComplianceFramework.BSI_TR_02102,
        "ncsc": ComplianceFramework.NCSC_UK,
        "asd": ComplianceFramework.ASD_ISM,
        "dora": ComplianceFramework.DORA,
        "hipaa": ComplianceFramework.HIPAA,
    }
    frameworks = [fw_map[f.strip()] for f in framework.split(",") if f.strip() in fw_map]
    data = json.loads(scan_file.read_text())
    findings = data.get("findings", [])
    for fw in frameworks:
        total = compliant = non_compliant = partial = 0
        for f_data in findings:
            finding = AssetFinding(**f_data)
            result = engine.evaluate(finding, fw)
            total += result.total_rules
            compliant += result.compliant_count
            non_compliant += result.non_compliant_count
            partial += result.partial_count
        score = (compliant / total * 100) if total > 0 else 0
        console.print(f"\n[bold cyan]{fw.value}[/bold cyan]")
        console.print(f"  Score: {score:.0f}%  ({compliant}/{total} rules compliant)")
        console.print(f"  Non-compliant: {non_compliant}  Partial: {partial}")


@app.command()
def assurance(
    scan_file: Path = typer.Argument(..., help="Path to a scan result JSON file"),
    pack: Optional[str] = typer.Option(None, "--pack", "-p", help="Comma-separated pack ids (default: all)"),
    output: Optional[Path] = typer.Option(None, "--output", "-o", help="Write the full pack report JSON"),
):
    """Evaluate machine-checkable sector assurance packs (CNSA 2.0, PCI DSS 4.0, DORA, HIPAA, FedRAMP)."""
    from .assurance_packs import PACKS, evaluate_all, evaluate_pack
    from .models import AssetFinding

    data = json.loads(scan_file.read_text())
    findings = [AssetFinding(**f) for f in data.get("findings", [])]
    if pack:
        ids = [p.strip() for p in pack.split(",") if p.strip()]
        unknown = [p for p in ids if p not in PACKS]
        if unknown:
            console.print(f"[red]Unknown pack(s): {', '.join(unknown)}. Available: {', '.join(sorted(PACKS))}[/red]")
            raise typer.Exit(1)
        reports = {pid: evaluate_pack(findings, pid) for pid in ids}
    else:
        reports = evaluate_all(findings)

    table = Table(title="Sector assurance packs")
    for column in ("Pack", "Verdict", "Score", "Pass", "Fail", "Partial", "Manual", "N/A"):
        table.add_column(column)
    for report in reports.values():
        colour = "green" if report.verdict == "READY" else ("yellow" if report.verdict == "CONDITIONAL" else "red")
        table.add_row(
            report.pack_id,
            f"[{colour}]{report.verdict}[/{colour}]",
            f"{report.score:.0f}%",
            str(report.passed),
            str(report.failed),
            str(report.partial),
            str(report.manual),
            str(report.not_applicable),
        )
    console.print(table)

    for report in reports.values():
        failures = [c for c in report.controls if c.status.value in ("FAIL", "PARTIAL")]
        for control in failures:
            console.print(f"  [yellow]{report.pack_id}[/yellow] {control.control_id}: {control.evidence}")

    if output:
        output.write_text(json.dumps(
            {pid: report.model_dump(mode="json") for pid, report in reports.items()},
            indent=2,
        ))
        console.print(f"[green]Assurance report written to {output}[/green]")


@app.command()
def agility(
    scan_file: Path = typer.Argument(..., help="Path to a scan result JSON file"),
    output: Optional[Path] = typer.Option(None, "--output", "-o"),
    top: int = typer.Option(10, "--top", help="Weakest assets to show"),
):
    """Score per-asset and estate crypto-agility (how cheaply a primitive can be swapped)."""
    from .agility import score_estate
    from .models import AssetFinding

    data = json.loads(scan_file.read_text())
    findings = [AssetFinding(**f) for f in data.get("findings", [])]
    estate = score_estate(findings, top_n=top)

    console.print(
        f"Estate crypto-agility: [bold]{estate.score}/100[/bold] "
        f"(grade {estate.grade.value}) across {estate.asset_count} assets"
    )
    table = Table(title="Weakest assets")
    for column in ("Asset", "Algorithm", "Score", "Grade", "Primary blocker"):
        table.add_column(column)
    for asset in estate.weakest:
        table.add_row(
            asset.asset,
            asset.algorithm or "-",
            f"{asset.score:.0f}",
            asset.grade.value,
            asset.blockers[0] if asset.blockers else "-",
        )
    console.print(table)

    if estate.highest_leverage:
        console.print("[bold]Highest-leverage investments[/bold]")
        for item in estate.highest_leverage:
            console.print(f"  {item['assets']:>4} assets  {item['lever']}")

    if output:
        output.write_text(json.dumps(estate.model_dump(mode="json"), indent=2))
        console.print(f"[green]Agility report written to {output}[/green]")


@app.command()
def crqc(
    scan_file: Path = typer.Argument(..., help="Path to a scan result JSON file"),
    output: Optional[Path] = typer.Option(None, "--output", "-o"),
    median_arrival_year: float = typer.Option(2032.0, "--median-arrival", help="Median CRQC arrival year"),
    sigma: float = typer.Option(0.35, "--sigma", help="Log-space uncertainty on arrival year"),
    trials: int = typer.Option(10_000, "--trials", help="Monte-Carlo trials"),
    seed: int = typer.Option(42, "--seed"),
    discount_rate: float = typer.Option(0.05, "--discount-rate"),
    asset_value: float = typer.Option(1_000_000.0, "--asset-value", help="Baseline value per asset (scaled by criticality)"),
    data_lifetime: float = typer.Option(10.0, "--data-lifetime", help="Default data lifetime in years"),
):
    """Monte-Carlo harvest-now-decrypt-later exposure in financial terms."""
    from .crqc import assess
    from .models import AssetFinding

    data = json.loads(scan_file.read_text())
    findings = [AssetFinding(**f) for f in data.get("findings", [])]
    report = assess(
        findings,
        median_arrival_year=median_arrival_year,
        sigma=sigma,
        trials=trials,
        seed=seed,
        discount_rate=discount_rate,
        default_asset_value_usd=asset_value,
        default_data_lifetime_years=data_lifetime,
    )

    console.print(
        f"[bold]CRQC exposure[/bold] across {report.asset_count} assets "
        f"(median arrival {median_arrival_year:.0f}, {trials:,} trials)"
    )
    console.print(f"  Expected loss (PV): ${report.expected_loss_usd:,.0f}")
    console.print(
        f"  P10 ${report.loss_p10_usd:,.0f}  |  P50 ${report.loss_p50_usd:,.0f}  |  "
        f"P90 ${report.loss_p90_usd:,.0f}"
    )
    console.print(f"  Probability of any exposure before expiry: {report.p_any_exposure:.1%}")

    table = Table(title="Top exposed assets")
    for column in ("Asset", "Algorithm", "Value (USD)", "P(exposed)", "Expected loss (USD)"):
        table.add_column(column)
    for asset in report.top_assets:
        table.add_row(
            asset.asset,
            asset.algorithm or "-",
            f"{asset.value_usd:,.0f}",
            f"{asset.p_exposed:.1%}",
            f"{asset.expected_loss_usd:,.0f}",
        )
    console.print(table)

    if output:
        output.write_text(json.dumps(report.model_dump(mode="json"), indent=2))
        console.print(f"[green]CRQC report written to {output}[/green]")


@app.command()
def evidence_verify(
    ledger_path: Path = typer.Argument(..., help="Path to evidence ledger JSON"),
):
    """Verify the integrity of a hash-chained evidence ledger."""
    from .evidence import EvidenceLedger
    ledger = EvidenceLedger.load(str(ledger_path))
    valid = ledger.verify_chain()
    if valid:
        console.print(f"[bold green]LEDGER VALID[/bold green] -- {len(ledger.entries)} entries")
    else:
        console.print("[bold red]LEDGER INVALID[/bold red] -- hash chain verification failed")
        raise typer.Exit(1)


@pqc_app.command("list")
def pqc_list():
    """Show the standards table and which rows this machine can execute."""
    from .pqc import list_algorithms

    table = Table(title="Post-quantum algorithms (FIPS 203 / 204 / 205)")
    for column in ("Algorithm", "Standard", "Level", "Public key", "Ciphertext/sig", "Runnable"):
        table.add_column(column, justify="right" if column not in ("Algorithm", "Standard") else "left")
    for row in list_algorithms():
        table.add_row(
            row["name"],
            row["standard"],
            str(row["security_level"]),
            f'{row["public_key_bytes"]:,} B',
            f'{row["artifact_bytes"]:,} B',
            "[green]yes[/green]" if row["available"] else "[yellow]no backend[/yellow]",
        )
    console.print(table)


def _render_measurements(rows: list[dict], title: str) -> None:
    table = Table(title=title)
    for column in ("Algorithm", "Standard", "Keygen ms", "Sign / encaps ms", "Verify ms",
                   "Signature / ciphertext", "Checks"):
        table.add_column(
            column,
            justify="right" if "ms" in column or "Signature" in column else "left",
            no_wrap=column in ("Checks", "Signature / ciphertext"),
        )
    for row in rows:
        checks = []
        if row["roundtrip_ok"]:
            checks.append("roundtrip")
        else:
            checks.append("[red]roundtrip FAILED[/red]")
        if row["tamper_rejected"]:
            checks.append("tamper")
        else:
            checks.append("[red]tamper ACCEPTED[/red]")
        if row["wrong_key_rejected"]:
            checks.append("wrong-key")
        else:
            checks.append("[red]wrong-key ACCEPTED[/red]")
        if row["spec_conformant"] is True:
            checks.append("FIPS sizes")
        elif row["spec_conformant"] is False:
            checks.append("[red]size mismatch[/red]")
        table.add_row(
            row["algorithm"],
            row["standard"],
            f'{row["keygen_ms"]:.2f}',
            f'{row["operate_ms"]:.2f}',
            f'{row["verify_ms"]:.2f}',
            f'{row["artifact_bytes"]:,} B',
            " ".join(checks),
        )
    console.print(table)


@pqc_app.command("bench")
def pqc_bench(
    algorithm: str = typer.Argument(..., help="e.g. ML-KEM-768, ML-DSA-65, SLH-DSA-SHA2-128s"),
    iterations: int = typer.Option(20, "--iterations", "-n", help="Samples per operation"),
    output: Optional[Path] = typer.Option(None, "--output", "-o"),
):
    """Measure one algorithm: real keygen/sign/verify, sizes, forgery rejection."""
    from .pqc import BackendUnavailable, benchmark_algorithm

    try:
        measurement = benchmark_algorithm(algorithm, iterations)
    except BackendUnavailable as exc:
        console.print(f"[bold red]No post-quantum backend[/bold red] -- {exc}")
        raise typer.Exit(2)
    _render_measurements([measurement.to_dict()], f"{algorithm} ({measurement.standard})")
    if output:
        output.write_text(json.dumps(measurement.to_dict(), indent=2))
        console.print(f"[green]Measurement written to {output}[/green]")


@pqc_app.command("demo")
def pqc_demo(
    algorithm: Optional[str] = typer.Option(
        None, "--algorithm", "-a", help="Comma-separated; defaults to the recommended set"
    ),
    iterations: int = typer.Option(20, "--iterations", "-n"),
    output: Path = typer.Option(Path("pqc-transition.json"), "--output", "-o"),
    no_classical: bool = typer.Option(False, "--no-classical", help="Skip the RSA/ECDSA baseline"),
):
    """Execute a classical-to-post-quantum transition and record the evidence."""
    from .pqc import BackendUnavailable, run_transition, verify_record

    chosen = tuple(a.strip() for a in algorithm.split(",") if a.strip()) if algorithm else None
    try:
        record = run_transition(chosen, iterations, include_classical=not no_classical)
    except BackendUnavailable as exc:
        console.print(f"[bold red]No post-quantum backend[/bold red] -- {exc}")
        console.print("Install one with: [bold]pip install 'qtrust-inspector[pqc]'[/bold]")
        raise typer.Exit(2)

    console.print(
        f"[bold]Transition measurement[/bold] via {record.backend['name']} "
        f"{record.backend['version']}"
    )
    if record.classical:
        _render_measurements(record.classical, "Classical baseline (quantum-vulnerable)")
    _render_measurements(record.post_quantum, "Post-quantum candidates")

    summary = record.summary
    comparison = summary.get("signature_comparison")
    if comparison and "multiple" in comparison:
        console.print(
            f"  Signature size: {comparison['classical']['algorithm']} "
            f"{comparison['classical']['signature_bytes']:,} B -> "
            f"{comparison['post_quantum']['algorithm']} "
            f"{comparison['post_quantum']['signature_bytes']:,} B "
            f"({comparison['multiple']}x, +{comparison['delta_bytes']:,} B)"
        )
    kem = summary.get("key_encapsulation")
    if kem:
        console.print(
            f"  Key encapsulation: {kem['algorithm']} ciphertext {kem['ciphertext_bytes']:,} B, "
            f"public key {kem['public_key_bytes']:,} B"
        )
    slowest = summary.get("slowest_operation")
    if slowest:
        console.print(f"  Slowest operation: {slowest['algorithm']} at {slowest['ms']:.1f} ms")

    verdict = summary.get("verdict", "")
    style = "bold green" if summary.get("all_conformant") and summary.get("all_reject_forgeries") else "bold red"
    console.print(f"[{style}]{verdict}[/{style}]")
    console.print(f"  Record hash: {record.record_hash}")
    console.print(f"  [dim]{record.scope}[/dim]")

    output.write_text(json.dumps(record.to_dict(), indent=2))
    console.print(f"[green]Transition record written to {output}[/green]")
    check = verify_record(record)
    if not check["valid"]:
        console.print("[bold red]Record failed its own integrity check[/bold red]")
        raise typer.Exit(1)


@pqc_app.command("verify")
def pqc_verify(
    record_path: Path = typer.Argument(..., help="Transition record JSON from `pqc demo`"),
):
    """Re-verify a transition record's integrity without rerunning the measurement."""
    from .pqc import verify_record

    try:
        payload = json.loads(record_path.read_text())
    except (OSError, json.JSONDecodeError) as exc:
        console.print(f"[bold red]Could not read {record_path}[/bold red] -- {exc}")
        raise typer.Exit(2)
    result = verify_record(payload)
    if result["valid"]:
        console.print(
            f"[bold green]RECORD INTACT[/bold green] -- {result['verdict']} "
            f"(backend {result['backend']})"
        )
        console.print(f"  hash {result['computed_hash']}")
    else:
        console.print("[bold red]RECORD TAMPERED[/bold red] -- hash does not match its contents")
        console.print(f"  claimed {result['claimed_hash'] or '(none)'}")
        console.print(f"  computed {result['computed_hash']}")
        raise typer.Exit(1)


@passport_app.command("build")
def passport_build(
    scan_file: Path = typer.Argument(..., help="Scan result or CBOM JSON"),
    project: str = typer.Option(..., "--project", "-p", help="Project name on the passport"),
    issuer: str = typer.Option("did:qtrust:local", "--issuer", help="Issuer DID"),
    output: Path = typer.Option(Path("passport.json"), "--output", "-o"),
    key_file: Optional[Path] = typer.Option(
        None, "--key-file", help="File holding an Ed25519 private key as hex"
    ),
    generate_key: bool = typer.Option(
        False, "--generate-key", help="Create a new signing key and print the public half"
    ),
    migrations: Optional[Path] = typer.Option(
        None, "--migrations", help="JSON list of verified migration records"
    ),
    anchored: bool = typer.Option(
        False, "--anchored", help="CBOM hash is already committed on-chain"
    ),
    ttl_days: int = typer.Option(30, "--ttl-days", help="Days until the passport expires"),
    revocation_url: str = typer.Option("", "--revocation-url"),
):
    """Build a signed Quantum Readiness Passport from a scan or CBOM."""
    from .passport import PassportInputs, build_passport, generate_keypair, passport_summary, to_json

    data = json.loads(scan_file.read_text())
    findings = _load_findings(data)

    records = []
    if migrations:
        records = json.loads(migrations.read_text())
        if not isinstance(records, list):
            console.print("[bold red]--migrations must contain a JSON list[/bold red]")
            raise typer.Exit(2)

    private_key: Optional[str] = None
    public_key: Optional[str] = None
    if generate_key:
        private_key, public_key = generate_keypair()
        key_file = output.with_suffix(".key")
        # Audit G-6: the passport signing key must not be world-readable.
        # Create with 0o600 directly (open-with-mode avoids a window where a
        # default-umask file is readable); on existing files, tighten after.
        fd = os.open(key_file, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            os.write(fd, private_key.encode())
        finally:
            os.close(fd)
        try:
            os.chmod(key_file, 0o600)
        except OSError:
            pass  # non-POSIX filesystems (e.g. Windows) may not support modes
        console.print(f"[yellow]New signing key written to {key_file} (mode 0600) -- keep it private[/yellow]")
    elif key_file:
        private_key = key_file.read_text().strip()
    else:
        console.print(
            "[yellow]Building an UNSIGNED passport. Anyone can edit it; "
            "pass --generate-key or --key-file for a verifiable one.[/yellow]"
        )

    passport = build_passport(
        PassportInputs(
            project=project,
            findings=findings,
            cbom=data,
            issuer_did=issuer,
            verified_migrations=records,
            evidence_anchored=anchored,
            ttl_days=ttl_days,
            revocation_url=revocation_url,
        ),
        private_key_hex=private_key,
    )

    summary = passport_summary(passport)
    readiness = passport["readiness"]
    console.print(f"[bold]{summary['project']}[/bold] -- Quantum Readiness Passport")
    console.print(f"  Score: [bold]{summary['score']}/100[/bold] ({summary['band']})")
    for name, value in readiness["components"].items():
        console.print(f"    {name:<20} {value:>5.1f}  (weight {passport['methodology']['weights'][name]}%)")
    console.print(
        f"  Assets discovered {summary['discovered']} | needs review "
        f"{summary['needs_review']} | migration candidates "
        f"{summary['migration_candidates']} | verified migrations "
        f"{summary['verified_migrations']}"
    )
    if passport["rejected_migration_records"]:
        console.print(
            f"  [yellow]{len(passport['rejected_migration_records'])} migration record(s) "
            "not counted:[/yellow]"
        )
        for reason in passport["rejected_migration_records"]:
            console.print(f"    - {reason}")
    console.print(f"  Expires {summary['expires_at']}")
    console.print(f"  CBOM hash {summary['cbom_hash']}")

    output.write_text(to_json(passport))
    console.print(f"[green]Passport written to {output}[/green]")
    if public_key:
        console.print(f"  Public key (share this, it is the trust anchor): {public_key}")


@passport_app.command("verify")
def passport_verify(
    passport_path: Path = typer.Argument(..., help="Passport JSON"),
    trust_anchor: Optional[str] = typer.Option(
        None, "--trust-anchor", help="Expected issuer public key (hex) to pin the signature"
    ),
):
    """Verify a passport's integrity, signature, expiry and revocation status."""
    from .passport import from_json, verify_passport

    try:
        passport = from_json(passport_path.read_text())
    except (OSError, ValueError) as exc:
        console.print(f"[bold red]Could not read passport[/bold red] -- {exc}")
        raise typer.Exit(2)

    result = verify_passport(passport, trust_anchor_public_key=trust_anchor)

    if result["valid"]:
        console.print(
            f"[bold green]PASSPORT VALID[/bold green] -- {result['score']}/100 "
            f"({result['band']})"
        )
    else:
        console.print("[bold red]PASSPORT INVALID[/bold red]")
    console.print(f"  integrity   {'ok' if result['integrity_ok'] else 'FAILED'}")
    console.print(f"  signature   {'ok' if result['signature_valid'] else 'FAILED'}")
    if result["signature_trusted"] is not None:
        console.print(
            f"  trust anchor {'matches' if result['signature_trusted'] else 'MISMATCH'}"
        )
    else:
        console.print("  trust anchor not pinned -- signature proves integrity, not identity")
    console.print(f"  expired     {'yes' if result['expired'] else 'no'}")
    console.print(f"  revoked     {'yes' if result['revoked'] else 'no'}")
    for reason in result["reasons"]:
        console.print(f"  [yellow]- {reason}[/yellow]")

    if not result["valid"]:
        raise typer.Exit(1)


def _load_findings(data: dict) -> list:
    """Accept either a scan result (``findings``) or a CBOM (``assets``)."""
    from .passport import PassportError, findings_from_cbom

    try:
        return findings_from_cbom(data)
    except PassportError as exc:
        raise typer.BadParameter(str(exc)) from exc


@app.command()
def explain(
    scan_file: Path = typer.Argument(..., help="Scan result or CBOM JSON"),
    project: str = typer.Option("", "--project", "-p"),
    provider: str = typer.Option(
        "auto", "--provider", help="auto | deterministic | llm"
    ),
    include_hosts: bool = typer.Option(
        False, "--include-hosts", help="Send hostnames to the model instead of redacting them"
    ),
    show_prompt: bool = typer.Option(
        False, "--show-prompt", help="Print exactly what would be sent, then stop"
    ),
    output: Optional[Path] = typer.Option(None, "--output", "-o"),
):
    """Generate a migration brief from a scan, with or without an LLM."""
    from .explain import build_prompt, explain as explain_findings

    data = json.loads(scan_file.read_text())
    findings = _load_findings(data)

    from .risk_engine import calculate_migration_priority, calculate_risk_score

    rows = []
    for finding in findings:
        risk = calculate_risk_score(finding)
        rows.append(
            {
                "asset": finding.location,
                "asset_type": finding.asset_type,
                "algorithm": finding.algorithm or "unknown",
                "key_size": finding.key_size,
                "vulnerability": risk.quantum_vulnerability.value,
                "risk_score": round(risk.overall_risk_score, 1),
                "migration_priority": round(calculate_migration_priority(finding, risk_score=risk), 1),
                "recommended_replacement": risk.recommended_replacement,
            }
        )

    if show_prompt:
        system, user = build_prompt(rows, project, include_hosts=include_hosts)
        console.print("[bold]System message[/bold]")
        console.print(system)
        console.print("\n[bold]User message[/bold]")
        console.print(user)
        console.print(
            "\n[dim]This is the complete payload. No source code, file paths or "
            "CBOM contents are included.[/dim]"
        )
        return

    result = explain_findings(rows, project, provider=provider, include_hosts=include_hosts)
    console.print(result.text)
    console.print(f"\n[dim]source: {result.source} | findings: {result.findings_used}[/dim]")
    if result.degraded_reason:
        console.print(f"[yellow]note: {result.degraded_reason}[/yellow]")

    if output:
        output.write_text(json.dumps(result.to_dict(), indent=2))
        console.print(f"[green]Explanation written to {output}[/green]")


@app.command()
def export(
    scan_file: Path = typer.Argument(..., help="Path to a scan result JSON file"),
    cyclonedx: Optional[Path] = typer.Option(None, "--cyclonedx", help="CycloneDX 1.7 output"),
    sarif_out: Optional[Path] = typer.Option(None, "--sarif", help="SARIF 2.1 output"),
    evidence_out: Optional[Path] = typer.Option(None, "--evidence", help="Evidence ledger output"),
    roadmap_out: Optional[Path] = typer.Option(None, "--roadmap", help="Migration roadmap"),
    daily_rate: float = typer.Option(1500.0, "--daily-rate"),
):
    """Export scan results in various formats."""
    from .models import ScanResult as SR
    data = json.loads(scan_file.read_text())
    result = SR(**data)
    if cyclonedx:
        from .cyclonedx import generate_cyclonedx, save_cyclonedx
        cdx = generate_cyclonedx(result)
        save_cyclonedx(cdx, str(cyclonedx))
        console.print(f"[green]CycloneDX 1.7 saved to {cyclonedx}[/green]")
    if sarif_out:
        from .sarif import generate_sarif, save_sarif
        sarif = generate_sarif([result])
        save_sarif(sarif, str(sarif_out))
        console.print(f"[green]SARIF 2.1 saved to {sarif_out}[/green]")
    if evidence_out:
        _write_evidence(result, evidence_out)
    if roadmap_out:
        _write_roadmap(result, roadmap_out, daily_rate)


@app.command()
def register_cbom(
    cbom_path: Path = typer.Argument(..., help="Path to a CBOM JSON file"),
    metadata_uri: str = typer.Option("", "--metadata-uri", "-m"),
):
    """Register a CBOM JSON file on-chain. Returns the asset ID."""
    if not cbom_path.exists():
        console.print(f"[red]File not found: {cbom_path}[/red]")
        raise typer.Exit(1)
    cbom_dict = json.loads(cbom_path.read_text())
    if SDK_AVAILABLE:
        try:
            cbom = CBOM.model_validate(cbom_dict)
        except Exception as e:
            console.print(f"[red]Invalid CBOM: {e}[/red]")
            raise typer.Exit(1)
        client = _get_client()
        asset_id = client.register_cbom_hash(client.hash_cbom(cbom), metadata_uri)
        console.print("\n[bold green]CBOM registered[/bold green]")
        console.print(f"  asset_id : {asset_id}")
        return asset_id
    client = _get_client()
    cbom_hash = client.hash_string(cbom_path.read_text())
    asset_id = client.register_cbom_hash(cbom_hash, metadata_uri)
    console.print(f"\n[bold green]CBOM registered[/bold green]  asset_id: {asset_id}")
    return asset_id


@app.command()
def attest_product(
    product_id: str = typer.Argument(...),
    version: str = typer.Argument(...),
    algorithm: str = typer.Argument(...),
    supported: bool = typer.Option(True, "--supported/--not-supported"),
    evidence_uri: str = typer.Option("", "--evidence-uri", "-e"),
):
    """Post a vendor PQC attestation on-chain."""
    client = _get_client()
    attestation_id = client.attest_product(product_id, version, algorithm, supported, evidence_uri)
    console.print(f"\n[bold green]Attestation posted[/bold green]  id: {attestation_id}")
    return attestation_id


@app.command()
def verify(asset_id: str = typer.Argument(...)):
    """Verify an on-chain CBOM registration."""
    client = _get_client()
    exists, active, org_did = client.verify_asset(asset_id)
    if not exists:
        console.print(f"[red]Asset not found: {asset_id}[/red]")
        raise typer.Exit(1)
    record = client.get_asset(asset_id)
    status = "VALID" if active else "REVOKED"
    console.print(f"\n[bold green]{status}[/bold green] -- asset {asset_id}")
    console.print(f"  org_did : {org_did}")
    console.print(f"  cbom_hash: {record.cbom_hash}")


@app.command()
def retire(asset_id: str = typer.Argument(...)):
    """Retire a CBOM registration."""
    client = _get_client()
    tx_hash = client.retire_asset(asset_id)
    console.print(f"[bold green]Asset retired[/bold green] tx={tx_hash}")


@app.command("pcap-scan")
def pcap_scan(
    path: Path = typer.Argument(..., help="Path to PCAP file, Zeek ssl.log or Suricata EVE JSON"),
    output: Optional[Path] = typer.Option(None, "--output", "-o"),
    deep: bool = typer.Option(False, "--deep", help="Deep analysis with ML-KEM/SLH-DSA detection"),
    top_n: int = typer.Option(10, "--top", help="Top N flows to display"),
    fmt: str = typer.Option("auto", "--format", "-f", help="Input format: auto|pcap|zeek|suricata"),
):
    """Analyze capture/log files for Harvest-Now-Decrypt-Later exposure scoring."""
    from .pcap_scanner import analyze_pcap
    if fmt not in ("auto", "pcap", "zeek", "suricata"):
        console.print(f"[red]Unknown format '{fmt}' (expected auto|pcap|zeek|suricata)[/red]")
        raise typer.Exit(1)
    with Progress(SpinnerColumn(), TextColumn("[progress.description]{task.description}"), transient=True) as progress:
        progress.add_task(description=f"Analyzing {path}...", total=None)
        result = analyze_pcap(str(path), deep_scan=deep, top_n=top_n, fmt=fmt)
    console.print(f"\n[bold cyan]PCAP Analysis ({result.get('format', 'pcap')}): {result['summary'].get('total_flows', 0)} flows[/bold cyan]")
    console.print(f"  High-risk: {result['summary'].get('high_risk_flows', 0)}")
    console.print(f"  HNDL Score: {result['summary'].get('average_hndl_score', 0.0):.1f}/100")
    if output:
        output.write_text(json.dumps(result, indent=2))
        console.print(f"[green]Saved to {output}[/green]")


@app.command()
def auto_remediate(
    algorithm: str = typer.Argument(..., help="Vulnerable algorithm to remediate"),
    language: str = typer.Option("python", "--language", "-l"),
    file_path: Optional[Path] = typer.Option(None, "--file", "-f"),
    output: Optional[Path] = typer.Option(None, "--output", "-o"),
):
    """Generate PQC migration code snippets for vulnerable algorithms.

    This command only SUGGESTS replacements; it never modifies files. The
    former --patch/--dry-run/--backup options were removed (audit finding:
    dead CLI surface) - they were accepted and documented but never
    referenced, so users could believe patches had been applied when nothing
    was written. Automated source rewriting remains out of scope by design.
    """
    from .remediation import generate_remediations
    ext_map = {"python": ".py", "javascript": ".js", "go": ".go", "java": ".java", "rust": ".rs", "c": ".c", "csharp": ".cs", "php": ".php", "swift": ".swift", "ruby": ".rb", "kotlin": ".kt"}
    ext = ext_map.get(language, ".py")
    findings = [{"algorithm": algorithm, "file_path": f"crypto_ref{ext}", "language": language}]
    results = generate_remediations(findings)
    console.print(f"\n[bold cyan]Remediation Results ({len(results)} matches):[/bold cyan]")
    for r in results:
        console.print(f"  Algorithm: {r.algorithm}")
        console.print(f"  Replacement: {r.replacement_algorithm}")
        console.print(f"  NIST: {r.nist_standard}")
        console.print(f"  Explanation: {r.explanation}")
        if r.original_code:
            console.print("\n[bold yellow]Before:[/bold yellow]")
            console.print(r.original_code)
            console.print("\n[bold green]After:[/bold green]")
            console.print(r.remediated_code)
    if not results:
        console.print(f"  No remediation patterns found for '{algorithm}'")
    if output:
        import json as _json
        output_data = [{"algorithm": r.algorithm, "replacement": r.replacement_algorithm, "nist": r.nist_standard, "explanation": r.explanation, "diff": r.diff} for r in results]
        output.write_text(_json.dumps(output_data, indent=2))
        console.print(f"\n[green]Saved to {output}[/green]")


@app.command()
def conformance(
    algorithm: str = typer.Argument(..., help="PQC algorithm: ML-KEM, ML-DSA, SLH-DSA"),
    level: Optional[str] = typer.Option(None, "--level", help="Security level (512/768/1024 for ML-KEM)"),
    test_vectors: Optional[Path] = typer.Option(None, "--test-vectors", help="Path to NIST test vectors"),
    output: Optional[Path] = typer.Option(None, "--output", "-o"),
):
    """Parameter-set validation: verify declared FIPS 203/204/205 parameter sizes and security levels.

    Executes deterministic spec-table comparisons only; implementation-level
    known-answer testing (ACVP) is reported as skipped.
    """
    from .conformance import run_conformance_tests
    with Progress(SpinnerColumn(), TextColumn("[progress.description]{task.description}"), transient=True) as progress:
        progress.add_task(description=f"Validating parameter sets for {algorithm}...", total=None)
        result = run_conformance_tests(algorithm, level, str(test_vectors) if test_vectors else None)
    console.print(f"\n[bold cyan]Parameter-set validation: {result.algorithm.value}[/bold cyan]")
    console.print(f"  Score: {result.conformance_score:.0f}%")
    console.print(f"  Checks: {result.passed} passed, {result.failed} failed, {result.skipped} skipped")
    console.print(f"  Parameter set valid: {'YES' if result.parameter_set_valid else 'NO'}")
    for test in result.tests:
        status_color = "green" if test.status.value == "PASS" else "red" if test.status.value == "FAIL" else "yellow"
        console.print(f"  [{status_color}]{test.status.value}[/{status_color}] {test.name}")
    if output:
        output.write_text(json.dumps(result.to_dict(), indent=2))
        console.print(f"[green]Saved to {output}[/green]")


@app.command()
def k8s_policy(
    engine: str = typer.Option("kyverno", "--engine", "-e", help="Policy engine: kyverno, gatekeeper, all"),
    output: Optional[Path] = typer.Option(None, "--output", "-o"),
):
    """Generate Kubernetes PQC enforcement policies."""
    from .k8s_policy import generate_kyverno_policies, generate_gatekeeper_policies, generate_policy_summary, format_policies_yaml
    if engine == "all":
        policies = generate_kyverno_policies() + generate_gatekeeper_policies()
    elif engine == "kyverno":
        policies = generate_kyverno_policies()
    else:
        policies = generate_gatekeeper_policies()
    summary = generate_policy_summary(policies)
    console.print(f"\n[bold cyan]Generated {summary['total_policies']} PQC policies[/bold cyan]")
    for eng, stats in summary["engines"].items():
        console.print(f"  {eng}: {stats['count']} policies (enforce={stats.get('enforce', 0)}, audit={stats.get('audit', 0)}, warn={stats.get('warn', 0)})")
    console.print(f"  Protected resources: {', '.join(summary['protected_resources'])}")
    if output:
        yaml_content = format_policies_yaml(policies, engine if engine != "all" else None)
        output.write_text(yaml_content)
        console.print(f"[green]Saved to {output}[/green]")


@app.command()
def deep_probe(
    host: str = typer.Argument(..., help="Target hostname"),
    port: int = typer.Option(443, "--port", "-p"),
    output: Optional[Path] = typer.Option(None, "--output", "-o"),
    groups: bool = typer.Option(True, "--groups/--no-groups", help="Enumerate TLS groups"),
    sigalgs: bool = typer.Option(True, "--sigalgs/--no-sigalgs", help="Enumerate signature algorithms"),
    preference: bool = typer.Option(True, "--preference/--no-preference", help="Detect server cipher preference"),
):
    """Deep TLS endpoint probing with PQC codepoint detection."""
    from .tls_probe import probe_tls_endpoint
    with Progress(SpinnerColumn(), TextColumn("[progress.description]{task.description}"), transient=True) as progress:
        progress.add_task(description=f"Probing {host}:{port}...", total=None)
        result = probe_tls_endpoint(host, port, enumerate_groups=groups, enumerate_sigalgs=sigalgs, detect_server_preference=preference)
    console.print(f"\n[bold cyan]TLS Probe: {host}:{port}[/bold cyan]")
    console.print(f"  TLS Version: {result.get('tls_version', 'unknown')}")
    console.print(f"  Cipher Suite: {result.get('cipher_suite', 'unknown')}")
    console.print(f"  Risk Level: {result.get('risk_level', 'unknown')}")
    console.print(f"  PQC KEM Detected: {result.get('pqc_kem_detected', False)}")
    console.print(f"  PQC Hybrid Detected: {result.get('pqc_hybrid_detected', False)}")
    if result.get("recommendations"):
        console.print("\n[bold yellow]Recommendations:[/bold yellow]")
        for rec in result["recommendations"]:
            console.print(f"  - {rec}")
    if output:
        output.write_text(json.dumps(result, indent=2))
        console.print(f"[green]Saved to {output}[/green]")


@app.command("scan-source")
def scan_source(
    path: Path = typer.Argument(..., help="Directory containing source code"),
    language: str = typer.Option(None, "--language", "-l", help="Filter by language (e.g. python, javascript, go)"),
    output: Optional[Path] = typer.Option(None, "--output", "-o"),
    fmt: str = typer.Option("json", "--format", "-f", help="Output format: json|sarif"),
    cyclonedx_out: Optional[Path] = typer.Option(None, "--cyclonedx", help="CycloneDX 1.7 CBOM output"),
    risk: bool = typer.Option(False, "--risk/--no-risk"),
    compliance: Optional[str] = typer.Option(None, "--compliance", "-c"),
    ci_gate: Optional[str] = typer.Option(
        None,
        "--ci-gate",
        help="Fail with exit code 1 when a finding meets or exceeds this criticality (critical|high|medium).",
    ),
):
    """Scan a source tree for cryptographic API usage (PQC readiness).

    Emits SARIF for CI code-scanning with --format sarif.
    """
    from .source_scanner import scan_source_directory

    findings = scan_source_directory(str(path))
    if language:
        findings = [f for f in findings if f.metadata.get("language") == language]

    # Filesystem-relative target: SARIF artifact URIs must resolve against
    # the checkout root for GitHub code-scanning ingestion.
    result = ScanResult(target=str(path), findings=[])
    result.findings.extend(findings)

    if fmt == "sarif":
        if not output:
            console.print("[red]--format sarif requires --output[/red]")
            raise typer.Exit(1)
        from .sarif import generate_sarif, save_sarif
        save_sarif(generate_sarif([result]), str(output))
        console.print(f"[green]SARIF saved to {output} ({len(findings)} findings)[/green]")
    else:
        _display(result)
    _apply_outputs(result, output if fmt != "sarif" else None, risk, compliance, cyclonedx_out, None, False)

    if ci_gate:
        _run_ci_gate(result, ci_gate)


def _run_ci_gate(result: ScanResult, threshold: str):
    """Exit 1 when any finding meets or exceeds the criticality threshold.

    Order is lowest-to-highest so `--ci-gate high` fails on both high and
    critical findings. The gate never blocks on unknown criticality values.
    """
    order = ["critical", "high", "medium"]
    if threshold not in order:
        console.print(f"[red]--ci-gate must be one of: {', '.join(order)}[/red]")
        raise typer.Exit(2)
    min_index = order.index(threshold)
    blocking = [
        f for f in result.findings
        if f.criticality in order[: min_index + 1]
    ]
    if blocking:
        console.print(f"[red]CI gate failed: {len(blocking)} finding(s) at or above '{threshold}'[/red]")
        for f in blocking[:20]:
            console.print(f"  [{f.criticality.upper()}] {f.location}: {f.algorithm or f.asset_type}")
        raise typer.Exit(1)
    console.print(f"[green]CI gate passed: no findings at or above '{threshold}'[/green]")


@mcp_app.command("start")
def mcp_start():
    """Start the MCP server for AI coding agents (Claude, Copilot, Cursor)."""
    from .mcp_server import run_mcp_server
    console.print("[bold cyan]Starting Q-Trust MCP Server...[/bold cyan]")
    run_mcp_server()


def _is_cidr(target: str) -> bool:
    """Return whether ``target`` is a valid IPv4 or IPv6 CIDR."""
    try:
        ipaddress.ip_network(target, strict=False)
    except ValueError:
        return False
    return "/" in target


def _looks_like_path(target: str) -> bool:
    """Cross-platform "path-shaped" detection.

    True for POSIX paths (``/``), Windows paths (``\\``), or a Windows drive
    letter (``C:\\...`` / ``C:/...``). Used to decide whether a target is
    intended as a filesystem path — so a mistyped or missing path fails loudly
    (exit 2) — versus a bare hostname handed to the network scanner.

    Detecting only ``/`` silently mis-routed Windows paths: a missing
    ``C:\\...`` target has no forward slash, so it fell through to
    ``scan_host`` and crashed inside TLS setup with an opaque IDNA error
    instead of reporting "path does not exist".
    """
    if "/" in target or "\\" in target:
        return True
    # Windows drive letter, e.g. "C:" or "C:\foo" (no separator required).
    return len(target) >= 2 and target[1] == ":" and target[0].isalpha()


def _merge_results(results: list[ScanResult]) -> ScanResult:
    if not results:
        return ScanResult(target="empty")
    merged = ScanResult(
        target=results[0].target,
        findings=[],
    )
    for r in results:
        merged.findings.extend(r.findings)
    return merged


def _display(result: ScanResult):
    console.print(f"\n[bold cyan]Scan result: {result.target}[/bold cyan]")
    console.print(f"  Findings: {result.finding_count}")
    console.print(f"  By algorithm: {result.by_algorithm}")
    console.print(f"  By type: {result.by_type}")
    if result.findings:
        table = Table(title=f"Findings for {result.target}")
        table.add_column("Type", style="cyan")
        table.add_column("Algorithm", style="yellow")
        table.add_column("Location", style="green")
        table.add_column("Vendor", style="magenta")
        table.add_column("Criticality", style="red")
        for f in result.findings:
            table.add_row(f.asset_type, f.algorithm or "-", f.location, f.vendor or "-", f.criticality)
        console.print(table)


def _apply_outputs(result, output, risk, compliance, cyclonedx, sarif_out, register):
    if output:
        output.write_text(result.model_dump_json(indent=2))
        console.print(f"\n[green]Saved to {output}[/green]")
    if risk:
        from .risk_engine import calculate_risk_score
        console.print("\n[bold cyan]Risk Assessment:[/bold cyan]")
        for f in result.findings:
            rs = calculate_risk_score(f)
            console.print(f"  {f.location}: {rs.risk_level} (quantum={rs.quantum_vulnerability}, score={rs.overall_risk_score:.0f})")
    if compliance:
        from .compliance import ComplianceEngine, ComplianceFramework
        engine = ComplianceEngine()
        fw_map = {
            "nist": ComplianceFramework.NIST_SP_800_131A,
            "cnsa": ComplianceFramework.CNSA_2_0,
            "fips": ComplianceFramework.FIPS_140_3,
            "nis2": ComplianceFramework.EU_NIS2,
            "fisma": ComplianceFramework.FISMA,
            "fedramp": ComplianceFramework.FEDRAMP,
            "cmmc": ComplianceFramework.CMMC,
            "pci": ComplianceFramework.PCI_DSS_4_0,
            "bsi": ComplianceFramework.BSI_TR_02102,
            "ncsc": ComplianceFramework.NCSC_UK,
            "asd": ComplianceFramework.ASD_ISM,
            "dora": ComplianceFramework.DORA,
            "hipaa": ComplianceFramework.HIPAA,
        }
        console.print("\n[bold cyan]Compliance:[/bold cyan]")
        unknown = [f.strip() for f in compliance.split(",") if f.strip() and f.strip() not in fw_map]
        if unknown:
            # Silently ignoring a typo'd framework makes the scan look clean when
            # it simply never ran. Say so instead.
            console.print(
                f"  [yellow]unknown framework(s) ignored: {', '.join(unknown)}[/yellow]"
                f"  [dim](known: {', '.join(sorted(fw_map))})[/dim]"
            )
        for f_name in compliance.split(","):
            fw = fw_map.get(f_name.strip())
            if fw:
                for f in result.findings:
                    cr = engine.evaluate(f, fw)
                    if cr.non_compliant_count > 0:
                        console.print(f"  {f.location} [{fw.value}]: {cr.non_compliant_count} non-compliant rules (score: {cr.score:.0f}%)")
    if cyclonedx:
        from .cyclonedx import generate_cyclonedx, save_cyclonedx
        cdx = generate_cyclonedx(result)
        save_cyclonedx(cdx, str(cyclonedx))
        console.print(f"\n[green]CycloneDX 1.7 CBOM saved to {cyclonedx}[/green]")
    if sarif_out:
        from .sarif import generate_sarif, save_sarif
        sarif = generate_sarif([result])
        save_sarif(sarif, str(sarif_out))
        console.print(f"\n[green]SARIF 2.1 saved to {sarif_out}[/green]")
    if register:
        _register_onchain(result)


def _write_evidence(result: ScanResult, evidence_path: Path):
    from .evidence import EvidenceLedger
    cbom = result.to_cbom()
    batch_id = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    ledger = EvidenceLedger(batch_id)
    risk_summary = {}
    for f in result.findings:
        from .risk_engine import calculate_risk_score
        rs = calculate_risk_score(f)
        risk_summary[f.location] = rs.risk_level
    ledger.append(
        cbom,
        metadata={
            "scan_target": result.target,
            "findings_count": result.finding_count,
            "risk_summary": risk_summary,
        },
    )
    ledger.save(str(evidence_path))
    console.print(f"\n[green]Evidence ledger saved to {evidence_path}[/green]")


def _write_roadmap(result: ScanResult, roadmap_path: Path, daily_rate: float):
    from .roadmap import generate_roadmap
    roadmap = generate_roadmap(
        [f.model_dump() for f in result.findings],
        daily_rate_usd=daily_rate,
    )
    # generate_roadmap returns a plain dict (audit I-01) — access keys, not
    # attributes.
    roadmap_path.write_text(json.dumps(roadmap, indent=2))
    console.print(f"\n[green]Migration roadmap saved to {roadmap_path}[/green]")
    console.print(f"  Total effort: {roadmap.get('total_effort_days', 0):.1f} days")
    console.print(f"  Estimated cost: ${roadmap.get('total_cost_usd', 0):,.0f}")
    console.print(f"  Timeline: {roadmap.get('timeline_months', 0):.1f} months")


def _register_onchain(scan_result: ScanResult):
    cbom_dict = scan_result.to_cbom()
    if SDK_AVAILABLE:
        client = _get_client()
        asset_id = client.register_cbom_hash(
            client.hash_string(json.dumps(cbom_dict, sort_keys=True))
        )
        console.print(f"\n[bold green]CBOM registered on-chain[/bold green]  asset_id: {asset_id}")
        return asset_id
    console.print("[yellow]qtrust-sdk not installed -- skipping on-chain registration[/yellow]")
    return None


if __name__ == "__main__":
    app()
