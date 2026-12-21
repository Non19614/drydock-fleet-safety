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

## Split Architecture: Static Frontend (Vercel) + Probe API (Render)

You can deploy the public demo at **\$0/month** by splitting the static UI and the long-running Testnet probe API:
- **Static Frontend (`web/index.html` + `vercel.json`) → Vercel Free Hobby Tier** (`\$0/mo`): instant global CDN load for the side-by-side demo, 31-trojan + Smart-Account coverage table, and last 10 `proof`-branch commits (fetched directly from GitHub if the probe server is sleeping).
- **Probe API (`web/server.cjs` + `render.yaml`) → Render Free Web Service** (`\$0/mo`): persistent Node 20+ server with CORS (`CORS_ORIGIN`), `GET /api/health` wake-up endpoint, 64 KiB upload cap, 3/min rate limit, 3-slot FIFO queue, and optional `RESERVE_SECRET_KEY` Testnet funding.
- **Cold-start UX:** `web/index.html` automatically pings `${API_BASE}/api/health` and shows **"Probe server: waking up… (cold start may take ~20–45s)"** before submitting a probe, so visitors never see a raw timeout on Render's free tier.

### Exact Steps for You to Deploy (No Money Spent)

1. **Deploy the Probe API on Render (Free Tier):**
   - Go to [dashboard.render.com](https://dashboard.render.com) → **New +** → **Blueprint** (or **Web Service**), connect `Non19614/drydock-fleet-safety`.
   - Render auto-reads [render.yaml](render.yaml) (`buildCommand: npm ci --omit=dev`, `startCommand: node web/server.cjs`, `healthCheckPath: /api/health`, `plan: free`).
   - Note your Render URL, e.g. `https://drydock-probe-api.onrender.com`.
   - *(Optional)* In Render → **Environment**, add `RESERVE_SECRET_KEY` (a Friendbot-funded **Stellar Testnet** `S...` secret key — never mainnet) to fund disposable probe accounts in 1 `createAccount` tx instead of calling Friendbot per visitor.
2. **Deploy the Static Frontend on Vercel (Free Hobby Tier):**
   - Go to [vercel.com/new](https://vercel.com/new), import `Non19614/drydock-fleet-safety` (Vercel auto-reads [vercel.json](vercel.json) with `"outputDirectory": "web"`).
   - Point the frontend at your Render URL either by editing `<meta name="drydock-api-base" content="https://drydock-probe-api.onrender.com" />` in `web/index.html` (and pushing) OR by opening `https://<your-app>.vercel.app/?api=https://drydock-probe-api.onrender.com`.
3. **Lock Down CORS on Render:**
   - In Render → **Environment**, set `CORS_ORIGIN` to your exact Vercel origin (e.g. `https://drydock-fleet-safety.vercel.app`) and redeploy.
4. **Verify End-to-End:**
   - Open your Vercel URL, confirm the status pill transitions from **waking up…** → **ready**, upload `wasm/vault_v2_trojan.wasm`, and confirm Naive passes while Multi-Actor rejects (`code=4`) with live Stellar Testnet tx links.

## Hosting Cost Options (Check Before Approving)

| Provider | Tier | Request Timeout | Est. Monthly Cost | Notes |
|---|---|---:|---:|---|
| **Render** | Free Web Service | >60s | **\$0/mo** *(cold sleeps after 15m idle)* | Starter (always-on): **\$7/mo** |
| **Fly.io** | `shared-cpu-1x` (256 MB RAM) | >60s | **~\$1.94–\$3.19/mo** *(auto-stop enabled)* | Requires card on file |
| **Railway** | Hobby Plan | >60s | **\$5/mo** *(includes \$5 usage credit)* | Zero-config Dockerfile deploy |
