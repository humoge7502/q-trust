FROM python:3.11-slim

WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    QTRUST_CODEBERT_MODEL_ID=KRISHNAPURI/q-trust-crypto-detector \
    QTRUST_CODEBERT_TEMPERATURE=1.2142 \
    QTRUST_CODEBERT_THRESHOLD=0.50

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app.py .

RUN useradd -m -u 10001 mluser
USER mluser

EXPOSE 8010

CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8010"]
