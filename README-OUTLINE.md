# README Outline — Facts & Structure Only (For Author's Voice)

*(No competitor names. Every figure below is verified by a command or Testnet tx in `JUDGES.md`.)*

1. **Title & One-Line Claim:** Proposed name: **Drydock** (`fleet-safety/`). Claim: a manager self-probe canary can be fooled by a trojan upgrade; a real multi-actor canary catches most; the rest (time-bombs and prod-address bombs) are stopped by a mandatory post-probe timelock, permissionless `v1` user exit, ML-DSA-44 guardian veto, 1-tx rollback, and SEP-55 attested-build gate.
2. **The Real Problem (`PROBLEM.md`):** Nomad ($190M, Aug 2022), Munchables ($62M, Mar 2024), UPCX ($70M, Apr 2025), Wasabi ($5.9M, Apr 2026), 37-attack upgrade study. Stellar status: **preventive control** for CAP-0085 fleets.
3. **Try It Now (Node only, no wallet, `< 2 min`):**
   - `cd fleet-safety && npm ci && npm test` (**3.28s**, verifies 10 live Testnet txs)
   - `cd fleet-safety && npm test -- --fresh` (**79.82s**, deploys fresh Naive vs Multi-Actor managers on Testnet with Friendbot)
   - `cd fleet-safety && STELLAR_CLI_VERSION=30.1.0 cargo test --workspace` (**~3s**, zero pre-build step)
4. **Measured Numbers:**
   - **Trojan separation (live Testnet):** Naive promoted `v2_trojan` (`d404a122…`) & drained `2.5 XLM` (`3999c9e3…`); Multi-Actor rejected `v2_trojan` (`fe1814d1…`, `code=4`) and kept `prod` on `v1`.
   - **Blind-agent trojans (15 independent variants, `B01–B15`):** Naive caught `4/15`, Multi-Actor caught `7/15`. Controlled suite (`T1–T10`): Naive `0/10`, Multi-Actor `7/10` (`8/10` with negative-auth).
   - **M2+M3 live Testnet:** Pre-funded canary cut first-upgrade probe fee from `1,067,427` to `299,614` stroops (`3.56×`); early promote rejected (`#8`); user exited `2.5 XLM` under `v1` (`c80518e4…`); ML-DSA-44 veto (`d5595ecb…`) paused manager (`#9`) and rejected replay (`#10`); unattested promote rejected (`#11`); attested `v2_good` promoted (`a92c8564…`); 1-tx rollback restored `v1` (`6128970c…`).
   - **Fee crossover (`N = 5, 50, 200`; `N = 1,000` projected):** CAP-85 loses at `N = 5` (`178,527` warm vs `19,730` standalone), crosses over at `N = 46` warm / `N = 79` pre-funded cold, and projects `22.1×` savings at `N = 1,000` (projected from measured per-vault standalone cost).
5. **Surfaces & Architecture:** Vault fleet + Smart-Account fleet (`contracts/account-fleet`), TS SDK (`sdk/ts/`), Rust SDK (`sdk/rust/`), Public WASM probe server (`web/server.cjs`, 64 KiB cap, 3/min rate limit), Hourly Proof CI (`.github/workflows/hourly-proof.yml`) + SEP-55 CI (`.github/workflows/ci.yml`), Keeper (`scripts/keeper.cjs`).
6. **Honest Limits (`LIMITS.md`):** `T9` time-bomb, `T10` prod-address bomb, off-chain SEP-55 verifier trust assumption, short demo timelock, Testnet-only unaudited status.
7. **Links:** `RUBRIC.md`, `JUDGES.md`, `LIMITS.md`, `PROVENANCE.md`, `PROBLEM.md`, `DEMO.md`.
