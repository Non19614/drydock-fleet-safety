FROM node:22-slim

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY web ./web
COPY scripts ./scripts
COPY sdk ./sdk
COPY wasm ./wasm
COPY m0-proof.json m2-m3-proof.json account-fleet-proof.json ./

ENV NODE_ENV=production \
    PORT=3085 \
    STELLAR_RPC_URL=https://soroban-testnet.stellar.org \
    FRIENDBOT_URL=https://friendbot.stellar.org \
    MAX_WASM_BYTES=65536 \
    RATE_MAX_PER_MIN=3 \
    MAX_CONCURRENT_PROBES=1

EXPOSE 3085
CMD ["node", "web/server.cjs"]
