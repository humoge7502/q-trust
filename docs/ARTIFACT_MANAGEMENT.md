# Artifact management

## Scope and baseline

Phase 2 of the repository cleanup inventories tracked files of **1 MiB or
larger** (1,048,576 bytes inclusive) by path, Git blob ID, exact uncompressed
size and category. The baseline for this review is commit
`4fef3c47aa38f0285ea6559865c70a0b48799ccf` (Phase 1 merged).

The initial inventory had 49 large paths. Two duplicate rendered marketing
videos occupied 34,740,934 bytes (33.13 MiB) in addition to their canonical
frontend copies. Those two paths are removed; the other 47 large files remain.

| Category | Retained paths | Bytes | Reason to retain |
| --- | ---: | ---: | --- |
| Packaged model | 2 | 2,201,950 | Independent backend and planner-service deployments; parity and model provenance |
| Benchmark corpus | 7 | 51,038,103 | Existing vendored benchmark inputs; preserve research reproducibility until retrieval is verified |
| Deployed media | 15 | 84,784,899 | Existing public frontend media; audit usage and validate delivery before externalizing |
| Validation vectors | 23 | 216,315,890 | Existing ACVP vector inputs; preserve test and scientific reproducibility |
| **Total** | **47** | **354,340,842** | Inventory covers large files, not the full tree |

All other tracked files, including smaller benchmark inputs, model manifests,
poster images, composition source material and audit evidence, are unchanged.
These totals describe an uncompressed working tree; identical Git blobs are
already deduplicated by Git. Removing a duplicate path reduces checkout
materialization but does not shrink existing Git history or necessarily
reduce clone transfer size.

## Canonical launch videos

The unchanged files at these paths remain the source of truth:

| Former duplicate (now local scratch output) | Canonical file | SHA-256 |
| --- | --- | --- |
| `brag-output/brag.mp4` | `frontend/public/media/qtrust-demo.mp4` | `b0a7db3d6a4f683b46c13100aa2e5490ecc854ea8909afa919c864fb2a4d8a25` |
| `brag-output/explainer.mp4` | `frontend/public/media/qtrust-explainer.mp4` | `c6226661143bc01b8a9ce10cfd6181f83cbf6514665edfac16b83f83c4faf295` |

The frontend's existing public URLs are unchanged. Neither video is newly
generated or published by this cleanup. The historical deploy log and the
frozen submission/evidence still describe their original revisions.

To verify the original canonical bytes at the reviewed revision:

```sh
sha256sum frontend/public/media/qtrust-demo.mp4 frontend/public/media/qtrust-explainer.mp4
```

If a local render tool needs the former filenames, materialize scratch copies
from the canonical frontend files. They are now ignored:

```sh
cp frontend/public/media/qtrust-demo.mp4 brag-output/brag.mp4
cp frontend/public/media/qtrust-explainer.mp4 brag-output/explainer.mp4
```

A future legitimate re-render may change these baseline checksums; review
the replacement and update its inventory entry and provenance accordingly.
See the render workflow in `brag-output/README.md`.

## Inventory and CI policy

The versioned inventory is `scripts/large-artifacts.json`.
Run the dependency-free checker from a Git checkout:

```sh
python scripts/check_artifact_inventory.py
python -m unittest discover -s tests -p test_artifact_inventory.py
```

The checker examines staged Git object IDs and their sizes, not the current
working-tree bytes. It ignores untracked scratch files, does not dereference
submodules, and fails for unapproved, altered or stale large-artifact entries.
Git blob IDs bind the inventory to exact Git objects (not SHA-256 file
digests). For exported or fetched artifacts, use SHA-256 file digests.
A retained duplicate is reported, not automatically removed; the two
independently deployable planner ONNX copies are deliberately preserved.

The Repository Layout workflow runs this check alongside the root layout
check on PRs and main pushes. This does not replace the existing pre-commit
large-file gate, model manifest verification or any required security check.

For an intentional large-artifact change:

1. Explain purpose, owner, provenance, license, checksum, why the file must
   be tracked, lifecycle and retrieval requirements in the PR.
2. Stage the reviewed files. Generate a candidate inventory to a **temporary**
   path outside the repository:
   `python scripts/check_artifact_inventory.py --inventory > /tmp/qtrust-artifacts.json`.
3. Inspect the diff, assign a permitted category to any `needs-review` entry
   (use `approved-other` only with an explicit reviewed rationale), then copy
   the approved manifest into place and stage it.
4. Run the checker and relevant package, build and reproducibility tests.
   Do not bypass the existing pre-commit size check to add unreviewed files.

## External artifact migration gates

Moving a corpus or model to external storage is deliberately **not** part of
this PR: no release bucket, CDN or dataset destination and retention policy
has been selected by the owner. Do not remove a unique artifact until:

- The owner has approved an accessible, versioned storage destination and
  provenance/license review. Preserve frozen competition and historical
  evidence without changing their bytes.
- A manifest records immutable retrieval coordinates, byte size, SHA-256,
  origin/version/license and offline/cache behavior.
- Retrieval is non-interactive, verifies bytes before use, and fails closed on
  unavailable/corrupt data. No unreviewed executable download is introduced.
- Clean-clone CI tests demonstrate the consuming tests/benchmarks and package
  or deployment builds still work, with rollback to a known-good version.

Next candidates are the ACVP vector and benchmark corpus (largest groups),
then unused or externalizable frontend media after a reference and delivery
audit. Do not merge independent deployable model copies or change public
URLs merely to eliminate apparent duplication.
