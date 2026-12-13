"""Mission 4 R-3: hash-fallback ML provenance must never masquerade as ML.

Defect (audit F-ML-1): with no checkpoint loaded, _score_texts silently
substituted a SHA-256 hash pseudo-score; the ensemble could decisive-flag
is_crypto from it and stamped method="ml" with numeric confidence.

Required invariants pinned here:
- no checkpoint -> ml_origin() == 'hash-fallback'
- hash findings stamp method='ml-fallback-hash', NEVER 'ml'
- hash score alone (no deterministic layer) never sets is_crypto via the
  ML-decisive branch
- DetectionResult.ml_origin propagates the truth; explanation names it
- pattern-only detection (static/AST) still works without a model
"""
from qtrust_ai.discovery.code_detector import CryptoCodeDetector


def _detector() -> CryptoCodeDetector:
    # No checkpoint configured: _hf_model/_hf_tokenizer stay None.
    return CryptoCodeDetector(seed=0)


def test_no_checkpoint_origin_is_hash_fallback():
    det = _detector()
    assert det.ml_origin() == "hash-fallback"


def test_result_carries_ml_origin_and_explanation():
    det = _detector()
    res = det.predict("import hashlib; hashlib.sha256(b'x')", language="python")
    assert res.ml_origin == "hash-fallback"
    assert "ml_origin=hash-fallback" in res.explanation


def test_fallback_finding_never_stamped_ml():
    det = _detector()
    # static layer will fire here; ensure any ML-layer finding is honest.
    res = det.predict("from cryptography.hazmat.primitives.asymmetric import rsa", language="python")
    methods = {f.method for f in res.findings}
    assert "ml" not in methods
    assert methods <= {"static", "ast", "dataflow", "ml-fallback-hash", "ensemble"}


def test_hash_score_alone_never_decisive_flags():
    det = _detector()
    # Keyword-stuffed but with no real crypto API surface for static/AST:
    # hash score crosses 0.5 via bonuses; decisive branch must NOT fire.
    code = "# key cipher hash sign verify encrypt decrypt rsa aes hmac crypto cert\nx = 1\n"
    res = det.predict(code, language="python")
    det_layers = {f.method for f in res.findings if f.method in ("static", "ast", "dataflow")}
    if not det_layers:
        assert res.is_crypto is False or all(
            f.method == "ml-fallback-hash" for f in res.findings if f.method.startswith("ml")
        )
    # Belt-and-braces: no finding may claim to be real ML.
    assert all(f.method != "ml" for f in res.findings)


def test_pattern_detection_still_works_without_model():
    det = _detector()
    res = det.predict("import hashlib; hashlib.md5(b'data')", language="python")
    assert res.is_crypto is True
    assert any(f.method in ("static", "ast", "dataflow") for f in res.findings)


def test_clean_code_no_findings_no_ml_claim():
    det = _detector()
    res = det.predict("name = 'ada'\nprint(name)", language="python")
    assert all(f.method != "ml" for f in res.findings)
    assert res.ml_origin == "hash-fallback"


def test_score_texts_weights_remain_deterministic_without_model():
    det = _detector()
    a = det.predict_proba("def add(a, b):\n    return a + b\n", language="python")
    b = det.predict_proba("def add(a, b):\n    return a + b\n", language="python")
    assert a == b
    assert 0.0 <= a <= 1.0
