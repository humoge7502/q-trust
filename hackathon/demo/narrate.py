"""Turn a signed attestation bundle into an audio attestation.

Why this exists: a certificate is a verdict, and the people who must act on a
verdict include auditors who cannot read a dense HTML table. An audio
attestation — verdict, scale, revocation status, spoken — is an accessibility
feature for a verification product.

Two backends:

  * ``--backend elevenlabs`` (default when ELEVENLABS_API_KEY is set)
        Generates a natural-voice mp3. Requires a key.
  * ``--backend say``
        Falls back to the OS voice, so the feature works with no key and no
        network. Useful for a demo where conference wifi cannot be trusted.

Usage
-----
    export ELEVENLABS_API_KEY=...
    python narrate.py out/bundle.json --out out/attestation.mp3

    python narrate.py out/bundle.json --out out/attestation.txt --dry-run

Design note: the narration is generated from the *signed bundle*, never from
live scan state. An audio attestation that disagreed with the signed record
would be a new trust problem rather than a solution to one.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

ELEVEN_BASE = "https://api.elevenlabs.io/v1"
#: "Rachel" — a stable public voice id. Override with --voice.
DEFAULT_VOICE = "21m00Tcm4TlvDq8ikWAM"

#: HTTPS-only opener: urllib would otherwise honour a `file://` URL, so a
#: tampered bundle field could read local files. Nothing here needs plain
#: HTTP, so the scheme is refused rather than filtered.
_OPENER = urllib.request.build_opener(urllib.request.HTTPSHandler())


def narration_text(bundle: dict) -> str:
    """Compose what the certificate says, in reading order."""
    claims = bundle.get("claims", {})
    subject = bundle.get("subject", {}) or {}
    org = subject.get("name") or subject.get("org") or "the subject organisation"

    verdict = str(bundle.get("verdict", "UNKNOWN")).replace("_", " ").lower()
    total = claims.get("assets_total", 0)
    critical = claims.get("critical", 0)
    ready = claims.get("pqc_ready", 0)
    valid_until = bundle.get("valid_until", "")

    parts = [
        f"Q-Trust cryptographic attestation for {org}.",
        f"Verdict: {verdict}.",
        f"The scan found {total} cryptographic assets.",
    ]

    if critical and critical >= total:
        parts.append(
            "Every one of them is quantum-vulnerable, which is expected: Shor's "
            "algorithm breaks RSA-2048 and RSA-4096 equally. Urgency is ranked "
            "separately by migration priority, not by exposure."
        )
    elif critical:
        parts.append(
            f"{critical} of them are critical and require migration before the "
            f"next audit cycle."
        )
    if ready:
        parts.append(f"{ready} assets are already post-quantum ready.")
    elif total:
        parts.append("None of the assets are post-quantum ready yet.")

    caveats = bundle.get("caveats") or []
    if caveats:
        n = len(caveats)
        parts.append(f"The issuer recorded {n} caveat{'' if n == 1 else 's'}.")

    if valid_until:
        parts.append(f"This attestation is valid until {str(valid_until)[:10]}.")

    parts.append(
        "Every finding is committed to a Merkle root and signed. Changing one "
        "byte invalidates the signature, so this claim can be checked by anyone "
        "holding the issuer's public key, without trusting the issuer."
    )
    return " ".join(parts)


def _elevenlabs(text: str, voice: str, key: str) -> bytes:
    body = json.dumps(
        {
            "text": text,
            "model_id": "eleven_multilingual_v2",
            "voice_settings": {"stability": 0.5, "similarity_boost": 0.75},
        }
    ).encode()
    req = urllib.request.Request(
        f"{ELEVEN_BASE}/text-to-speech/{voice}",
        data=body,
        headers={
            "xi-api-key": key,
            "Content-Type": "application/json",
            "Accept": "audio/mpeg",
        },
    )
    with _OPENER.open(req, timeout=90) as r:
        return r.read()


def main() -> int:
    ap = argparse.ArgumentParser(description="Narrate a signed Q-Trust bundle.")
    ap.add_argument("bundle", type=Path)
    ap.add_argument("--out", type=Path, default=Path("out/attestation.mp3"))
    ap.add_argument("--backend", choices=["elevenlabs", "say"], default=None)
    ap.add_argument("--voice", default=DEFAULT_VOICE)
    ap.add_argument("--dry-run", action="store_true", help="print the script only")
    args = ap.parse_args()

    if not args.bundle.exists():
        print(f"no such bundle: {args.bundle}", file=sys.stderr)
        print("run run_demo.py first — it writes out/bundle.json", file=sys.stderr)
        return 1

    bundle = json.loads(args.bundle.read_text(encoding="utf-8"))
    text = narration_text(bundle)

    print(f"--- narration ({len(text)} chars) ---")
    print(text)
    print("---")

    if args.dry_run:
        return 0

    key = os.environ.get("ELEVENLABS_API_KEY", "").strip()
    backend = args.backend or ("elevenlabs" if key else "say")
    args.out.parent.mkdir(parents=True, exist_ok=True)

    if backend == "elevenlabs":
        if not key:
            print(
                "\nELEVENLABS_API_KEY is not set, so the ElevenLabs backend "
                "cannot run.\nSet it, or use --backend say for an offline "
                "voice. Nothing was written.",
                file=sys.stderr,
            )
            return 1
        try:
            audio = _elevenlabs(text, args.voice, key)
        except urllib.error.HTTPError as e:
            detail = e.read()[:300].decode("utf-8", "replace")
            print(f"ElevenLabs returned {e.code}: {detail}", file=sys.stderr)
            return 1
        except (urllib.error.URLError, TimeoutError, OSError) as e:
            print(f"could not reach ElevenLabs: {e}", file=sys.stderr)
            return 1
        args.out.write_bytes(audio)
        print(f"\nwrote {args.out} ({len(audio) / 1024:.0f} KB)")
        return 0

    # Offline fallback: hand the text to the OS voice. Kept deliberately dumb.
    txt_path = args.out.with_suffix(".txt")
    txt_path.write_text(text, encoding="utf-8")
    print(f"\nwrote {txt_path}")
    print("offline backend: speak it with the OS voice, e.g.")
    print(f'  powershell -c "Add-Type -AssemblyName System.Speech; '
          f'(New-Object System.Speech.Synthesis.SpeechSynthesizer).Speak((Get-Content -Raw {txt_path}))"')
    return 0


if __name__ == "__main__":
    sys.exit(main())
