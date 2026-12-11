#!/usr/bin/env python3
"""Build the DeFy'27 pitch deck.

Dark editorial deck, 1280x720. The visual language deliberately matches
``hackathon/demo/out/evidence.html`` so the deck and the live demo read as one
product rather than two artifacts.

Usage:
    python build_deck.py            # writes Q-Trust-DeFy27-Pitch.pptx
"""
from __future__ import annotations

from pathlib import Path

from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.text import MSO_ANCHOR, PP_ALIGN
from pptx.util import Emu, Inches, Pt

OUT = Path(__file__).resolve().parent / "Q-Trust-DeFy27-Pitch.pptx"

# ---------------------------------------------------------------- palette
BG = RGBColor(0x07, 0x0A, 0x10)
PANEL = RGBColor(0x0D, 0x12, 0x19)
LINE = RGBColor(0x1E, 0x28, 0x36)
FG = RGBColor(0xE8, 0xEE, 0xF7)
DIM = RGBColor(0x8C, 0x9E, 0xB6)
ACCENT = RGBColor(0x22, 0xD3, 0xEE)
OK = RGBColor(0x22, 0xC5, 0x5E)
WARN = RGBColor(0xF9, 0x73, 0x16)
BAD = RGBColor(0xEF, 0x44, 0x44)
VIOLET = RGBColor(0x8B, 0x5C, 0xF6)

SANS = "Segoe UI"
MONO = "Consolas"

W, H = Inches(13.333), Inches(7.5)
M = Inches(0.85)          # left margin
CW = W - 2 * M            # content width


def new_deck() -> Presentation:
    prs = Presentation()
    prs.slide_width = W
    prs.slide_height = H
    return prs


_PAGE = [0]


def blank(prs: Presentation):
    _PAGE[0] += 1
    s = prs.slides.add_slide(prs.slide_layouts[6])
    bg = s.shapes.add_shape(1, 0, 0, W, H)  # rectangle
    bg.fill.solid()
    bg.fill.fore_color.rgb = BG
    bg.line.fill.background()
    bg.shadow.inherit = False
    return s


def text(
    s,
    x,
    y,
    w,
    h,
    body,
    *,
    size=18,
    color=FG,
    bold=False,
    font=SANS,
    align=PP_ALIGN.LEFT,
    anchor=MSO_ANCHOR.TOP,
    line=1.35,
    space_after=0,
    italic=False,
):
    tb = s.shapes.add_textbox(x, y, w, h)
    tf = tb.text_frame
    tf.word_wrap = True
    tf.margin_left = 0
    tf.margin_right = 0
    tf.margin_top = 0
    tf.margin_bottom = 0
    tf.vertical_anchor = anchor
    lines = body.split("\n")
    for i, ln in enumerate(lines):
        p = tf.paragraphs[0] if i == 0 else tf.add_paragraph()
        p.alignment = align
        p.line_spacing = line
        p.space_after = Pt(space_after)
        # inline **bold** segments
        parts = ln.split("**")
        for j, part in enumerate(parts):
            if not part:
                continue
            r = p.add_run()
            r.text = part
            r.font.size = Pt(size)
            r.font.name = font
            r.font.italic = italic
            r.font.bold = bold or (j % 2 == 1)
            r.font.color.rgb = color
    return tb


def eyebrow(s, label, y=None):
    y = y if y is not None else Inches(0.62)
    text(s, M, y, CW, Inches(0.3), label.upper(), size=11, color=ACCENT, font=MONO)


def rule(s, y, color=LINE, x=None, w=None, h=Pt(1)):
    x = x if x is not None else M
    w = w if w is not None else CW
    ln = s.shapes.add_shape(1, x, y, w, h)
    ln.fill.solid()
    ln.fill.fore_color.rgb = color
    ln.line.fill.background()
    ln.shadow.inherit = False
    return ln


def panel(s, x, y, w, h, fill=PANEL, border=LINE, radius=None):
    sh = s.shapes.add_shape(5 if radius else 1, x, y, w, h)  # 5 = rounded rect
    sh.fill.solid()
    sh.fill.fore_color.rgb = fill
    if border is None:
        sh.line.fill.background()
    else:
        sh.line.color.rgb = border
        sh.line.width = Pt(0.75)
    sh.shadow.inherit = False
    if radius and sh.adjustments:
        sh.adjustments[0] = radius
    return sh


def footer(s, n, label=""):
    rule(s, H - Inches(0.72))
    text(
        s,
        M,
        H - Inches(0.58),
        Inches(6),
        Inches(0.28),
        "Q-TRUST  ·  DeFy'27  ·  Public Goods",
        size=9,
        color=DIM,
        font=MONO,
    )
    text(
        s,
        W - M - Inches(1.2),
        H - Inches(0.58),
        Inches(1.2),
        Inches(0.28),
        f"{_PAGE[0]:02d}" + (f"  {label}" if label else ""),
        size=9,
        color=DIM,
        font=MONO,
        align=PP_ALIGN.RIGHT,
    )


def headline(s, body, y=None, size=40, w=None, color=FG):
    y = y if y is not None else Inches(1.05)
    text(s, M, y, w or CW, Inches(1.6), body, size=size, bold=True, color=color, line=1.12)


# ---------------------------------------------------------------- slides
def s01_title(prs):
    s = blank(prs)
    # accent bloom
    bloom = s.shapes.add_shape(9, W - Inches(4.6), -Inches(1.9), Inches(6.4), Inches(6.4))
    bloom.fill.solid()
    bloom.fill.fore_color.rgb = RGBColor(0x0A, 0x2A, 0x33)
    bloom.line.fill.background()
    bloom.shadow.inherit = False

    eyebrow(s, "DeFy'27  ·  VIT Chennai  ·  Track 02 Public Goods", Inches(1.5))
    text(s, M, Inches(2.05), Inches(9.6), Inches(1.4), "Q-Trust", size=92, bold=True, color=FG, line=0.95)
    text(
        s,
        M,
        Inches(3.45),
        Inches(9.4),
        Inches(1.0),
        "Certificate Transparency for the\npost-quantum transition",
        size=30,
        color=ACCENT,
        line=1.25,
    )
    rule(s, Inches(5.05), color=LINE, w=Inches(5.2))
    text(
        s,
        M,
        Inches(5.3),
        Inches(9.6),
        Inches(0.9),
        "Discover the cryptography you forgot you had.\nProve you fixed it.",
        size=19,
        color=DIM,
        line=1.45,
    )
    text(
        s,
        M,
        H - Inches(0.95),
        Inches(9),
        Inches(0.3),
        "github.com/humoge7502/q-trust   ·   q-trust-nu.vercel.app",
        size=11,
        color=DIM,
        font=MONO,
    )


def s02_clock(prs):
    s = blank(prs)
    eyebrow(s, "01  ·  The threat")
    headline(s, "The deadline is set by regulators,\nnot by attackers.", Inches(1.0), size=36)

    rows = [
        ("2030 – 2035", "NIST IR 8547 disallows RSA and ECC signatures on US federal systems", BAD),
        ("JAN 2027", "CNSA 2.0 binds national-security acquisitions — next month", WARN),
        ("TODAY", "Harvest-now-decrypt-later: your traffic is already being stored", ACCENT),
    ]
    y = Inches(3.05)
    for stamp, copy, col in rows:
        panel(s, M, y, CW, Inches(0.92))
        bar = s.shapes.add_shape(1, M, y, Inches(0.055), Inches(0.92))
        bar.fill.solid()
        bar.fill.fore_color.rgb = col
        bar.line.fill.background()
        bar.shadow.inherit = False
        text(s, M + Inches(0.34), y + Inches(0.27), Inches(2.0), Inches(0.4), stamp, size=15, bold=True, color=col, font=MONO)
        text(s, M + Inches(2.45), y + Inches(0.26), CW - Inches(2.9), Inches(0.5), copy, size=15, color=FG, line=1.25)
        y += Inches(1.06)

    text(
        s,
        M,
        Inches(6.35),
        CW,
        Inches(0.5),
        "The effective deadline for long-lived secrets is already past.",
        size=16,
        color=WARN,
        italic=True,
    )
    footer(s, 2)


def s03_gap(prs):
    s = blank(prs)
    eyebrow(s, "02  ·  The real bottleneck")
    headline(s, "The hard part isn't crypto.\nIt's evidence.", Inches(1.0), size=36)

    # three parties, none trusting the other two
    y = Inches(3.0)
    boxes = [("VENDOR", "claims readiness", M), ("AUDITOR", "certifies it", M + Inches(4.05)), ("CUSTOMER", "relies on it", M + Inches(8.1))]
    for label, sub, x in boxes:
        panel(s, x, y, Inches(3.6), Inches(1.15))
        text(s, x + Inches(0.3), y + Inches(0.24), Inches(3.0), Inches(0.3), label, size=13, bold=True, color=ACCENT, font=MONO)
        text(s, x + Inches(0.3), y + Inches(0.58), Inches(3.0), Inches(0.4), sub, size=14, color=DIM)

    text(
        s,
        M,
        Inches(4.42),
        CW,
        Inches(0.4),
        "— — —  none of the three trusts the other two  — — —",
        size=12,
        color=DIM,
        font=MONO,
        align=PP_ALIGN.CENTER,
    )

    panel(s, M, Inches(5.0), CW, Inches(1.18), fill=RGBColor(0x14, 0x0A, 0x0A), border=RGBColor(0x4A, 0x1D, 0x1D))
    text(
        s,
        M + Inches(0.35),
        Inches(5.22),
        CW - Inches(0.7),
        Inches(0.8),
        "So the market runs on PDFs — and **a PDF cannot be verified by the person receiving it.**",
        size=17,
        color=FG,
        line=1.3,
    )
    footer(s, 3)


def s04_demo(prs):
    s = blank(prs)
    eyebrow(s, "03  ·  Live demo")
    headline(s, "One command. No network.", Inches(1.0), size=36)

    panel(s, M, Inches(2.55), CW, Inches(3.55), fill=RGBColor(0x05, 0x08, 0x0C))
    lines = [
        ("$ python run_demo.py", ACCENT, True),
        ("", FG, False),
        ("① DISCOVER   20 assets · 8 certs · 8 private keys · 4 source", FG, False),
        ("② SCORE      all asymmetric is quantum-broken", FG, False),
        ("             → so we rank by migration priority", WARN, False),
        ("③ COMPLY     NIST 800-131A 61.5%     CNSA 2.0 0.0%", FG, False),
        ("④ PLAN       5 assets/6d · 13/17d · 2/5d · $33,600", FG, False),
        ("⑤ ATTEST     21 leaves → 1 Merkle root → 1 Ed25519 signature", FG, False),
        ("⑥ VERIFY     structure ✓ digest ✓ merkle ✓ signature ✓", OK, False),
        ("⑦ TAMPER     one field changed → bundle rejected", BAD, False),
    ]
    y = Inches(2.78)
    for ln, col, bold in lines:
        text(s, M + Inches(0.4), y, CW - Inches(0.8), Inches(0.28), ln, size=13, color=col, font=MONO, bold=bold)
        y += Inches(0.315)

    text(
        s,
        M,
        Inches(6.3),
        CW,
        Inches(0.4),
        "Runs in about four seconds, offline, on the presenting laptop.",
        size=13,
        color=DIM,
        italic=True,
    )
    footer(s, 4)


def s05_how(prs):
    s = blank(prs)
    eyebrow(s, "04  ·  How it works")
    headline(s, "Four stages, six subsystems, all shipped.", Inches(1.0), size=34)

    stages = [
        ("① DISCOVER", "TLS · SSH · source ×15\nmanifests · binaries · configs", ACCENT),
        ("② SCORE", "quantum exposure\n+ migration priority\n13 compliance frameworks", ACCENT),
        ("③ PLAN", "PyTorch Geometric GNN\n+ RL sequencing\ncosted roadmap", VIOLET),
        ("④ ATTEST", "Merkle root · Ed25519\n11 UUPS registries\nBase L2, gasless", OK),
    ]
    x = M
    for label, body, col in stages:
        panel(s, x, Inches(2.5), Inches(2.82), Inches(1.95))
        text(s, x + Inches(0.26), Inches(2.72), Inches(2.3), Inches(0.3), label, size=12, bold=True, color=col, font=MONO)
        text(s, x + Inches(0.26), Inches(3.12), Inches(2.35), Inches(1.2), body, size=12, color=DIM, line=1.5)
        x += Inches(2.98)

    panel(s, M, Inches(4.75), CW, Inches(0.95), fill=RGBColor(0x08, 0x14, 0x18), border=RGBColor(0x14, 0x3A, 0x42))
    text(
        s,
        M + Inches(0.32),
        Inches(4.98),
        CW - Inches(0.64),
        Inches(0.55),
        "Output:  CycloneDX 1.7 CBOM  ·  SARIF 2.1  ·  offline-verifiable signed bundle",
        size=14,
        color=ACCENT,
        font=MONO,
    )

    text(
        s,
        M,
        Inches(5.95),
        CW,
        Inches(0.6),
        "211 contract tests  ·  15 languages  ·  10 scanner modules  ·  13 frameworks",
        size=13,
        color=DIM,
        font=MONO,
    )
    footer(s, 5)


def s06_onchain(prs):
    s = blank(prs)
    eyebrow(s, "05  ·  Why this needs a chain")
    headline(s, "A database gives you a row.\nA chain gives you a trust root.", Inches(1.0), size=34)

    cols = [
        ("NEUTRAL TRUST ROOT", "No party in the transaction controls it. The vendor, the auditor and the customer all distrust each other — which is exactly why none of them can own the record.", ACCENT),
        ("NON-RETRACTABLE REVOCATION", "A Merkle-rooted anchor makes \"we quietly un-revoked it\" impossible. If a key is compromised, the withdrawal is permanent and public.", WARN),
        ("COMPOSABILITY", "A smart contract can read the attestation and gate on it. A lending market can price quantum risk into collateral. A database row cannot do this.", OK),
    ]
    x = M
    for label, body, col in cols:
        panel(s, x, Inches(2.62), Inches(3.62), Inches(2.5))
        rule(s, Inches(2.62), color=col, x=x, w=Inches(3.62), h=Pt(2.5))
        text(s, x + Inches(0.28), Inches(2.88), Inches(3.05), Inches(0.6), label, size=11, bold=True, color=col, font=MONO, line=1.3)
        text(s, x + Inches(0.28), Inches(3.55), Inches(3.08), Inches(1.5), body, size=12, color=DIM, line=1.5)
        x += Inches(3.86)

    text(
        s,
        M,
        Inches(5.5),
        CW,
        Inches(0.9),
        "A database cannot be read by a smart contract.\nThat is the difference between a report and a primitive.",
        size=19,
        color=FG,
        bold=True,
        line=1.35,
    )
    footer(s, 6)


def s07_proof(prs):
    s = blank(prs)
    eyebrow(s, "06  ·  This is not a weekend prototype")
    headline(s, "Measured, out-of-sample, audited for leakage.", Inches(1.0), size=32)

    stats = [
        ("211", "contract tests\nunit · invariant · fuzz · attack"),
        ("277 → 42", "real TLS hosts\nhost-disjoint CBOMs"),
        ("17,171", "real code files\n58 sources"),
        ("0.9205", "detector F1\nclean held-out, 0% overlap"),
        ("147.8/s", "API throughput\np95 11.3 ms"),
        ("7", "compliance\nframeworks"),
    ]
    x, y = M, Inches(2.6)
    for i, (big, small) in enumerate(stats):
        if i == 3:
            x, y = M, Inches(4.5)
        panel(s, x, y, Inches(3.62), Inches(1.6))
        text(s, x + Inches(0.28), y + Inches(0.22), Inches(3.0), Inches(0.55), big, size=26, bold=True, color=ACCENT, font=MONO)
        text(s, x + Inches(0.28), y + Inches(0.85), Inches(3.05), Inches(0.65), small, size=11, color=DIM, line=1.4)
        x += Inches(3.86)

    text(
        s,
        M,
        Inches(6.32),
        CW,
        Inches(0.4),
        "An earlier eval set was 87.6% in training. We threw that number away rather than ship it.",
        size=12,
        color=WARN,
        italic=True,
    )
    footer(s, 7)


def s07b_product(prs):
    s = blank(prs)
    eyebrow(s, "07  ·  It is already running")
    headline(s, "Not a mockup. This is the production build.", Inches(1.0), size=32)

    shot = Path(__file__).resolve().parent / "deck-preview" / "site-home.png"
    top = Inches(2.45)
    if shot.exists():
        pic = s.shapes.add_picture(str(shot), M, top, width=Inches(7.2))
        pic.line.color.rgb = LINE
        pic.line.width = Pt(0.75)

    px = M + Inches(7.5)
    pw = W - M - px
    panel(s, px, top, pw, Inches(4.05), fill=RGBColor(0x08, 0x14, 0x18), border=RGBColor(0x14, 0x3A, 0x42))
    text(s, px + Inches(0.28), top + Inches(0.26), pw - Inches(0.56), Inches(0.3),
         "SHIPPED", size=10, bold=True, color=ACCENT, font=MONO)
    text(
        s,
        px + Inches(0.28),
        top + Inches(0.68),
        pw - Inches(0.5),
        Inches(3.1),
        "18 pages, statically\nprerendered.\n\nBase Sepolia live.\n\nPublic verification,\nno account.\n\nMIT licensed.",
        size=12,
        color=FG,
        line=1.45,
    )
    footer(s, 8)


def s08_business(prs):
    s = blank(prs)
    eyebrow(s, "08  ·  Business model")
    headline(s, "Open core, then assurance.", Inches(1.0), size=36)

    rows = [
        ("OPEN", "MIT, free forever", "$0", DIM),
        ("VALIDITY REPORT", "board needs a defensible number", "$15k – 40k", ACCENT),
        ("CERTIFICATION", "annual proof, priced by estate", "$60k – 250k / yr", OK),
        ("OEM LICENCE", "scanner vendors needing the gate", "from $250k / yr", VIOLET),
    ]
    y = Inches(2.55)
    for label, sub, price, col in rows:
        panel(s, M, y, CW, Inches(0.82))
        text(s, M + Inches(0.3), y + Inches(0.26), Inches(2.9), Inches(0.3), label, size=12, bold=True, color=col, font=MONO)
        text(s, M + Inches(3.3), y + Inches(0.25), Inches(4.6), Inches(0.35), sub, size=13, color=DIM)
        text(s, W - M - Inches(3.3), y + Inches(0.22), Inches(3.0), Inches(0.35), price, size=14, bold=True, color=FG, font=MONO, align=PP_ALIGN.RIGHT)
        y += Inches(0.90)

    # The closing line used to end at 6.88" while the footer rule sits at
    # 6.78", so the second line sat on top of the rule. Pulled up and the row
    # pitch tightened to 0.90" to give the footer its own band.
    text(
        s,
        M,
        Inches(6.16),
        CW,
        Inches(0.52),
        "Assurance is a property of an estate, not a login — and the on-chain record is not portable, so renewal compounds.",
        size=13,
        color=DIM,
        line=1.4,
    )
    footer(s, 8)


def s09_market(prs):
    s = blank(prs)
    eyebrow(s, "09  ·  Market and wedge")
    headline(s, "Demand is legislated, not hoped for.", Inches(1.0), size=36)

    panel(s, M, Inches(2.55), Inches(5.6), Inches(1.9), fill=RGBColor(0x08, 0x14, 0x18), border=RGBColor(0x14, 0x3A, 0x42))
    text(s, M + Inches(0.32), Inches(2.78), Inches(5.0), Inches(0.4), "$0.42B → $2.84B", size=28, bold=True, color=ACCENT, font=MONO)
    text(s, M + Inches(0.32), Inches(3.35), Inches(5.0), Inches(0.9), "2025 → 2030, 46% CAGR\nMarketsandMarkets", size=12, color=DIM, line=1.5)

    bullets = [
        "No incumbent publishes pricing at any tier",
        "IBM QSMO is consulting-locked; SandboxAQ sells unit-billed enterprise contracts",
        "OMB M-26-15 requires agencies to hold cryptographic inventories with evidence",
    ]
    y = Inches(2.62)
    for b in bullets:
        text(s, M + Inches(6.1), y, Inches(5.6), Inches(0.9), "—  " + b, size=13, color=FG, line=1.45)
        y += Inches(0.72)

    rule(s, Inches(4.72))
    text(s, M, Inches(4.95), Inches(3.0), Inches(0.3), "WEDGE", size=11, bold=True, color=ACCENT, font=MONO)
    text(
        s,
        M,
        Inches(5.32),
        CW,
        Inches(0.7),
        "free scan  →  CI gate  →  first validity report  →  annual certification  →  OEM",
        size=16,
        color=FG,
        font=MONO,
    )
    footer(s, 9)


def s09b_economics(prs):
    s = blank(prs)
    eyebrow(s, "10  ·  Unit economics")
    headline(s, "One customer is a business.", Inches(1.0), size=36)

    # Three headline numbers, read left to right as the argument.
    stats = [
        ("85%", "gross margin", "COGS is expert labelling + anchoring", OK),
        ("1.9 mo", "CAC payback", "still 5.3 mo at 4x worse sales", ACCENT),
        ("6", "logos to $1M ARR", "at $164k blended ACV", VIOLET),
    ]
    x = M
    bw = (CW - Inches(0.5)) / 3
    for i, (big, label, sub, col) in enumerate(stats):
        bx = M + i * (bw + Inches(0.25))
        panel(s, bx, Inches(2.45), bw, Inches(1.72))
        text(s, bx + Inches(0.26), Inches(2.62), bw - Inches(0.5), Inches(0.62), big, size=30, bold=True, color=col, font=MONO)
        text(s, bx + Inches(0.26), Inches(3.26), bw - Inches(0.5), Inches(0.3), label, size=13, bold=True, color=FG)
        text(s, bx + Inches(0.26), Inches(3.58), bw - Inches(0.5), Inches(0.45), sub, size=10.5, color=DIM, line=1.35)

    # The stress test is the point: show the row a sceptic would ask for.
    text(s, M, Inches(4.42), CW, Inches(0.3), "THE STRESS TEST — ONE ASSUMPTION CARRIES THE MODEL", size=10, bold=True, color=ACCENT, font=MONO)
    rows = [
        ("deals per SE-month", "0.25", "1.00"),
        ("CAC", "$58,000", "$20,500"),
        ("payback", "5.3 months", "1.9 months"),
        ("LTV / CAC", "6.8x", "19.3x"),
    ]
    y = Inches(4.82)
    hdr_y = y
    text(s, M, hdr_y, Inches(3.6), Inches(0.28), "", size=10, color=DIM)
    text(s, M + Inches(4.0), hdr_y, Inches(2.2), Inches(0.28), "PESSIMISTIC", size=9.5, bold=True, color=DIM, font=MONO)
    text(s, M + Inches(6.5), hdr_y, Inches(2.2), Inches(0.28), "BASE CASE", size=9.5, bold=True, color=DIM, font=MONO)
    y += Inches(0.34)
    for label, pess, base in rows:
        text(s, M, y, Inches(3.9), Inches(0.3), label, size=12, color=DIM)
        text(s, M + Inches(4.0), y, Inches(2.2), Inches(0.3), pess, size=12, bold=True, color=WARN, font=MONO)
        text(s, M + Inches(6.5), y, Inches(2.2), Inches(0.3), base, size=12, bold=True, color=OK, font=MONO)
        y += Inches(0.38)

    # Right column: the honest caveat, stated rather than hidden.
    px = M + Inches(9.0)
    pw = W - M - px
    panel(s, px, Inches(4.42), pw, Inches(1.95), fill=RGBColor(0x08, 0x14, 0x18), border=RGBColor(0x14, 0x3A, 0x42))
    text(s, px + Inches(0.22), Inches(4.58), pw - Inches(0.44), Inches(0.28), "THE HONEST PART", size=9, bold=True, color=ACCENT, font=MONO)
    text(s, px + Inches(0.22), Inches(4.9), pw - Inches(0.44), Inches(1.35),
         "Zero paying customers.\nThe constraint is demand, not margin.", size=11, color=FG, line=1.45)

    footer(s, 11)


def s10_whyus(prs):
    s = blank(prs)
    eyebrow(s, "11  ·  Why us")
    headline(s, "The only PQC platform that\nrefuses to overclaim.", Inches(1.0), size=34)

    items = [
        ("Verifiable without an account", "A signed bundle a third party checks offline — not a dashboard they must trust."),
        ("Refuses to sign when evidence is thin", "409 with per-reason failures rather than a misleading certificate."),
        ("Publishes its own retractions", "Our first model scored 0.9395; our audit found 87.6% eval leakage. We retrained and now quote 0.9205."),
        ("Scans itself every Monday", "This repo runs the PQC scan on itself in CI, and published what it found."),
    ]
    y = Inches(2.6)
    for i, (h, b) in enumerate(items):
        text(s, M, y, Inches(0.5), Inches(0.35), f"{i + 1:02d}", size=13, bold=True, color=ACCENT, font=MONO)
        text(s, M + Inches(0.7), y - Inches(0.03), Inches(5.2), Inches(0.35), h, size=15, bold=True, color=FG)
        text(s, M + Inches(0.7), y + Inches(0.34), Inches(5.2), Inches(0.5), b, size=11.5, color=DIM, line=1.4)
        y += Inches(0.98)

    panel(s, M + Inches(6.5), Inches(2.6), Inches(5.2), Inches(3.4), fill=RGBColor(0x08, 0x14, 0x18), border=RGBColor(0x14, 0x3A, 0x42))
    text(s, M + Inches(6.8), Inches(2.85), Inches(4.6), Inches(0.35), "THE HONEST POSITION", size=10, bold=True, color=ACCENT, font=MONO)
    text(
        s,
        M + Inches(6.8),
        Inches(3.3),
        Inches(4.6),
        Inches(2.4),
        "\"On real out-of-sample estates the GNN ties the doctrine heuristic — τ-b 0.7168 vs 0.7210.\n\nThe defensible edge is the certification fabric, not ranking accuracy.\"",
        size=13,
        color=FG,
        line=1.55,
        italic=True,
    )
    footer(s, 10)


def s11_close(prs):
    s = blank(prs)
    # Keep the bloom in the empty top-right quadrant. Placing it bottom-left put
    # a lighter disc under the ASK line and the footer, which washed out their
    # contrast instead of adding depth.
    bloom = s.shapes.add_shape(9, W - Inches(4.4), -Inches(2.4), Inches(6.2), Inches(6.2))
    bloom.fill.solid()
    bloom.fill.fore_color.rgb = RGBColor(0x08, 0x22, 0x2A)
    bloom.line.fill.background()
    bloom.shadow.inherit = False

    eyebrow(s, "12  ·  Close", Inches(1.35))
    text(
        s,
        M,
        Inches(1.95),
        Inches(11.2),
        Inches(2.5),
        "The migration is mandatory.\nThe deadline is fixed.\nOnly the well-funded can execute it.",
        size=34,
        bold=True,
        color=FG,
        line=1.28,
    )
    rule(s, Inches(4.85), color=ACCENT, w=Inches(2.4), h=Pt(2))
    text(
        s,
        M,
        Inches(5.15),
        Inches(11.0),
        Inches(1.0),
        "We made the inventory free, the ranking honest, and the proof\ncheckable by anyone — including a hospital with no security team.",
        size=17,
        color=ACCENT,
        line=1.45,
    )
    text(
        s,
        M,
        Inches(6.35),
        Inches(11.0),
        Inches(0.4),
        "ASK  ·  one design partner with a real estate  ·  one intro to a regulated entity",
        size=12,
        color=DIM,
        font=MONO,
    )
    footer(s, 11)


def main() -> None:
    prs = new_deck()
    for fn in (
        s01_title,
        s02_clock,
        s03_gap,
        s04_demo,
        s05_how,
        s06_onchain,
        s07_proof,
        s07b_product,
        s08_business,
        s09_market,
        s09b_economics,
        s10_whyus,
        s11_close,
    ):
        fn(prs)
    prs.save(OUT)
    print(f"wrote {OUT} ({len(prs.slides.__iter__.__self__._sldIdLst)} slides)")


if __name__ == "__main__":
    main()
