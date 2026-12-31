FROM python:3.13-slim
# Pinned to 3.13: onnxruntime==1.20.1 and numpy==2.2.1 publish wheels only
# up to cp313, so 3.14/3.15 would force a source build and break the image.

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    QTRUST_CODEBERT_MODEL_ID=KRISHNAPURI/q-trust-crypto-detector \
    QTRUST_CODEBERT_TEMPERATURE=1.841566 \
    QTRUST_CODEBERT_THRESHOLD=0.50 \
    QTRUST_HF_CACHE_DIR=/tmp/hf-cache

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py .

RUN useradd -m -u 10001 mluser \
    && mkdir -p /tmp/hf-cache \
    && chown -R mluser /tmp/hf-cache
USER mluser

EXPOSE 8010

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8010"]
