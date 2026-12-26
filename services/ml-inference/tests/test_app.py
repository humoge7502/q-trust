"""Contract tests for the ml-inference service (D-09).

These tests never download or load a model. The service's heavy runtime
dependencies (transformers / onnxruntime / torch / numpy) are imported lazily
inside the inference path, so importing ``app`` only needs fastapi + pydantic.
``QTRUST_ML_LAZY_LOAD=1`` skips model loading in the lifespan hook.
"""
from __future__ import annotations

import importlib.util
import sys
from pathlib import Path
from types import ModuleType

import pytest
from fastapi.testclient import TestClient

APP_PATH = Path(__file__).resolve().parent.parent / "app.py"
MODEL_ID = "KRISHNAPURI/q-trust-crypto-detector"
PINNED_REVISION = "0123456789abcdef0123456789abcdef01234567"

_ENV_DEFAULTS = {
    "QTRUST_CODEBERT_MODEL_ID": MODEL_ID,
    "QTRUST_CODEBERT_REVISION": "main",
    "QTRUST_CODEBERT_TEMPERATURE": "1.841566",
    "QTRUST_CODEBERT_THRESHOLD": "0.50",
    "QTRUST_CODEBERT_MAX_LENGTH": "256",
    "QTRUST_ML_API_KEY": "",
    "QTRUST_CODEBERT_ONNX_FILE": "onnx/model.onnx",
    "QTRUST_CODEBERT_ONNX_SHA256": "",
    "QTRUST_CODEBERT_ONNX_PATH": "",
    "QTRUST_HF_CACHE_DIR": "/tmp/hf-cache",
    "QTRUST_ML_STRICT": "0",
    "QTRUST_ML_ENV": "development",
    "QTRUST_ML_LAZY_LOAD": "1",
}


def load_service(monkeypatch: pytest.MonkeyPatch, **overrides: str) -> ModuleType:
    """Import app.py fresh with a fully controlled environment."""
    env = {**_ENV_DEFAULTS, **overrides}
    for key, value in env.items():
        monkeypatch.setenv(key, value)
    spec = importlib.util.spec_from_file_location("ml_inference_app_under_test", APP_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    # Pydantic resolves postponed annotations (request models) through
    # sys.modules, so register the fresh module before executing it.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def test_health_exposes_honest_v4_contract(monkeypatch: pytest.MonkeyPatch) -> None:
    module = load_service(monkeypatch)
    with TestClient(module.app) as client:
        res = client.get("/health")

    assert res.status_code == 200
    body = res.json()
    assert body["status"] == "degraded"  # lazy-load: model intentionally not loaded
    assert body["loaded"] is False
    assert body["model_id"] == MODEL_ID
    assert body["model_revision"] == "main"
    assert body["temperature"] == pytest.approx(1.841566)
    assert body["threshold"] == pytest.approx(0.50)
    assert "ensemble" in body["ml_alone_note"]
    assert "temperature-scaled" in body["ml_alone_note"]
    assert body["config_issues"] == []
    assert body["onnx_sha256"] is None


def test_non_strict_without_api_key_allows_anonymous_auth(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    module = load_service(monkeypatch)
    with TestClient(module.app) as client:
        res = client.post("/predict", json={"code": "rsa.generate_private_key(2048)"})

    # Auth passes in non-strict dev mode; lazy-loaded model is unavailable.
    assert res.status_code == 503
    assert "not loaded" in res.json()["detail"]


def test_configured_api_key_rejects_missing_or_wrong_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    module = load_service(monkeypatch, QTRUST_ML_API_KEY="service-secret")
    with TestClient(module.app) as client:
        missing = client.post("/predict", json={"code": "x = 1"})
        wrong = client.post(
            "/predict",
            json={"code": "x = 1"},
            headers={"x-api-key": "not-the-secret"},
        )
        # Correct key passes auth and reaches the (unloaded) model.
        right = client.post(
            "/predict",
            json={"code": "x = 1"},
            headers={"x-api-key": "service-secret"},
        )

    assert missing.status_code == 401
    assert wrong.status_code == 401
    assert right.status_code == 503


def test_strict_mode_fails_closed_without_api_key(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    module = load_service(monkeypatch, QTRUST_ML_STRICT="1")
    with TestClient(module.app) as client:
        res = client.post(
            "/predict",
            json={"code": "x = 1"},
            headers={"x-api-key": "anything"},
        )
        health = client.get("/health")

    assert res.status_code == 503
    assert "QTRUST_ML_API_KEY" in res.json()["detail"]
    issues = health.json()["config_issues"]
    assert any("QTRUST_ML_API_KEY" in item for item in issues)
    assert any("QTRUST_CODEBERT_REVISION" in item for item in issues)


def test_production_env_implies_strict_config_checks(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    module = load_service(monkeypatch, QTRUST_ML_ENV="production")
    assert module.STRICT is True
    issues = module.config_issues()
    assert len(issues) == 2


def test_strict_pinned_configuration_has_no_issues(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    module = load_service(
        monkeypatch,
        QTRUST_ML_STRICT="1",
        QTRUST_ML_API_KEY="service-secret",
        QTRUST_CODEBERT_REVISION=PINNED_REVISION,
    )
    assert module.config_issues() == []

    with TestClient(module.app) as client:
        rejected = client.post("/predict", json={"code": "x = 1"})
        accepted = client.post(
            "/predict",
            json={"code": "x = 1"},
            headers={"x-api-key": "service-secret"},
        )

    assert rejected.status_code == 401
    assert accepted.status_code == 503  # auth passed; model not loaded (lazy)


def test_batch_endpoint_enforces_the_same_auth(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    module = load_service(
        monkeypatch,
        QTRUST_ML_STRICT="1",
        QTRUST_ML_API_KEY="service-secret",
        QTRUST_CODEBERT_REVISION=PINNED_REVISION,
    )
    with TestClient(module.app) as client:
        rejected = client.post("/predict/batch", json={"items": [{"code": "x = 1"}]})
        accepted = client.post(
            "/predict/batch",
            json={"items": [{"code": "x = 1"}]},
            headers={"x-api-key": "service-secret"},
        )

    assert rejected.status_code == 401
    assert accepted.status_code == 503


def test_request_validation_bounds(monkeypatch: pytest.MonkeyPatch) -> None:
    module = load_service(
        monkeypatch,
        QTRUST_ML_STRICT="1",
        QTRUST_ML_API_KEY="service-secret",
        QTRUST_CODEBERT_REVISION=PINNED_REVISION,
    )
    headers = {"x-api-key": "service-secret"}
    with TestClient(module.app) as client:
        empty_code = client.post("/predict", json={"code": ""}, headers=headers)
        empty_batch = client.post("/predict/batch", json={"items": []}, headers=headers)
        too_many = client.post(
            "/predict/batch",
            json={"items": [{"code": "x = 1"}] * 65},
            headers=headers,
        )

    assert empty_code.status_code == 422
    assert empty_batch.status_code == 422
    assert too_many.status_code == 422


def test_temperature_scaling_uses_v4_calibration(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    module = load_service(monkeypatch)
    # logits [0, TEMPERATURE] -> scaled [0, 1] -> sigmoid(1) = 0.7310585786...
    probability = module._softmax_calibrated([0.0, module.TEMPERATURE])
    assert probability == pytest.approx(0.7310585786, rel=1e-6)
    assert module.TEMPERATURE == pytest.approx(1.841566)
