FROM ollama/ollama:latest AS ollama_bin

FROM node:24-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    PYTHONUNBUFFERED=1 \
    PIP_NO_CACHE_DIR=1 \
    OLLAMA_MODELS=/app/ollama_models

COPY --from=ollama_bin /bin/ollama /usr/local/bin/ollama

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 python3-venv python3-pip python3-dev \
    ffmpeg espeak-ng libsndfile1 build-essential git curl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY speech/requirements.txt ./speech/
RUN python3 -m venv .venv \
  && .venv/bin/pip install --upgrade pip \
  && .venv/bin/pip install -r speech/requirements.txt

COPY . .

VOLUME ["/app/data", "/app/speech/models", "/app/ollama_models"]

CMD ["node", "src/start.ts"]
