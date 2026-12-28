# syntax=docker/dockerfile:1

# Libraries.
FROM node:22.23.4-slim AS deps
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates python3 make g++ && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --no-audit --no-fund
# On ARM Linux tfjs-node downloads the ARM TensorFlow but an x86 binding to it, so the binding is compiled here.
RUN if [ "$(uname -m)" = aarch64 ]; then cd node_modules/@tensorflow/tfjs-node && rm -rf lib/napi-v8 && npx node-pre-gyp rebuild --build-from-source && rm -rf build; fi

FROM deps AS web
COPY web web
RUN npm run build

FROM deps AS server-deps
RUN npm prune --omit=dev --no-audit --no-fund

FROM node:22.23.4-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=server-deps /app/node_modules node_modules
COPY package.json package-lock.json ./
COPY server server
COPY --from=web /app/web/dist web/dist
RUN mkdir -p data models training_data && chown node:node data models training_data
# ONNX Runtime reports usage to Microsoft unless told not to.
ENV NODE_ENV=production HOST=0.0.0.0 PORT=5174 ORT_DISABLE_TELEMETRY=1
USER node
EXPOSE 5174
# Straight to node, so that stopping the container reaches the server.
WORKDIR /app/server
CMD ["node", "--import", "tsx", "src/index.ts"]
