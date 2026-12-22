# Single All-in-One Dockerfile for ForMesh3D Studio
# Contains: CUDA 12.4, Python 3.10 Conda Env (3daigc-api), PyTorch 2.6.0,
#           All Generative 3D Model Adapters, Headless Blender Post-processing,
#           Embedded Redis Queue, Multi-Worker FastAPI Backend (Port 7842),
#           and Next.js Web Frontend (Port 3000).
# Flow: docker build -> docker run -> open container terminal -> bash scripts/start.sh | stop.sh
# The container only stays alive (idle); services are started/stopped manually with scripts/start.sh and scripts/stop.sh.

FROM nvidia/cuda:12.4.1-devel-ubuntu22.04 AS base

# Set non-interactive debian frontend
ENV DEBIAN_FRONTEND=noninteractive
ENV PYTHONUNBUFFERED=1
ENV CUDA_HOME=/usr/local/cuda
ENV PATH=${CUDA_HOME}/bin:${PATH}
ENV LD_LIBRARY_PATH=${CUDA_HOME}/lib64:${LD_LIBRARY_PATH}
ENV TORCH_CUDA_ARCH_LIST="7.5 8.0 8.6 8.9 9.0+PTX"

# Install essential system dependencies, headless Blender, Redis, sudo, jq, unzip
RUN apt-get update && apt-get install -y --no-install-recommends \
    wget \
    curl \
    git \
    sudo \
    procps \
    psmisc \
    lsof \
    nano \
    jq \
    unzip \
    build-essential \
    cmake \
    ninja-build \
    libgl1-mesa-dev \
    libglib2.0-0 \
    libsm6 \
    libxext6 \
    libxrender-dev \
    libgomp1 \
    libegl1 \
    libegl1-mesa \
    libjpeg-dev \
    libwebp-dev \
    libgles2-mesa-dev \
    libosmesa6-dev \
    libxi6 \
    libxkbcommon-dev \
    xvfb \
    blender \
    redis-server \
    ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# Install Miniconda to /opt/conda for the persistent Conda environment
RUN wget -q https://repo.anaconda.com/miniconda/Miniconda3-latest-Linux-x86_64.sh -O miniconda.sh && \
    bash miniconda.sh -b -p /opt/conda && \
    rm miniconda.sh
ENV PATH="/opt/conda/bin:${PATH}"

# Set working directory
WORKDIR /app

# Setup proxy settings passed via build args if any
ARG http_proxy
ARG https_proxy
ARG no_proxy
ENV http_proxy=$http_proxy
ENV https_proxy=$https_proxy
ENV no_proxy=$no_proxy

# Copy dependency manifests and setup scripts first so app code changes keep heavy layers cached.
COPY package.json bun.lock ./
COPY requirements.txt requirements-models.txt ./
COPY scripts/ ./scripts/
COPY backend/scripts/ ./backend/scripts/
COPY manager.sh ./

# setup.sh builds the Agent knowledge index before the full source tree is copied.
# These sources must be present in the early dependency layer.
COPY README.md ./README.md
COPY Docs/ ./Docs/
COPY backend/data/build_knowledge.py ./backend/data/build_knowledge.py

# Install mode is declared before source acquisition so base/CPU images stay lightweight.
ARG SETUP_MODE=cuda
ARG THIRDPARTY_REPO=https://github.com/Silentzx2/ForMesh3D-ThirdParty.git
RUN case "$SETUP_MODE" in base|cpu|cuda) ;; *) echo "Invalid SETUP_MODE: $SETUP_MODE" >&2; exit 2 ;; esac && \
    if [ "$SETUP_MODE" = "cuda" ]; then \
      git config --global --add safe.directory '*' && \
      if [ -z "$(ls -A backend/thirdparty 2>/dev/null)" ]; then \
        rm -rf backend/thirdparty && git clone --depth 1 "$THIRDPARTY_REPO" backend/thirdparty; \
      fi && test -n "$(ls -A backend/thirdparty)"; \
    else echo "Skipping model submodule for $SETUP_MODE install mode."; fi

# CUDA devel image supplies nvcc 12.4; CUDA mode does not inspect host GPUs.
RUN case "$SETUP_MODE" in base|cpu|cuda) ;; *) echo "Invalid SETUP_MODE: $SETUP_MODE" >&2; exit 2 ;; esac && \
    chmod +x scripts/*.sh backend/scripts/*.sh manager.sh && \
    bash scripts/setup.sh "--$SETUP_MODE" --non-interactive --conda

# Copy the rest of the application after dependencies are cached, then build Next.js.
COPY . .
RUN PATH="/root/.bun/bin:/root/.formash3d/node/bin:$PATH" sh -c 'if command -v bun >/dev/null 2>&1; then bun run build; else npm run build; fi'

# Create runtime directories
RUN mkdir -p /app/backend/storage/uploads \
             /app/backend/storage/models/meshes \
             /app/backend/storage/thumbnails \
             /app/backend/storage/images \
             /app/backend/pretrained \
             /app/logs

# Configure bash environment so interactive shells auto-activate conda
RUN echo "source /opt/conda/etc/profile.d/conda.sh && conda activate 3daigc-api" >> /root/.bashrc && \
    echo "export PATH=\"/root/.bun/bin:/opt/conda/envs/3daigc-api/bin:\$PATH\"" >> /root/.bashrc && \
    echo "export PYTHONPATH=\"/app/backend:/app\"" >> /root/.bashrc

# Set runtime environment variables
ENV PYTHONPATH="/app/backend:/app"
ENV CONDA_DEFAULT_ENV=3daigc-api
ENV ENVIRONMENT=production
ENV MODEL_STORAGE_ROOT=/app/backend/pretrained
# Container images proxy the UI to the host; host exposure is still decided by the port mapping.
ENV NEXT_HOST=0.0.0.0

ENV http_proxy=""
ENV https_proxy=""
ENV no_proxy=""
ENV HTTP_PROXY=""
ENV HTTPS_PROXY=""
ENV NO_PROXY=""

# Expose Next.js Frontend (3000) and FastAPI Backend (7842)
EXPOSE 3000 7842 8765

# Idle keep-alive (handles SIGTERM so `docker stop` is instant).
# Open a terminal:  docker exec -it formesh3d bash   then:  bash scripts/start.sh   /   bash scripts/stop.sh
CMD ["/bin/bash", "-c", "mkdir -p /app/logs && trap 'exit 0' TERM INT; while :; do sleep 3600 & wait $!; done"]
