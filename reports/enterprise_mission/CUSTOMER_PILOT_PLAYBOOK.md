# Customer Pilot Playbook

**Status:** Playbook complete; **no pilot has been executed with an external
organisation.** Every procedure below is written against code and commands
verified in this repository. The *outcomes* are unvalidated until a real
design partner runs them — see §9.

**Audience:** the Q-Trust engineer running the engagement, and the customer's
security lead who will see the output.

## 1. What a pilot is, and what it is not

A pilot is a **single-estate discovery and planning engagement** producing:

1. a CycloneDX CBOM of the customer's cryptographic estate;
2. a compliance posture read against the frameworks they named;
3. a ranked, costed migration roadmap;
4. a hash-chained evidence ledger the customer keeps;
5. optionally, an on-chain attestation of the resulting manifest.

A pilot is **not** a certification. Certification is the paid annual product;
a pilot produces the inputs a certification would later bind.

## 2. Preconditions

Before any customer data is touched:

| # | Precondition | Owner | Verified how |
|---|---|---|---|
| 1 | Customer names a **single** estate (one repo set, or one host range) in writing | Customer | Written scope |
| 2 | Customer names the compliance frameworks that matter to them | Customer | One of the 13 supported ids (§4.1) |
| 3 | Q-Trust has run the tooling against its own repository end to end | Q-Trust | `backend` tests, Python suites, `pilot/run_pilot.py` against local anvil |
| 4 | Source read-access and output storage location agreed in writing | Both | Signed scope |
| 5 | On-chain key exists **only** in an environment variable | Q-Trust | `QTRUST_DEPLOYER_PRIVATE_KEY` set, never in a file or on a command line |
| 6 | Both parties understand anchoring is **hash-only** — no source, no findings, no customer name on-chain | Both | Stated in the scope document |

If precondition 3 is unmet, stop. Running a customer engagement on tooling you
have not run against yourself is how a pilot produces a confident wrong answer.

## 3. Roles

| Role | Who | Responsibility |
|---|---|---|
| Pilot lead | Q-Trust engineer | Runs commands, owns the ledger, writes the readout |
| Customer sponsor | Customer security lead | Confirms scope, receives the readout, decides next step |
| Technical contact | Customer engineer | Provides access, answers "is this asset in scope" |
| Escalation | Q-Trust maintainer | Only for tooling defects found mid-pilot |

## 4. The pilot sequence

Mapped onto the product lifecycle: DISCOVER → INVENTORY → CLASSIFY →
PRIORITIZE → PLAN → REMEDIATE → VERIFY → ATTEST → MONITOR. A pilot covers the
first five and VERIFY. REMEDIATE is the customer's work; ATTEST and MONITOR are
optional tail steps.

### 4.1 DISCOVER + INVENTORY — source estate

Entry point is `crypto-inspector`, from `inspector/` (`pip install -e inspector/`).

```bash
crypto-inspector directory <customer-repo> \
  --compliance nist,cnsa \
  --cyclonedx pilot-out/cbom.cdx.json \
  --sarif pilot-out/findings.sarif
```

`directory` scans source, manifests and binaries, and merges AST-based
detection with regex results. Use `--no-binaries` only if vendored archives blow
the time budget — and record the exclusion, because it changes what INVENTORY
means.

**Supported framework ids (13, verbatim from `cli.py`):** `nist`, `cnsa`,
`fips`, `nis2`, `fisma`, `fedramp`, `cmmc`, `pci`, `bsi`, `ncsc`, `asd`,
`dora`, `hipaa`.

### 4.2 DISCOVER — network surface

Only if the customer scoped hosts rather than (or in addition to) source.

```bash
crypto-inspector host <hostname> \
  --ports 443,8443,22 \
  --compliance nist,cnsa \
  --cyclonedx pilot-out/host-cbom.cdx.json
```

Confirm in writing that the host is in scope before scanning it. Scanning a
host the customer did not authorise is a contractual problem regardless of
intent.

### 4.3 CLASSIFY — risk scoring

Risk scoring is on by default (`--risk`). To re-read an existing CBOM:

```bash
crypto-inspector risk-score pilot-out/cbom.cdx.json
```

Columns are asset type, algorithm, location, quantum vulnerability, NIST status,
harvest-now-decrypt-later exposure, and recommended action. Walk the customer
through **the harvest-now column first** — it is the one that changes budget
conversations.

### 4.4 CLASSIFY — compliance posture

```bash
crypto-inspector compliance-check \
  --framework nist,cnsa,fips \
  pilot-out/cbom.cdx.json
```

Use exactly the ids the customer named in precondition 2. Reporting on an
unrequested regime reads as upselling and invites a scope argument.

### 4.5 PRIORITIZE + PLAN — roadmap and evidence

```bash
crypto-inspector scan <customer-repo> \
  --compliance nist,cnsa \
  --evidence pilot-out/evidence.jsonl \
  --roadmap pilot-out/roadmap.json \
  --daily-rate <customer-rate>
```

- `--daily-rate` is the customer's blended engineer-day cost. **Ask them for
  it**; a default in a customer-facing artifact is a pricing opinion they did
  not agree to.
- `--roadmap` emits the sequenced migration plan.
- `--evidence` emits the hash-chained ledger.

Optional standing control, if the customer wants the finding to persist past the
pilot:

```bash
crypto-inspector scan <customer-repo> --ci-gate high
```

This is the highest-leverage artifact a pilot leaves behind: it turns a one-off
report into a build-breaking control.

### 4.6 VERIFY — read the evidence back

Hand over `pilot-out/evidence.jsonl` and show that each record commits to the
previous one, so the chain is self-verifying. The customer can check it without
trusting Q-Trust. That property is the commercial thesis, and the pilot is where
the customer first feels it rather than reads about it.

### 4.7 ATTEST (optional) — anchor the manifest

Only with explicit written authorisation, because it writes to a public chain.

Rehearse locally first, against anvil — never against a live network:

```bash
export QTRUST_DEPLOYER_PRIVATE_KEY=<anvil-dev-key>
export QTRUST_BASE_SEPOLIA_RPC=http://127.0.0.1:8545
python pilot/run_pilot.py
```

`pilot/run_pilot.py` walks six steps: scan → register CBOM → quantum threat
analysis → planner ranking → vendor attestation/migration/audit → verification.
It **refuses to run** without `QTRUST_DEPLOYER_PRIVATE_KEY`, by design, because
it can be pointed at a public RPC. A real customer attestation targets Base
Sepolia (testnet) unless mainnet has been separately approved. Mainnet requires
explicit approval and independent security review — see
`REMAINING_HUMAN_ACTIONS.md`.

### 4.8 MONITOR

If the customer adopts the CI gate, monitoring is their CI. If they take the
certification path, monitoring is the paid product. A pilot does not include
monitoring; say so plainly rather than implying it.

## 5. Suggested agenda

| Day | Activity | Output |
|---|---|---|
| 0 | Scope call; confirm estate, frameworks, storage, host authorisation | Signed scope |
| 1 | DISCOVER + INVENTORY (source, then hosts) | `cbom.cdx.json`, `findings.sarif` |
| 2 | CLASSIFY, PRIORITIZE, PLAN | `roadmap.json`, `evidence.jsonl` |
| 3 | Readout to sponsor and technical contact; CI-gate handover | Readout, gate PR |

Three days is a realistic envelope for a single mid-size estate. If discovery
overruns, the estate was under-scoped — say that rather than compressing the
readout.

## 6. Success criteria

| # | Criterion | Measured as |
|---|---|---|
| 1 | CBOM covers the agreed estate with no silent exclusions | Every `--no-*` flag used is listed in the readout |
| 2 | Technical contact agrees the inventory is correct | Explicit sign-off sentence in the readout |
| 3 | At least one finding was **not** already known to the customer | Count stated; zero is a legitimate but negative result |
| 4 | Roadmap costed in the customer's own day rate | Readout shows the supplied rate |
| 5 | Customer can verify the ledger without Q-Trust | Run independently by them or by us |
| 6 | Customer states a next step | Written |

Criterion 3 is the honest one. If the pilot surfaces nothing new, the readout
says exactly that. Better to lose the deal than to dress a null result as
insight.

## 7. Failure modes

| Symptom | Likely cause | Action |
|---|---|---|
| Zero findings in a repo known to use crypto | Scanner misses the idiom | Report as a **tooling defect**, not a clean estate; file it |
| `crypto-inspector: command not found` | Not installed | `pip install -e inspector/` |
| `Refusing to run: set QTRUST_DEPLOYER_PRIVATE_KEY` | Working as designed | Export a key valid **only** for the target network |
| Scan runs very long | Binaries in the estate | Re-scope with `--no-binaries`; record the exclusion |
| Host scan cannot connect | Firewall, or host out of scope | **Stop.** Verify authorisation before retrying |
| Customer objects to the on-chain step | Privacy concern | Expected and correct; the ledger alone satisfies VERIFY |

## 8. Data handling

- **Source stays in the customer's environment** unless they send it.
- **On-chain artifacts are hashes only.** State this explicitly; it answers the
  most common objection.
- **The evidence ledger is the customer's artifact.** Give them the file; retain
  nothing beyond what the engagement letter permits.
- **No credentials in commands.** `QTRUST_DEPLOYER_PRIVATE_KEY` and
  `QTRUST_VC_ISSUER_KEY` come from the environment — never a shell history, a
  script, or a readout.
- Delete `pilot-out/` from any machine that is not the customer's once the
  readout is delivered, unless the engagement says otherwise.

## 9. What this playbook does not claim

- **No external organisation has run this pilot.** Procedures are verified
  against this repository; behaviour on a real customer estate is
  `REQUIRES EXTERNAL VALIDATION`.
- **No conversion outcome is known.** Whether a pilot converts to a Validity
  Report or Certification is a hypothesis (`BUSINESS_MODEL.md` §4), not a
  result.
- **Pricing is a published hypothesis**, not a cleared price point.
- **§5 timings are planning assumptions**, not measured durations on customer
  estates.

## 10. After the pilot

| Customer response | Next step |
|---|---|
| Adopts the CI gate | Leave the gate PR; track as adoption, not revenue |
| Wants the readiness number defended to a board | Scope a **Validity Report** |
| Wants an annual, externally verifiable record | Scope **Certification** |
| Declines | Record why — a recorded "no" beats an unrecorded maybe |

Whatever the outcome, write it into the state file. The pipeline's value to an
investor is the record of what happened, not the plan for what might.
