# Public Deployment Guide & Cost Breakdown (`web/server.cjs`)

> **No funds spent yet.** Review the hosting cost breakdown below before provisioning any cloud service.

## Why a Persistent Node Host Is Required
Each `POST /api/probe` request funds 2 disposable Testnet accounts via Friendbot, uploads the visitor's `.wasm` (`<= 64 KiB`), deploys Naive + Multi-Actor CAP-85 managers, runs both probes on-chain, and queries GitHub's SEP-55 Attestations API. That takes **~35–55 seconds** per request and maintains in-memory rate-limit and concurrency guards, so it **cannot** run on static GitHub Pages or 10-second serverless functions.

## Start Command & Environment Variables

```bash
# Direct Node start (Node 20+):
npm ci --omit=dev && node web/server.cjs

# Or via Docker:
docker build -t drydock-probe .
docker run -p 3085:3085 --env-file .env drydock-probe
```

| Env Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3085` | HTTP listen port (`0.0.0.0:$PORT`) |
| `STELLAR_RPC_URL` | `https://soroban-testnet.stellar.org` | Soroban Testnet RPC endpoint |
| `FRIENDBOT_URL` | `https://friendbot.stellar.org` | Testnet Friendbot faucet URL |
| `MAX_WASM_BYTES` | `65536` | Strict upload size cap (`64 KiB`, returns `413`) |
| `RATE_MAX_PER_MIN` | `3` | Per-IP rate limit per 60s window (returns `429`) |
| `MAX_CONCURRENT_PROBES` | `1` | Global in-flight probe cap (returns `503` + `Retry-After: 15`) |

## Abuse & Friendbot Rate-Limit Controls (Built Into `web/server.cjs`)
1. **Strict 64 KiB streaming byte cap:** Aborts request and returns `HTTP 413` before buffering oversized payloads.
2. **Per-IP rate limit (`3/min`):** Sliding 60-second window returning `HTTP 429`.
3. **Global concurrency limit (`MAX_CONCURRENT_PROBES=1`):** Prevents parallel bursts from exhausting Friendbot or RAM (`HTTP 503` with `Retry-After: 15`).
4. **Friendbot 429/5xx exponential backoff:** `fundWithBackoff()` retries up to 4 times (`2s → 4s → 8s → 16s`) and surfaces `HTTP 503` cleanly if Friendbot remains throttled.

## Hosting Cost Options (Check Before Approving)

| Provider | Tier | Request Timeout | Est. Monthly Cost | Notes |
|---|---|---:|---:|---|
| **Render** | Free Web Service | >60s | **\$0/mo** *(cold sleeps after 15m idle)* | Starter (always-on): **\$7/mo** |
| **Fly.io** | `shared-cpu-1x` (256 MB RAM) | >60s | **~\$1.94–\$3.19/mo** *(auto-stop enabled)* | Requires card on file |
| **Railway** | Hobby Plan | >60s | **\$5/mo** *(includes \$5 usage credit)* | Zero-config Dockerfile deploy |
