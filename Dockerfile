FROM node:24-bookworm-slim AS production-dependencies

WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 make g++ \
    && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts=false \
    && npm cache clean --force

FROM debian:bookworm-slim AS whisper-builder
ARG WHISPER_CPP_VERSION=v1.9.2
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl cmake build-essential \
    && rm -rf /var/lib/apt/lists/* \
    && curl -fsSL "https://github.com/ggml-org/whisper.cpp/archive/refs/tags/${WHISPER_CPP_VERSION}.tar.gz" -o /tmp/whisper.tar.gz \
    && mkdir /tmp/whisper \
    && tar -xzf /tmp/whisper.tar.gz --strip-components=1 -C /tmp/whisper \
    && cmake -S /tmp/whisper -B /tmp/whisper/build -DCMAKE_BUILD_TYPE=Release -DGGML_NATIVE=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON \
    && cmake --build /tmp/whisper/build --config Release --parallel 2 \
    && cmake --install /tmp/whisper/build --prefix /opt/whisper

FROM node:24-bookworm-slim AS runtime

ENV NODE_ENV=production \
    TZ=Asia/Jakarta \
    PATH=/opt/whisper/bin:$PATH \
    LD_LIBRARY_PATH=/opt/whisper/lib
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tzdata ffmpeg tesseract-ocr tesseract-ocr-ind \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /app/data/backups /app/data/exports /app/data/media-temp /app/data/media /app/auth /app/models \
    && chown -R node:node /app
COPY --from=production-dependencies --chown=node:node /app/node_modules ./node_modules
COPY --from=whisper-builder /opt/whisper /opt/whisper
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
COPY --chown=node:node scripts ./scripts
USER node
EXPOSE 3000 3001
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"]
CMD ["node", "src/index.js"]
