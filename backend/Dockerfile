# syntax=docker/dockerfile:1.6
# Q-Trust backend image — runs the API server, indexer, and webhook fan-out.
#
# IMPORTANT: build context must be the repository root (the image bundles the
# Python inspector package):
#   docker build -f backend/Dockerfile -t qtrust-backend .
#   docker run -p 3001:3001 --env-file .env qtrust-backend
#
# Webhook fan-out is owned by the API indexer process; there is no separate
# webhook worker entrypoint in this image.

# Node 22, not 20: undici 8.x — pulled in transitively by Fastify 5 — calls
# zlib.createZstdDecompress(...).bind(...) at module load, and that API only
# exists on Node >= 22.15. On Node 20 every process that imports undici dies
# with `TypeError: Cannot read properties of undefined (reading 'bind')`, which
# is what failed the CI Frontend Build job. Same Debian release (bookworm), so
# the apt and venv layers below are unaffected by the bump.
#
# QT-94: pinned by digest so a re-tagged base image cannot silently change the
# build. To move it, resolve the new digest with
#   docker buildx imagetools inspect node:22-bookworm-slim
# and update the tag AND digest together (the tag keeps the intent readable).
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS base
WORKDIR /app

# Install tini and curl for signal handling and healthchecks.
RUN apt-get update \
    && apt-get install -y --no-install-recommends curl tini ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# ---- deps ----
# Audit M-8: two dep trees — full (with devDependencies) for the build stage,
# production-only for the runtime image so dev-only binaries (tsx/esbuild,
# vitest workers) are not shipped to production.
FROM base AS deps
COPY backend/package.json backend/package-lock.json ./
RUN npm ci

# ---- prod-deps ----
FROM base AS prod-deps
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev

# ---- build ----
FROM deps AS build
COPY backend/tsconfig.json ./
COPY backend/src/ ./src/
COPY backend/scripts/ ./scripts/
# Type-check + emit JS to dist/ — fail hard on build errors
RUN npm run build

# ---- runtime ----
FROM base AS runtime
ENV NODE_ENV=production
ENV PORT=3001

# python3 runs the cryptographic inspector shelled out to by /v1/scan/* routes.
# QT-94: wget was only a "healthcheck fallback" and the HEALTHCHECK below uses
# curl, which is already installed in the base stage — dropping it removes an
# unused network client from the runtime image.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-pip python3-venv \
    && rm -rf /var/lib/apt/lists/*

# Install the inspector into a dedicated venv so `QTRUST_INSPECTOR_PYTHON`
# resolves for any user (including the non-root runtime user below) without
# violating PEP 668 via --break-system-packages.
#
# The optional ML extras (numpy + CPU-only torch) power the GPU-bridge
# side-channel and anomaly models. CPU wheels run the sub-MB model files fine
# and avoid the multi-GB CUDA wheel set. Model weights are copied to
# /opt/qtrust-models before the source tree is discarded.
COPY inspector/ /inspector/
# Install from the uv-compiled locks (production pins + ML delta with CPU
# torch) so the runtime image is reproducible — previously numpy/torch
# floated to latest. Regenerate: see inspector/requirements-ml.lock.
RUN python3 -m venv /opt/inspector-venv \
    && /opt/inspector-venv/bin/pip install --no-cache-dir \
        -r /inspector/requirements.lock -r /inspector/requirements-ml.lock \
        --extra-index-url https://download.pytorch.org/whl/cpu \
    && /opt/inspector-venv/bin/pip install --no-cache-dir --no-deps /inspector \
    && mkdir -p /opt/qtrust-models \
    && cp /inspector/anomaly_model.pt /inspector/side_channel_model.pt /inspector/side_channel_model_real.pt /opt/qtrust-models/ \
    && rm -rf /inspector

EXPOSE 3001

ENV QTRUST_INSPECTOR_PYTHON=/opt/inspector-venv/bin/python3
ENV QTRUST_SIDE_CHANNEL_MODEL=/opt/qtrust-models/side_channel_model.pt
ENV QTRUST_ANOMALY_MODEL=/opt/qtrust-models/anomaly_model.pt

# Run as non-root for security
RUN groupadd -r qtrust && useradd -r -g qtrust -m qtrust

# Audit L-9: create + chown the default evidence-chain directory so the
# non-root runtime user can persist /var/lib/qtrust/evidence_chain.jsonl
# (previously mkdir failed with EACCES and the chain silently degraded to
# in-memory only, losing all evidence on restart).
# The scan root exists even when no host volume is mounted (Render deploys).
RUN mkdir -p /var/lib/qtrust /workspace/projects \
    && chown -R qtrust:qtrust /var/lib/qtrust /workspace/projects

# Copy PRODUCTION node_modules and built JS only — no devDependencies in the
# runtime image (audit M-8), no source code.
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# Embedded-planner ONNX assets (Mission 4.1 fix): planner-embedded.ts reads
# assets/planner/manifest.json at import time and fails closed on mismatch.
# Without this COPY the container api crash-loops (ENOENT) — the assets
# exist in the repo but were never bundled into the runtime image.
COPY backend/assets/planner/ ./assets/planner/
# tsc only emits .js; the indexer reads schema.sql at runtime from dist/db.
COPY backend/src/db/schema.sql ./dist/db/schema.sql
# Append-only migrations are shipped for the deployment migration runner;
# the API runtime itself never executes DDL for indexer-owned tables.
COPY backend/src/db/migrations ./dist/db/migrations
COPY --from=build /app/package.json ./package.json
# Audit QT-06: run_assurance.py and run_archive_scan.py are resolved at runtime
# from `new URL("../../scripts/…", import.meta.url)` (i.e. /app/scripts/…) and
# were never copied, so POST /v1/assurance/report and the local (non-scanner-
# service) POST /v1/scan/repo returned 503 in the published image. scan_core.py
# lands beside them because run_archive_scan.py imports it from the script
# directory; both scripts fall back to the inspector installed in the venv
# above, since /inspector and /scanner-service do not exist at the image root.
# The scanner-service/lib/qtrust_inspector stub is deliberately NOT copied — it
# would shadow the real installed package and break scan_core's imports.
COPY backend/scripts/run_inspector.py backend/scripts/gpu_bridge.py \
     backend/scripts/run_assurance.py backend/scripts/run_archive_scan.py \
     ./scripts/
COPY scanner-service/lib/scan_core.py ./scripts/scan_core.py
# Python-side planner utility package (quantum resource estimator) consumed by
# the GPU bridge's `quantum-estimate` subcommand. The bridge resolves it from a
# /planner directory at the container root, so it must be copied there.
COPY planner/qtrust_planner /planner/qtrust_planner

RUN chown -R qtrust:qtrust /app
USER qtrust

# QT-77: the container healthcheck is a LIVENESS probe only. /ready gates on
# Postgres, Redis, RPC and indexer lag; using it here made a public-RPC blip
# restart a live process. Orchestrators should use /ready for readiness.
# Shell form so ${PORT} expands; match the server's empty/0 -> 3001 fallback.
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD port="${PORT:-3001}"; [ "$port" != "0" ] || port=3001; \
        curl -fsS "http://localhost:${port}/health" || exit 1

# tini reaps zombies and forwards signals correctly to Node.
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/server.js"]
