"""Prove that the on-chain attestation is readable by any third party.

The submission claims, in answer 4, that "other protocols can read it". That
is the whole difference between a report and a primitive, and it is the
easiest claim in the deck for a judge to challenge. This script makes it
falsifiable: it emits the *identical* ABI-encoded calldata that a Solidity
contract would emit when calling the deployed registry, sends it to a public
Base Sepolia node, and prints the decoded result.

It also performs the gate read a consumer contract makes: every anchored
asset's id is fetched with getAllAssetIds, then verifyAsset(assetId) returns
(exists, active, orgDid) — the exact condition a lending or listing contract
would require before acting on the attestation.

No API key. No account. No permission from the issuer. If this prints a
non-zero asset count, then any smart contract on Base can read the same
value — which is what "composable" means.

Run:  python prove_composability.py
Exit: 0 on success, 1 if the chain could not be reached (never raises).
"""

from __future__ import annotations

import json
import sys
import urllib.error
import urllib.request

RPC = "https://sepolia.base.org"
CHAIN_ID = 84532  # Base Sepolia

#: HTTPS-only opener: urllib would otherwise honour a `file://` URL, so a
#: crossed-up RPC constant could read local files. Only https is routed.
_OPENER = urllib.request.build_opener(urllib.request.HTTPSHandler())

#: Deployed 2026-10; see deploy/STATUS.md. UUPS proxies.
REGISTRIES = {
    "AssetRegistry": "0x98727508C2ca1dba85DbB10A1b1DBAc255c232BC",
    "VendorRegistry": "0xd8Bb8E02B2680A8C7D3b4788c038b6c727BD5607",
    "MigrationRegistry": "0xe5c71e228d49752434dA9D8Ec8F078d1bA45287D",
    "RevocationAnchor": "0x2bb1F82E36554e22C3772e0f7a4E68d9ea16974f",
}

#: 4-byte selectors, computed as keccak256(signature)[:4].
SELECTORS = {
    "assetCount()": "0xeafe7a74",
    "domainSeparator()": "0xf698da25",
    "getAllAssetIds(uint256,uint256)": "0x3aeeaab8",
    "verifyAsset(bytes32)": "0xfb4c7bdb",
}


def _rpc(method: str, params: list) -> dict:
    body = json.dumps({"jsonrpc": "2.0", "method": method, "params": params, "id": 1}).encode()
    req = urllib.request.Request(
        RPC,
        data=body,
        headers={
            "Content-Type": "application/json",
            # The public endpoint 403s the default urllib agent.
            "User-Agent": "q-trust-composability-proof/1.0",
        },
    )
    with _OPENER.open(req, timeout=30) as r:
        return json.load(r)


def _call(to: str, data: str) -> str:
    return _rpc("eth_call", [{"to": to, "data": data}, "latest"]).get("result", "0x")


def _dec_uint(hexstr: str) -> int:
    return int(hexstr, 16) if hexstr and hexstr != "0x" else 0


def _words(hexstr: str) -> list[int]:
    """Split ABI-encoded return data into 32-byte words."""
    body = (hexstr or "0x")[2:]
    body = body[: len(body) - len(body) % 64]
    return [int(body[i : i + 64], 16) for i in range(0, len(body), 64)] if body else []


def _dec_bytes32_array(hexstr: str) -> list[str]:
    """Decode an ABI-encoded bytes32[] return value."""
    w = _words(hexstr)
    if len(w) < 2:
        return []
    start = w[0] // 32
    if start + 1 >= len(w):
        return []
    n = w[start]
    return [f"0x{x:064x}" for x in w[start + 1 : start + 1 + n]]


def _dec_addr(word: int) -> str:
    return "0x" + f"{word & ((1 << 160) - 1):040x}"


def main() -> int:
    print("=" * 74)
    print("Q-Trust — on-chain composability proof")
    print(f"chain {CHAIN_ID} · node {RPC} · no key, no account, no permission")
    print("=" * 74)

    try:
        cid = _rpc("eth_chainId", []).get("result")
    except (urllib.error.URLError, TimeoutError, OSError) as e:
        print(f"\n  could not reach the node ({e}).")
        print("  This is a network check, not a product check — the offline")
        print("  demo (run_demo.py) never touches the network and still verifies.")
        return 1

    print(f"\nconnected: chainId {int(cid, 16)}")

    ok = 0
    print(f"\n{'registry':20s} {'code':>7s}  note")
    for name, addr in REGISTRIES.items():
        try:
            code = _rpc("eth_getCode", [addr, "latest"]).get("result", "0x")
            nbytes = (len(code) - 2) // 2 if code and code != "0x" else 0
            # Only AssetRegistry's ABI defines assetCount(). Calling that
            # selector on a contract that does not implement it returns empty
            # calldata, which decodes to 0 — a meaningless number that looks
            # like data. So we query it exactly where it exists.
            note = ""
            if name == "AssetRegistry":
                count = _dec_uint(_call(addr, SELECTORS["assetCount()"]))
                note = f"assetCount() = {count} assets anchored"
            print(f"{name:20s} {nbytes:>6d}B  {note}")
            if nbytes:
                ok += 1
        except Exception as e:  # noqa: BLE001 - a proof script must not crash a demo
            print(f"{name:20s}  ERROR {type(e).__name__}")

    print("\n--- the calldata a contract would emit ---")
    print(f"  to   {REGISTRIES['AssetRegistry']}")
    print(f"  data {SELECTORS['assetCount()']}          (assetCount())")
    print("  A Solidity consumer calls this with the same 4 bytes. There is")
    print("  nothing to authorise and nothing to ask us for.")

    print("\n--- the gate read a consumer contract makes: verifyAsset(assetId) ---")
    gate_ok = 0
    try:
        count = _dec_uint(_call(REGISTRIES["AssetRegistry"], SELECTORS["assetCount()"]))
        # getAllAssetIds(uint256 offset, uint256 limit)
        ids_call = (
            SELECTORS["getAllAssetIds(uint256,uint256)"]
            + f"{0:064x}"
            + f"{max(count, 1):064x}"
        )
        ids = _dec_bytes32_array(_call(REGISTRIES["AssetRegistry"], ids_call))
        for aid in ids:
            raw = _call(
                REGISTRIES["AssetRegistry"],
                SELECTORS["verifyAsset(bytes32)"] + aid[2:],
            )
            w = _words(raw)
            if len(w) >= 3:
                exists, active, org = bool(w[0]), bool(w[1]), _dec_addr(w[2])
                gate_ok += 1 if (exists and active) else 0
                print(
                    f"  {aid[:18]}…  exists={str(exists).lower():5s} "
                    f"active={str(active).lower():5s}  org={org}"
                )
        print(f"  {gate_ok}/{len(ids)} anchored assets satisfy the gate (exists && active).")
        if ids:
            print("  a gating contract sends the same selector + assetId:")
            print(f"    {SELECTORS['verifyAsset(bytes32)']} + assetId")
            print("  require(active) is the whole lending-protocol check. No backend.")
    except Exception as e:  # noqa: BLE001 - a proof script must not crash a demo
        print(f"  gate read failed ({type(e).__name__}) — node answered, call did not.")

    try:
        ds = _call(REGISTRIES["AssetRegistry"], SELECTORS["domainSeparator()"])
        print("\n--- EIP-712 domain separator (gasless submissions are typed data) ---")
        print(f"  {ds}")
    except Exception:  # noqa: BLE001
        pass

    print("\n" + "=" * 74)
    print(f"{ok}/{len(REGISTRIES)} registries answered with bytecode on chain.")
    print("Any contract on Base can read these values without our cooperation,")
    print("which is the definition of the composability claim in answer 4.")
    print("=" * 74)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
