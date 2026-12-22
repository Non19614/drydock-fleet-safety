# README Outline — Facts & Structure Only (For Author's Voice)

*(No competitor names. Every figure below is verified by a command or Testnet tx in `JUDGES.md`.)*

1. **Plain Problem (One Paragraph, Sourced Incidents — `PROBLEM.md`):**
   - Nomad (\$190M, Aug 2022), Munchables (\$62M, Mar 2024), UPCX (\$70M, Apr 2025), Wasabi (\$5.9M, Apr 2026), 37-attack upgrade study.
   - Stellar status: **preventive control** for CAP-0085 fleets (no public malicious Soroban upgrade exploit as of Dec 2026). Public Mainnet fleet census (`scripts/build-a-census.cjs`, `12,000` events on `rpc.lightsail.network`) found `67` active contract IDs (`55` SAC + `12` custom WASM across `11` hashes; `1` multi-instance upgradeable SEP-41 token with `2` active instances) — active custom-WASM fleets are currently small, and dormant fleets are a disclosed blind spot.
2. **Try It Now (Node only, no wallet, `< 2 min`):**
   - `cd fleet-safety && npm ci && npm test` (**4.75s**, verifies 17 live Testnet txs)
   - `cd fleet-safety && npm test -- --fresh` (**80.29s**, deploys fresh Naive vs Multi-Actor managers on Testnet with Friendbot)
   - `cd fleet-safety && node web/server.cjs` (side-by-side plain-English demo + 1-minute built-in test wallet + visible failed-run incident log)
3. **One Measured Number:**
   - **2.5 XLM lost vs. 2.5 XLM kept** on the exact same malicious update (`v2_trojan.wasm`) on Stellar Testnet: Naive promoted (`d404a122…`) and drained `2.5 XLM` (`3999c9e3…`); Multi-Actor rejected (`fe1814d1…`, `code=4`) and kept `prod` on `v1`.
4. **Full Build A Measured Evidence:**
   - **Exit Rights (S1):** Owner withdrew `2.5 XLM` during a pending 120s timelock (`b5958b5f…`) and `2.5 XLM` while the manager was paused (`b975b1cb…`); account-fleet exit verified in `s1_exit_spike.rs`.
   - **Timelock & Rollback Policy (S3):** `2,000 / 2,000` random proptest sequences (`build_a_timelock_guardian.rs`) with 0 timelock bypasses; instant rollback restricted to `k-of-n` guardian quorum or paused state; unpaused admin rollback requires timelock (`propose_rollback` → `execute_rollback`); `execute_guardian_rotation` allowed while paused (timelocked + nonce-checked).
   - **3-of-5 ML-DSA-44 Guardian Quorum & Recovery (S4 + Build A + Finish 1):** Default-deny when `< 3` distinct valid guardians sign (`#16`, `#17`); full 3-of-5 `guardian_veto` WITH manager writes = **`6.91M` CPU (`1.728%` of 400M), `31,343` stroops** (`70defe2f…`); admin guardian recovery (`3×` long delay, any 1 guardian cancels `852cd1b3…`, executes on silence `3546b410…`, replacement vetoes `c5d1f53d…`).
   - **Consent-Gated Factory (S2 + Build A):** Fixed Protocol 30 `sorobanCredentialsAddressV2` root cause; verified **`N = 10` distinct non-source owners consenting in ONE tx** (`db3a9aad…`, `4.79%` CPU, `3.82M` stroops); built a **50-member fleet** across batches (`10 + 20 + 19 + 1` outsider `join_fleet` `dfe6c834…`) with verified member exit (`f95ffe0f…`). Registration gap (`Factory::member_count` vs `Manager::prod_count`) disclosed in `LIMITS.md`.
   - **Static WASM Diff + Declared Manifest (S5 + Build A + Finish 1):** Removed legacy `upgrade()` from CAP-85 `vault_v1.wasm` so self-upgrading trojans trigger `UNDECLARED_SENSITIVE_IMPORT:l.6`; declared manifest resolves `2/5` refactor false positives (`R4`, `R5`); tuned rules explicitly disclosed in `LIMITS.md`.
   - **Canary Partial Withdrawals (S6) & Frozen Fresh Holdout (Item 7 + Finish 1 Item 2):** Cycle 2 splits into two partial withdrawals (closing `S6_15`). On the frozen **15-trojan fresh holdout** (`holdout_trojans.rs`, compiled to 15 real WASMs in `holdout-static-diff-proof.json`), measured intended pre-check catches = **`12 / 15` (`80.0%`)** (`5` canary + `1` negative-auth + `6` measured static diff); `3 / 15` (`H02`, `H07`, `H12`) honest misses backed by timelock + exit + 3-of-5 guardian veto.
   - **Mutation Testing (`cargo-mutants`, all 6 contract crates, proptests skipped):** **`281` tested — `161` caught, `91` missed, `29` unviable** (`fleet-factory` `0` missed; `vault-v1`/`vault-v2-good` `63` missed due to `include_bytes!` WASM testing — disclosed in `LIMITS.md`).
   - **Combined Trojan Corpus:** **61 labelled synthetic trojans** across 4 suites (`16` controlled `T1–T16`, `15` M4 blind `B01–B15`, `15` S6 blind `S6_01–S6_15`, `15` frozen holdout `H01–H15`) + `3` smart-account trojans (`A1–A3`).
   - **Fee Crossover:** CAP-85 loses at `N = 5` (`179,771` warm vs `19,730` standalone), crosses over at `N = 46` warm / `N = 80` pre-funded cold, and projects `22×` savings at `N = 1,000`.
5. **Honest Limits (`LIMITS.md`):** Late-trigger (`H02`), mod-10 (`H07`), probabilistic (`H12`), off-chain SEP-55 verifier trust assumption, 3-of-5 guardian liveness risk, Testnet-only unaudited status.
6. **Links:** `RUBRIC.md`, `JUDGES.md`, `LIMITS.md`, `PROVENANCE.md`, `PROBLEM.md`, `AUDIT.md`, `DEMO.md`.
