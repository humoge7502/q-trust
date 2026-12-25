"""Shared path resolution for ML/evaluation scripts (D-10).

Large corpora and checkpoints are not checked into this repository. They live
in sibling directories by convention, or wherever the operator downloaded
them. Override with environment variables instead of editing script source:

* ``QTRUST_DATASETS_DIR`` — directory containing ``code_corpus*.json`` and
  ``planner/data``; defaults to the ``q-trust-datasets`` sibling checkout.
* ``QTRUST_CODEBERT_CHECKPOINT`` (or ``QTRUST_CODEBERT_DIR``) — v1 CodeBERT
  checkpoint directory; defaults to the ``q-trust-codebert`` sibling checkout.

Outputs always stay repo-relative (``qtrust_ai/artifacts``, ``paper/analysis``).
"""
from __future__ import annotations

import os
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent


def _env_dir(*names: str) -> Path | None:
    for name in names:
        raw = os.environ.get(name)
        if raw and raw.strip():
            return Path(raw.strip()).expanduser().resolve()
    return None


def datasets_dir() -> Path:
    override = _env_dir("QTRUST_DATASETS_DIR")
    if override is not None:
        return override
    return (REPO_ROOT.parent / "q-trust-datasets").resolve()


def dataset_path(*parts: str) -> Path:
    return datasets_dir().joinpath(*parts)


def planner_data_dir() -> Path:
    return dataset_path("planner", "data")


def codebert_checkpoint() -> Path:
    override = _env_dir("QTRUST_CODEBERT_CHECKPOINT", "QTRUST_CODEBERT_DIR")
    if override is not None:
        return override
    return (REPO_ROOT.parent / "q-trust-codebert").resolve()


def paper_analysis_dir() -> Path:
    return REPO_ROOT / "paper" / "analysis"


def display_path(path: str | os.PathLike[str]) -> str:
    """Stable artifact path: repo-relative POSIX inside the repo, else basename."""
    resolved = Path(path).resolve()
    try:
        return resolved.relative_to(REPO_ROOT).as_posix()
    except ValueError:
        return resolved.name
