FROM node:24-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    OLLAMA_MODELS=/app/ollama_models

ARG CPU_ONLY=false

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-venv python3-pip python3-dev \
    ffmpeg espeak-ng libsndfile1 build-essential git curl ca-certificates zstd \
  && curl -fsSL https://ollama.com/install.sh | sh \
  && if [ "$CPU_ONLY" = "true" ]; then rm -rf /usr/local/lib/ollama/cuda* /usr/local/lib/ollama/rocm*; fi \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY speech/requirements.txt ./speech/
RUN python3 -m venv .venv \
  && .venv/bin/pip install --upgrade pip \
  && .venv/bin/pip install -r speech/requirements.txt pillow

COPY . .

VOLUME ["/app/data", "/app/speech/models", "/app/ollama_models"]

CMD ["node", "src/start.ts"]
