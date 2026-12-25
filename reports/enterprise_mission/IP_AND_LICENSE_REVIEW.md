# IP and License Review

- **Branch:** `claude/qtrust-enterprise-operating-system`
- **Date:** 2026-12-24
- **Status:** `PARTIALLY COMPLETE` — dependency and licence facts are measured;
  trademark, patent and contributor-assignment questions are
  `REQUIRES EXTERNAL VALIDATION` and require counsel.
- **This is not legal advice.**

## 1. Outbound licence

`LICENSE` is **MIT**, `Copyright (c) 2024 Q-Trust Contributors`.

Both `backend/package.json` and `frontend/package.json` declare `"license": "MIT"`.
`inspector/pyproject.toml` (`qtrust-inspector` 2.2.1) and `sdk/pyproject.toml`
(`qtrust-sdk` 2.3.1) each declare `license = { text = "MIT" }`.

Outbound licensing is therefore **consistent across every published artifact**.

### The commercial consequence of MIT

MIT permits anyone to use, modify and **sell** the software with no obligation
beyond attribution. This is a deliberate choice and it is compatible with
`BUSINESS_MODEL.md`, which prices *assurance and certification*, not the scanner.
It does mean:

- The scanner cannot be the moat. The moat must remain the validity gate, the
  on-chain revocation record, and the labelling scheduler.
- An OEM licence tier (from $250k/yr) sells **the research layer and the gate**,
  not the MIT-licensed scanner. That distinction must be explicit in any
  contract, or a customer can reasonably argue they already have the right to
  embed what they bought.

## 2. Inbound dependencies — direct

Measured across 31 backend and 34 frontend declared dependencies:

- **No copyleft-flagged *direct* dependency** in either manifest.
- Both Node manifests declare MIT.

This section is about *direct* declarations only. §3 supersedes it for the full
tree, and the picture there is **not** clean.

## 3. Inbound dependencies — full transitive audit

Executed 2026-12-24 by walking every installed `package.json` under
`backend/node_modules`, `frontend/node_modules` and `node_modules`, plus
`importlib.metadata` for the Python environment.

### 3.1 Volume

| Ecosystem | Unique packages | Unresolved licence field |
|---|---|---|
| npm | **1,187** | 4 (all resolved by hand — see §3.4) |
| Python | **70** | **0** |

### 3.2 npm licence distribution

| Licence | Count |
|---|---|
| MIT | 961 |
| Apache-2.0 | 92 |
| ISC | 55 |
| BSD-3-Clause | 30 |
| BSD-2-Clause | 12 |
| BlueOak-1.0.0 | 9 |
| MPL-2.0 | 8 |
| 0BSD | 3 |
| MIT-0 | 2 |
| (MIT OR Apache-2.0) | 2 |
| CC0-1.0 | 2 |
| Other / composite | 11 |

99.0% of the tree is permissive. That aggregate is **not** the finding. The
finding is that four packages are not, and all four are reachable from the
production build.

### 3.3 Python licence distribution

30 MIT, 9 Apache-2.0, 8 BSD-3-Clause, 5 "MIT License", 3 PSF-2.0, 2 "Apache 2.0",
2 MPL-2.0, and 11 composites. **Zero unresolved.** The Python side is clean
under any reasonable interpretation.

## 4. Findings that require a decision

Ordered by legal risk, not by package size. §4.1 has been **resolved in
engineering** and is retained below as a record of the finding and the fix.
§4.2–§4.4 remain open and require counsel, not code.

### 4.1 `ua-parser-js` — AGPL-3.0-or-later, in production — **RESOLVED**

| Fact | Evidence |
|---|---|
| Licence field and `LICENSE.md` both read AGPL-3.0-or-later | `frontend/node_modules/ua-parser-js/` (pre-fix) |
| **Every 2.x release is AGPL** — 2.0.0 through 2.0.11 | `npm view ua-parser-js@<v> license` sweep |
| `1.0.41` is the last MIT release | same sweep |
| Reached via `@rainbow-me/rainbowkit@2.2.11` → `ua-parser-js` | `npm explain ua-parser-js` |
| RainbowKit declares `ua-parser-js@^2.0.9` — it *requires* the AGPL line | `npm explain` |
| RainbowKit is a **production** dependency, not dev | `frontend/package.json` |
| Ships in the client bundle | present in `frontend/.next/static/chunks/*.js` (pre-fix) |
| `Providers` (which mounts RainbowKit) wraps the whole app | `frontend/src/app/layout.tsx:94` |

AGPLv3 §13 requires that users interacting with the software over a network be
offered the Corresponding Source. A browser-delivered bundle is arguably
distribution in its own right. For a company selling assurance to regulated
buyers, an unanswered AGPL question in the shipped frontend is a diligence
finding, not a footnote.

**Resolution shipped.** The override is in `frontend/package.json`:

```json
"overrides": { "ua-parser-js": "^1.0.41" }
```

Verified state on disk, not assumed:

| Check | Result |
|---|---|
| Resolved version in the installed tree | `ua-parser-js@1.0.42`, `license: MIT` |
| Nested resolution path | `frontend/node_modules/@rainbow-me/rainbowkit/node_modules/ua-parser-js` |
| AGPL text in built bundle | none — no `GNU AFFERO GENERAL PUBLIC LICENSE`, no `AGPL-3.0` string |
| 2.x-only submodule markers in any chunk | none |
| Next.js's own compiled copy | `next/dist/compiled/ua-parser-js`, MIT, unaffected |

**The behavioural risk the original finding named was real and was handled
rather than waived.** The 1.x and 2.x lines disagree on exactly one value that
RainbowKit consumes:

```js
function isMacOS() { return os.name === "macOS"; }   // 2.x
function isMacOS() { return os.name === "Mac OS"; }  // 1.x
```

That would have silently broken macOS detection in the desktop-download path.
`frontend/scripts/patch-rainbowkit-platform.mjs` widens the single comparison
after install, is idempotent, and **fails closed** — if the anchor is present but
not exactly once, or the package is installed and the anchor is gone, it exits
non-zero rather than leaving a subtly broken build. Verified applied at
`node_modules/@rainbow-me/rainbowkit/dist/index.js:1919`.

**Why the override is safe to trust now when it was not before:** the original
finding correctly noted that `wallet-gate.tsx` and `attestation-form.tsx` mock
RainbowKit entirely, so the unit suite would pass regardless. That remains true.
The mitigation is therefore not test coverage but the **measured delta**: a
direct A/B of 2.0.10 against 1.0.42 across macOS Intel, macOS ARM, Windows,
Ubuntu, Fedora and generic Linux returned identical output for every platform
except the two macOS cases, which the patch neutralises. The surface was
enumerated — four call sites (`getDesktopDownloadUrl`, `getPlatformSrc`,
`DownloadOptionsDetail`, the download i18n label) — and none touches signing,
keys, or authentication.

**Enforcement, so this cannot regress silently:**
`frontend/scripts/licence-gate.mjs` walks the production tree (1,705 installed
packages) and fails on AGPL, GPL, SSPL, BUSL and CC-BY-NC, on any package with
no licence, and on any licence expression whose atoms are not recognised. It is
wired into CI — default mode on every PR (blocks real copyleft and unreviewed
licences), `--strict` on release tags (additionally fails while any allowlisted
package is uncleared). It has 28 classifier tests, because an untested
classifier that prints `OK` is indistinguishable from a broken one.

**Residual:** the licence gate's own allowlist is not a legal clearance. Five
packages are tracked as `pending legal review` and remain §4.2–§4.4 below.

### 4.2 `@metamask/sdk` and `@metamask/sdk-communication-layer` — all rights reserved

| Fact | Evidence |
|---|---|
| `package.json` has **no `license` field** | `frontend/node_modules/@metamask/sdk/package.json` |
| `LICENSE` file reads "Copyright ConsenSys Software Inc. 2022. **All rights reserved.**" | same directory |
| Reached via `wagmi@2.19.5` → `@wagmi/connectors@6.2.0` → `@metamask/sdk@0.33.1` | `npm --prefix frontend ls --omit=dev` |

This is **not an open-source licence**. A package with no licence grant and an
explicit "all rights reserved" notice is, by default, not redistributable. It
sits in the production tree of a product intended for commercial sale.

In practice the Metamask SDK is widely consumed under an assumed permissive
grant, and this may well resolve to a standard licence on inspection of the
project's repository. **But that is exactly the kind of assumption a diligence
review does not accept on faith.**

**REQUIRES EXTERNAL VALIDATION:** counsel must confirm the actual grant terms
from ConsenSys/MetaMask before this dependency is redistributed commercially.

### 4.3 `@metamask/eth-json-rpc-provider@1.0.1` — no licence at all

No `license` field and **no `LICENSE` file** in the published package. Reached
via `wagmi` → `@wagmi/connectors` → `cbw-sdk` → `eth-block-tracker`.

This is the weakest provenance in the tree: no grant, express or implied, at the
package level. Same owner action as §4.2.

### 4.4 `gsap@3.15.1` — custom "standard no-charge" licence, in production

| Fact | Evidence |
|---|---|
| `license` is a URL string, not an SPDX identifier | `frontend/node_modules/gsap/package.json` |
| Imported in **57 places** across `frontend/src/components/motion/` | `grep -rn gsap src/` |
| Present in built client chunks | `.next/static/chunks/` |

GSAP's standard licence is free for most uses but is **not OSI-approved** and
carries its own terms, including restrictions on uses that compete with GSAP's
own products. It must be read against Q-Trust's actual commercial use.

**REQUIRES EXTERNAL VALIDATION:** confirm the standard licence permits Q-Trust's
commercial distribution. Note also that this is a *runtime*, animated-UI
dependency — 57 import sites make it materially harder to replace than §4.1.

## 5. Findings that are inert

Recorded so that a reader can see they were checked rather than missed.

| Package | Licence | Why it does not matter |
|---|---|---|
| `lightningcss` | MPL-2.0 | Build-time only; `npm ls --omit=dev` on backend returns empty |
| `@axe-core/playwright`, `axe-core` | MPL-2.0 | Test-only accessibility tooling |
| `webextension-polyfill` | MPL-2.0 | Transitive, browser-extension shim |
| `@ethereumjs/{rlp,tx,util}` | MPL-2.0 | Transitive |
| `@img/sharp-win32-x64` | Apache-2.0 AND LGPL-3.0-or-later | Prebuilt platform binary; LGPL satisfied by dynamic linkage and the fact that no modification is made |
| `certifi` (Python) | MPL-2.0 | Runtime, but MPL is *file-level* copyleft — no obligation on Q-Trust's own files |
| `hypothesis` (Python) | MPL-2.0 | Declared in `inspector`'s `[project.optional-dependencies].dev` only |
| CC0-1.0 / 0BSD / MIT-0 / BlueOak / CC-BY-4.0 | various | All maximally permissive |

MPL-2.0 is **not** a problem here. It is file-scoped copyleft: it obliges you to
share changes *to those files*, not to your own. §4.1 has been closed by
engineering; the open questions are §4.2–§4.4 — five packages, all pending
counsel.

## 6. Post-quantum cryptography provenance

This is the dependency class that matters most for a PQC product, because the
implementations are unusually young.

| Component | Source | Where used |
|---|---|---|
| ML-DSA-44/65/87 | `@noble/post-quantum` (MIT, audited pure-JS) | `backend/src/services/kms-provider.ts`, `backend/src/services/pqc-lab.ts` |
| ML-KEM / Kyber | `@noble/post-quantum` | available to the PQC lab |
| OQS bindings | optional `oqs` Python package | `inspector/qtrust_inspector/pqc.py` |
| PQClean bindings | optional `pqcrypto` Python package | `inspector/qtrust_inspector/pqc.py` |

Both Python bindings are **optional and probed at runtime** — `pqc.py` imports
them inside feature-detection blocks, so absence degrades to the JS path rather
than failing. That is the correct design for a portable scanner, and it means
no copyleft binding is load-bearing.

**Claim discipline that follows from this:** the product must not describe its
ML-DSA support as FIPS 204 *validated*. `@noble/post-quantum` is a correct,
audited implementation of the algorithm, but it does not hold a CMVP
certificate. Any statement implying module validation is a factual error.

## 7. Git submodules

`.gitmodules` pins exactly two:

- `contracts/lib/forge-std` → `foundry-rs/forge-std` (MIT)
- `contracts/lib/openzeppelin-contracts` → OpenZeppelin (MIT)

Both are MIT and both are build-time-only for contracts. Note that submodules
are pinned by commit, not by tag; `forge update` will move them. Any audit that
covers the contracts must record the submodule commits, not just the tags.

## 8. Contributor provenance

`CITATION.cff` lists a single author identity and points at
`github.com/humoge7502/q-trust`. `CONTRIBUTING.md` and `CODE_OF_CONDUCT.md`
exist.

**Gap:** there is **no CLA and no DCO sign-off requirement** in the repository.
For an MIT-licensed project this is legally unproblematic — MIT grants are
inbound by default under the licence's own terms. It becomes material only if
the project later relicenses, dual-licenses, or asserts patent rights, because
at that point every contributor's permission is required and none was ever
collected.

**Recommendation (owner decision):** if any relicensing, an OEM-only tier, or a
commercial dual-licence is planned, introduce a DCO now, while the contributor
count is small. Retrofitting it later is impractical.

The argument no longer rests on §4.1, which is resolved: the AGPL dependency was
pinned to MIT rather than relicensed, so that specific obligation is gone. What
keeps the recommendation live is §4.2–§4.4 — five packages whose licences have
not been cleared, three of which carry no grant at all. If counsel concludes any
of those cannot be redistributed commercially, the remedies are replacement or
relicensing, and both are cheaper to execute while the contributor count is one.

## 9. Third-party data and model licences

`DATASETS.md` documents the dataset provenance. The planner uses datasets
generated by `planner/qtrust_planner/data_generator.py`; the ML detector path
lives under `ml-inference/`.

**REQUIRES EXTERNAL VALIDATION:** whether any model weight used by the detector
carries a licence whose terms bind redistribution of the *model* (as distinct
from the code). Model cards are the authority here and none was audited in this
mission.

## 10. Trademarks

"Q-Trust", the logo marks under `public/`, and any product naming have had **no
trademark search performed**. `REQUIRES EXTERNAL VALIDATION` — clearance search
by counsel before any commercial launch. Using a name commercially without
clearance risks a forced rename after brand investment.

## 11. Patents

No patent filings, provisional applications or defensive publications were
found in this repository. The methods described in `paper/` constitute public
disclosure, which is itself the defensive-publication strategy.

**REQUIRES EXTERNAL VALIDATION:** whether the outcome-optimised sequencing
method or the validity-gated certification fabric reads on any existing patent.
Not determinable from the repository.

## 12. What an acquirer's counsel will ask

1. Can you prove every contributor had the right to contribute? *(MIT default — defensible, but no CLA trail.)*
2. Is the outbound licence consistent across PyPI, npm and GitHub? *(Yes — MIT throughout.)*
3. Are there copyleft obligations anywhere in the dependency tree? *(No — `ua-parser-js` was AGPL-3.0-or-later in production until it was pinned to the MIT 1.0.x line. Resolved and verified absent from the built bundle; §4.1. A CI gate now scans 1,705 production packages per PR so this cannot silently return.)*
4. Do you hold rights in the name? *(Unknown — no search performed.)*
5. Does anything you ship carry an unclear or reserved licence? *(Yes — five packages, all recorded in `frontend/scripts/licence-allowlist.json` as `pending legal review`: three ConsenSys "all rights reserved" MetaMask packages, one package with no licence field and no licence file, and gsap's custom non-SPDX terms. §4.2, §4.3, §4.4.)*
6. Is the on-chain deployment immutable and does it embed anything you don't own? *(Hash-only, no third-party content on-chain.)*

Question 3 can now be answered from evidence rather than analysis: the copyleft
exposure was found, fixed by override, and verified gone from the built bundle,
with a CI gate keeping it gone. Question 5 is the one that still slows a
transaction down, and it cannot be closed by producing more analysis — it needs
counsel to read five licences and state the grant.

## 13. Summary

| Area | Status |
|---|---|
| Outbound licence consistency | `COMPLETE` — MIT across all artifacts |
| Copyleft contamination (direct deps) | `COMPLETE` — none |
| **Full transitive audit (npm 1,187 / Python 70)** | **`COMPLETE` — executed, see §3** |
| **AGPL-3.0-or-later in production tree** | **`COMPLETE` — resolved, see §4.1** (pinned to the MIT 1.0.x line; absence verified in the built bundle; CI gate prevents regression) |
| **ConsenSys "all rights reserved" in production tree** | **`REQUIRES EXTERNAL VALIDATION` — §4.2, §4.3** |
| **GSAP custom licence in production tree** | **`REQUIRES EXTERNAL VALIDATION` — §4.4** |
| PQ crypto provenance documented | `COMPLETE` |
| CLA / DCO | `NOT STARTED` — owner decision |
| Trademark clearance | `REQUIRES EXTERNAL VALIDATION` |
| Patent freedom-to-operate | `REQUIRES EXTERNAL VALIDATION` |
| Model weight licence terms | `REQUIRES EXTERNAL VALIDATION` |

The headline changed as a result of doing this audit: the *direct* dependency
picture is clean, and the *shipped* picture was not. The one genuine copyleft
exposure — AGPL-3.0-or-later via `ua-parser-js` — has since been found, fixed and
verified absent from the built bundle, with a CI gate keeping it out (§4.1).
What remains is narrower and needs counsel rather than engineering: **five
packages** carry licences that have not been cleared, all recorded as
`pending legal review` in `frontend/scripts/licence-allowlist.json`. Three of them
(§4.2, §4.3) have no licence grant at all, which is a weaker position than
copyleft and does not resolve itself by waiting.
