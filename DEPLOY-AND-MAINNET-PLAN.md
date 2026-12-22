# Deploy Steps (Vercel + Render) & Mainnet Plan (Drydock)

> **Status:** Plan & runbook only — **not deployed to Mainnet and zero Mainnet XLM spent.**

---

## 1. Static Frontend on Vercel (`web/index.html`)

1. Connect the public GitHub repository `Non19614/drydock-fleet-safety` in Vercel (`New Project → Import Git Repository`).
2. Set **Root Directory** to `web` (or keep root with the included `vercel.json` which serves `web/index.html` cleanly as a static site).
3. Set **Framework Preset** to `Other` (no build step required; `Output Directory = .`).
4. Point the frontend at the live Render probe API by setting `<meta name="drydock-api-base" content="https://<your-render-service>.onrender.com" />` in `web/index.html` (or passing `?api=https://<your-render-service>.onrender.com`).
5. Deploy (`vercel --prod` or automatic push-to-`main`). Verify `/` loads the plain-English side-by-side demo, live counters, and `"What this can't catch"` box.

---

## 2. Live Testnet Probe API on Render (`web/server.cjs`)

1. In Render (`New → Web Service`), connect `Non19614/drydock-fleet-safety` (or use the included `render.yaml` Blueprint).
2. Configure:
   - **Runtime:** `Node` (Node 20+ via `Dockerfile` or native Node)
   - **Build Command:** `npm ci`
   - **Start Command:** `node web/server.cjs`
   - **Health Check Path:** `/api/stats`
3. Environment variables (no secrets required for Friendbot mode):
   - `PORT=3085`
   - `MAX_WASM_BYTES=65536`
   - `RATE_MAX_PER_MIN=3`
   - `TRY_ONE_MIN_MAX_PER_MIN=1`
   - `MAX_CONCURRENT_PROBES=1`
   - `CORS_ORIGIN=https://<your-vercel-domain>`
   - *(Optional)* `RESERVE_SECRET_KEY` (funded Testnet-only account secret in Render Secret Env — never committed or logged — to avoid Friendbot rate limits).
4. Verify after deploy:
   - `curl https://<your-render-service>.onrender.com/api/stats` → `200 OK`
   - Two rapid `POST /api/try-one-minute` calls → `200` then `429` with `Retry-After: 60`.

---

## 3. Mainnet Deployment Plan (Plan Only — Zero Mainnet Spend)

### Prerequisites Before Any Mainnet Deployment
1. Independent human smart-contract security audit of `fleet-manager`, `fleet-factory`, `account-fleet-manager`, and vault contracts.
2. Production parameters enforced in `__constructor`:
   - `min_timelock_secs >= 86_400` (24–48 hours; **never** demo 20s).
   - `recovery_delay_secs >= 604_800` (7–14 days; verify `is_demo_recovery_delay() == false` on-chain).
   - `guardian_threshold = 3`, `guardian_pks.len() = 5` (5 independent offline/HSM ML-DSA-44 keys across distinct operators).
   - `admin` behind a Stellar multisig / governance contract (never a single EOA).
   - `require_attestation = true` pinned to `sha256("github:<org>/<repo>")` with redundant off-chain SEP-55 verifiers.
   - `vault-v1` compiled **without** legacy `upgrade()` (pure CAP-0085 `ExternalRef`).

### Contracts to Deploy on Mainnet
1. Upload `vault_v1.wasm` (~3.5 KiB), `fleet_manager.wasm` (~100 KiB), `fleet_factory.wasm` (~4 KiB).
2. Deploy `FleetSafetyManager` with production parameters above.
3. Call `bootstrap_canary` with pre-funded `canary_seed` (`1–10 XLM` or `1 USDC`) to keep first-upgrade cold probe fees low.
4. Deploy `FleetConsentFactory(manager_id, asset_sac)` pointing to `manager`'s `ExternalRef("prod")`.
5. Run 24/7 redundant watchers (`scripts/keeper.cjs` + `scripts/auth-bypass-keeper.cjs`) alerting on any `PendingPromotion`, `PendingRollback`, or `PendingGuardianRecovery`.

### Simulated Mainnet XLM Cost Estimate (From Measured Testnet Resource Fees)
*(1 XLM = 10,000,000 stroops; actual Mainnet fees vary with ledger congestion and surge pricing.)*

| Action | Measured Testnet Fee (stroops) | Estimated XLM | Frequency |
|---|---:|---:|---|
| Upload `vault_v1` + `fleet_manager` + `fleet_factory` + deploy contracts | ~3,500,000 | ~0.35 XLM | One-time |
| `bootstrap_canary` (pre-funded warm SAC) | 1,391,438 | ~0.14 XLM | One-time |
| Factory onboarding: 50 members across batches (`10 + 20 + 19 + 1`) | ~19,000,000 | ~1.90 XLM | One-time per 50 members |
| Guarded upgrade (`stage + partial-withdraw probe + attest + promote`, warm) | ~185,000 | ~0.019 XLM | Per fleet upgrade |
| Emergency 3-of-5 ML-DSA-44 `guardian_veto` or `guardian_rollback` | ~32,000 | ~0.0032 XLM | Per incident |
| **Total initial 50-member fleet setup + 1st upgrade** | **~24,200,000** | **~2.42 XLM** | **(+ base account reserves)** |
