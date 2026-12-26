"""
Stage 2 — Q-Trust CodeBERTa v4 Inference Microservice.

Serves the clean, leakage-audited CodeBERTa v4 checkpoint
(`KRISHNAPURI/q-trust-crypto-detector`, clean held-out ensemble F1 0.9205
de-duplicated; ML-alone F1 ~0.9047) with v4's own post-hoc temperature
calibration (T = 1.841566 — see `qtrust_ai/artifacts/calibration_v4.json`).

Honesty notes:
  * The v1-era temperature (1.2142, `calibration.json`) belonged to the legacy
    `q-trust-codebert` checkpoint and must NOT be applied to v4.
  * Even at the v4 temperature the calibrated ECE is ~0.39, so the service
    reports "temperature-scaled", not "production-calibrated".
  * The documented 0.9205 F1 is the deterministic+transformer ENSEMBLE metric;
    this service runs the transformer alone. Health reports `ml_alone_note`.

Deployment:
  * Set `QTRUST_CODEBERT_ONNX_PATH` to a local `model.onnx`, or leave it empty
    and let the service fetch `onnx/model.onnx` from the HF repo at startup.
  * Pin `QTRUST_CODEBERT_REVISION` to a commit SHA in production and set
    `QTRUST_ML_STRICT=1` (or `QTRUST_ML_ENV=production`) to fail closed on an
    unpinned revision or missing API key.
"""
from __future__ import annotations

import hashlib
import hmac
import math
import os
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

MODEL_ID = os.environ.get("QTRUST_CODEBERT_MODEL_ID", "KRISHNAPURI/q-trust-crypto-detector")
MODEL_REVISION = os.environ.get("QTRUST_CODEBERT_REVISION", "main")
# v4 calibration (qtrust_ai/artifacts/calibration_v4.json), NOT the v1 1.2142.
TEMPERATURE = float(os.environ.get("QTRUST_CODEBERT_TEMPERATURE", "1.841566"))
THRESHOLD = float(os.environ.get("QTRUST_CODEBERT_THRESHOLD", "0.50"))
MAX_LENGTH = int(os.environ.get("QTRUST_CODEBERT_MAX_LENGTH", "256"))
API_KEY = os.environ.get("QTRUST_ML_API_KEY", "")
ONNX_FILE = os.environ.get("QTRUST_CODEBERT_ONNX_FILE", "onnx/model.onnx")
ONNX_SHA256 = os.environ.get("QTRUST_CODEBERT_ONNX_SHA256", "").strip().lower()
STRICT = (
    os.environ.get("QTRUST_ML_STRICT", "0") == "1"
    or os.environ.get("QTRUST_ML_ENV", "development") == "production"
)

_state: dict[str, Any] = {
    "loaded": False,
    "runtime": "uninitialized",
    "tokenizer": None,
    "session": None,
    "model": None,
    "error": None,
    "model_revision": MODEL_REVISION,
    "onnx_sha256": None,
}


def config_issues() -> list[str]:
    """Fail-closed production configuration checks."""
    issues: list[str] = []
    if not STRICT:
        return issues
    if MODEL_REVISION == "main" or len(MODEL_REVISION) < 7:
        issues.append(
            "QTRUST_CODEBERT_REVISION must be pinned to a commit SHA in production (not 'main')"
        )
    if not API_KEY:
        issues.append("QTRUST_ML_API_KEY must be set in production (auth is fail-closed)")
    return issues


def _sha256_file(path: str) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def _resolve_onnx_path() -> str:
    """Use the explicit path, else fetch onnx/model.onnx from the HF repo."""
    explicit = os.environ.get("QTRUST_CODEBERT_ONNX_PATH", "").strip()
    if explicit:
        return explicit if os.path.isfile(explicit) else ""
    try:
        from huggingface_hub import hf_hub_download  # type: ignore

        return hf_hub_download(
            repo_id=MODEL_ID,
            filename=ONNX_FILE,
            revision=MODEL_REVISION,
            cache_dir=os.environ.get("QTRUST_HF_CACHE_DIR", "/tmp/hf-cache"),
        )
    except Exception:  # noqa: BLE001
        return ""


def _load_model() -> None:
    """Load ONNX Runtime (preferred). Optional PyTorch fallback. Fail-closed config."""
    issues = config_issues()
    if issues:
        _state["loaded"] = False
        _state["runtime"] = "config_invalid"
        _state["error"] = "; ".join(issues)
        return
    try:
        from transformers import AutoTokenizer  # type: ignore

        tokenizer = AutoTokenizer.from_pretrained(MODEL_ID, revision=MODEL_REVISION)
        _state["tokenizer"] = tokenizer

        onnx_path = _resolve_onnx_path()
        if onnx_path and os.path.isfile(onnx_path):
            digest = _sha256_file(onnx_path)
            if ONNX_SHA256 and digest != ONNX_SHA256:
                raise RuntimeError(
                    f"ONNX model SHA-256 mismatch: expected {ONNX_SHA256}, got {digest}"
                )
            import onnxruntime as ort  # type: ignore

            _state["session"] = ort.InferenceSession(
                onnx_path,
                providers=["CUDAExecutionProvider", "CPUExecutionProvider"],
            )
            _state["runtime"] = "onnxruntime"
            _state["onnx_sha256"] = digest
            _state["loaded"] = True
            return

        # Optional fallback — only works when torch is installed.
        from transformers import AutoModelForSequenceClassification  # type: ignore

        model = AutoModelForSequenceClassification.from_pretrained(
            MODEL_ID, revision=MODEL_REVISION
        )
        model.eval()
        _state["model"] = model
        _state["runtime"] = "pytorch"
        _state["loaded"] = True
    except Exception as exc:  # noqa: BLE001
        _state["loaded"] = False
        _state["runtime"] = "unavailable"
        _state["error"] = str(exc)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    if os.environ.get("QTRUST_ML_LAZY_LOAD", "0") != "1":
        _load_model()
    yield


app = FastAPI(
    title="Q-Trust CodeBERTa v4 Inference Service",
    version="1.1.0",
    lifespan=lifespan,
)


class ClassifyRequest(BaseModel):
    code: str = Field(..., min_length=1, max_length=65536)
    filename: str | None = Field(default=None, max_length=260)


class BatchClassifyRequest(BaseModel):
    items: list[ClassifyRequest] = Field(..., min_length=1, max_length=64)


def _check_auth(x_api_key: str | None) -> None:
    if not API_KEY:
        if STRICT:
            raise HTTPException(
                status_code=503,
                detail="ML service is misconfigured: QTRUST_ML_API_KEY is required in production",
            )
        return
    if not x_api_key or not hmac.compare_digest(x_api_key, API_KEY):
        raise HTTPException(status_code=401, detail="Invalid or missing ML service API key")


def _softmax_calibrated(logits: list[float]) -> float:
    scaled = [v / TEMPERATURE for v in logits]
    m = max(scaled)
    exps = [math.exp(v - m) for v in scaled]
    total = sum(exps)
    return exps[1] / total if len(exps) >= 2 and total > 0 else 0.0


def _infer_one(code: str) -> dict[str, Any]:
    if not _state["loaded"]:
        raise HTTPException(
            status_code=503,
            detail=f"CodeBERTa model not loaded: {_state['error'] or 'unavailable'}",
        )
    tok = _state["tokenizer"]
    if _state["runtime"] == "onnxruntime":
        import numpy as np  # type: ignore

        enc = tok(
            code,
            truncation=True,
            max_length=MAX_LENGTH,
            padding="max_length",
            return_tensors="np",
        )
        outputs = _state["session"].run(
            None,
            {
                "input_ids": enc["input_ids"].astype(np.int64),
                "attention_mask": enc["attention_mask"].astype(np.int64),
            },
        )
        logits = outputs[0][0].tolist()
    else:
        import torch  # type: ignore

        enc = tok(code, truncation=True, max_length=MAX_LENGTH, return_tensors="pt")
        with torch.no_grad():
            logits = _state["model"](**enc).logits[0].tolist()

    prob = round(_softmax_calibrated(logits), 6)
    return {
        "uses_crypto": prob >= THRESHOLD,
        "probability": prob,
        "threshold": THRESHOLD,
        "temperature": TEMPERATURE,
        "model_id": MODEL_ID,
        "model_revision": _state["model_revision"],
        "runtime": _state["runtime"],
    }


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok" if _state["loaded"] else "degraded",
        "loaded": _state["loaded"],
        "model_id": MODEL_ID,
        "model_revision": MODEL_REVISION,
        "runtime": _state["runtime"],
        "temperature": TEMPERATURE,
        "threshold": THRESHOLD,
        "ml_alone_note": (
            "This service runs the transformer alone; the published 0.9205 F1 is the "
            "deterministic+transformer ensemble metric (ML-alone ~0.9047). Temperature "
            "is from calibration_v4.json (ECE ~0.39 — temperature-scaled, not production-calibrated)."
        ),
        "onnx_sha256": _state["onnx_sha256"],
        "config_issues": config_issues(),
        "error": _state["error"],
    }


@app.post("/predict")
def predict(req: ClassifyRequest, x_api_key: str | None = Header(default=None)) -> dict[str, Any]:
    _check_auth(x_api_key)
    res = _infer_one(req.code)
    if req.filename:
        res["filename"] = req.filename
    return res


@app.post("/predict/batch")
def predict_batch(
    req: BatchClassifyRequest, x_api_key: str | None = Header(default=None)
) -> dict[str, Any]:
    _check_auth(x_api_key)
    results = []
    for item in req.items:
        r = _infer_one(item.code)
        if item.filename:
            r["filename"] = item.filename
        results.append(r)
    return {"results": results, "count": len(results)}
