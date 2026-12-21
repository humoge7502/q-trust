"""
Stage 2 — Q-Trust CodeBERTa v4 ONNX Inference Microservice.

Serves the clean, leakage-audited CodeBERTa v4 checkpoint
(`KRISHNAPURI/q-trust-crypto-detector`, clean held-out F1 0.9205 de-duplicated)
with post-hoc temperature calibration (T = 1.2142).

Never confuses the legacy v1 checkpoint (`KRISHNAPURI/q-trust-codebert`,
87.6% eval-path overlap) with the production v4 model.
"""
from __future__ import annotations

import hmac
import math
import os
from contextlib import asynccontextmanager
from typing import Any

from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

MODEL_ID = os.environ.get("QTRUST_CODEBERT_MODEL_ID", "KRISHNAPURI/q-trust-crypto-detector")
MODEL_REVISION = os.environ.get("QTRUST_CODEBERT_REVISION", "main")
TEMPERATURE = float(os.environ.get("QTRUST_CODEBERT_TEMPERATURE", "1.2142"))
THRESHOLD = float(os.environ.get("QTRUST_CODEBERT_THRESHOLD", "0.50"))
MAX_LENGTH = int(os.environ.get("QTRUST_CODEBERT_MAX_LENGTH", "256"))
API_KEY = os.environ.get("QTRUST_ML_API_KEY", "")

_state: dict[str, Any] = {
    "loaded": False,
    "runtime": "uninitialized",
    "tokenizer": None,
    "session": None,
    "model": None,
    "error": None,
}


def _load_model() -> None:
    """Attempt to load ONNX Runtime first, then PyTorch transformers."""
    onnx_path = os.environ.get("QTRUST_CODEBERT_ONNX_PATH", "")
    try:
        from transformers import AutoTokenizer  # type: ignore

        tokenizer = AutoTokenizer.from_pretrained(MODEL_ID, revision=MODEL_REVISION)
        _state["tokenizer"] = tokenizer

        if onnx_path and os.path.isfile(onnx_path):
            import onnxruntime as ort  # type: ignore

            _state["session"] = ort.InferenceSession(
                onnx_path,
                providers=["CUDAExecutionProvider", "CPUExecutionProvider"],
            )
            _state["runtime"] = "onnxruntime"
            _state["loaded"] = True
            return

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
    version="1.0.0",
    lifespan=lifespan,
)


class ClassifyRequest(BaseModel):
    code: str = Field(..., min_length=1, max_length=65536)
    filename: str | None = Field(default=None, max_length=260)


class BatchClassifyRequest(BaseModel):
    items: list[ClassifyRequest] = Field(..., min_length=1, max_length=64)


def _check_auth(x_api_key: str | None) -> None:
    if not API_KEY:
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
        "runtime": _state["runtime"],
    }


@app.get("/health")
def health() -> dict[str, Any]:
    return {
        "status": "ok" if _state["loaded"] else "degraded",
        "loaded": _state["loaded"],
        "model_id": MODEL_ID,
        "runtime": _state["runtime"],
        "temperature": TEMPERATURE,
        "threshold": THRESHOLD,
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
