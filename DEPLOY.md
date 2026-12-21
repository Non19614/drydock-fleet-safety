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
| `MAX_CONCURRENT_PROBES` | `1` | Global in-flight probe cap |
| `MAX_QUEUE_DEPTH` | `3` | Short FIFO queue for burst visitors before returning `503` + `Retry-After: 15` |
| `RESERVE_SECRET_KEY` | *(unset)* | Optional pre-funded Testnet Stellar secret (`S...`) to fund disposable probe accounts in 1 classic `createAccount` tx instead of Friendbot (auto-falls back to Friendbot if unset or low balance) |
| `PROOF_BRANCH_REPO` | `Non19614/drydock-fleet-safety` | GitHub repo whose `proof` branch supplies the last 10 automated proof runs (`GET /api/proof-history`, cached 60s) |

## Abuse & Friendbot Rate-Limit Controls (Built Into `web/server.cjs`)
1. **Strict 64 KiB streaming byte cap:** Aborts request and returns `HTTP 413` before buffering oversized payloads.
2. **Per-IP rate limit (`3/min`):** Sliding 60-second window returning `HTTP 429`.
3. **Global concurrency limit + short FIFO queue (`MAX_CONCURRENT_PROBES=1`, `MAX_QUEUE_DEPTH=3`):** Absorbs short bursts cleanly instead of immediately throwing `503`, and returns `HTTP 503` with `Retry-After: 15` only when the queue is full.
4. **Optional pre-funded Testnet reserve (`RESERVE_SECRET_KEY`):** Cuts Friendbot dependence by funding both disposable accounts (`admin` + `alice`) with 100 XLM each in a single Testnet `createAccount` transaction; falls back transparently to `fundWithBackoff()` if unset or depleted.
5. **Friendbot 429/5xx exponential backoff:** `fundWithBackoff()` retries up to 4 times (`2s → 4s → 8s → 16s`) and surfaces `HTTP 503` cleanly if Friendbot remains throttled.

## Hosting Cost Options (Check Before Approving)

| Provider | Tier | Request Timeout | Est. Monthly Cost | Notes |
|---|---|---:|---:|---|
| **Render** | Free Web Service | >60s | **\$0/mo** *(cold sleeps after 15m idle)* | Starter (always-on): **\$7/mo** |
| **Fly.io** | `shared-cpu-1x` (256 MB RAM) | >60s | **~\$1.94–\$3.19/mo** *(auto-stop enabled)* | Requires card on file |
| **Railway** | Hobby Plan | >60s | **\$5/mo** *(includes \$5 usage credit)* | Zero-config Dockerfile deploy |
