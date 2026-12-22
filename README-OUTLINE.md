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
   - **Consent-Gated Factory & E2E 50-Member Upgrade (S2 + Build A + Finish 2):** Fixed Protocol 30 `sorobanCredentialsAddressV2` root cause; verified **`N = 10` distinct non-source owners consenting in ONE tx** (`db3a9aad…`, `4.79%` CPU, `3.82M` stroops); deployed **50 factory members** pointing directly to `FleetSafetyManager`'s `ExternalRef("prod")` (`CD525M6O…GZLH` → `CDVO5RXB…BVPQ`), verified `50/50` at `v1`, promoted `v2` in **1 atomic tx** (`bf36ea66…`), and read `50/50` at `v2` from the ledger (`e2e-factory-50-upgrade-proof.json`). Manager counts manager-deployed vaults; factory counts factory-deployed vaults (`LIMITS.md`).
   - **Static WASM Diff + Declared Manifest (S5 + Build A + Finish 1):** Removed legacy `upgrade()` from CAP-85 `vault_v1.wasm` so self-upgrading trojans trigger `UNDECLARED_SENSITIVE_IMPORT:l.6`; declared manifest resolves `2/5` refactor false positives (`R4`, `R5`); tuned rules explicitly disclosed in `LIMITS.md`.
   - **Coverage Across All 4 Suites (61 Vault Trojans + 3 Smart-Account Trojans):**
     - `31` M4 controlled+blind (`T1–T16` + `B01–B15`): Naive `4/31`, Multi-Actor `18/31` (`20/31` with neg-auth, `23/31` with static diff).
     - `15` S6 development set (`S6_01–S6_15`): Pre-funded Multi-Actor `7/15` + Static Diff `7/15` = `14/15` (`S6_15` then closed by Cycle 2 partial withdrawals).
     - `15` Frozen Holdout (`H01–H15`, run once, `0` rules tuned after visible): **`12/15` (`80.0%`)** intended (`5` canary + `1` neg-auth `H10` + `6` measured WASM static diff); `3/15` misses (`H02`, `H07`, `H12`) backed by timelock + exit + 3-of-5 ML-DSA-44 guardian veto.
     - Address-targeted (`T10`, `A3`) & backdoor-key (`A1`, `A2`, `H13–H15`) classes: `A1`/`A2` stopped by `prove_auth_bypass`; `H13–H15` stopped by static diff; `T10`/`A3` stopped only by SEP-55 + guardian veto + timelocked exit.
   - **Mutation Testing (`cargo-mutants`, all 6 contract crates, property tests skipped):** **`295` tested — `247` caught, `19` missed, `29` unviable (`92.9%` viable kill rate; `fleet-factory` `0` missed, `account-fleet-manager` `1` missed, `vault-v1`/`vault-v2-good` `1` equivalent each)**.
   - **Deploy & Mainnet Plan (`DEPLOY-AND-MAINNET-PLAN.md`):** Exact Vercel + Render runbook and simulated Mainnet cost (~`2.42 XLM` for 50-member fleet setup + 1st upgrade; plan only, zero Mainnet spend).
   - **Combined Trojan Corpus:** **61 labelled synthetic trojans** across 4 suites (`16` controlled `T1–T16`, `15` M4 blind `B01–B15`, `15` S6 blind `S6_01–S6_15`, `15` frozen holdout `H01–H15`) + `3` smart-account trojans (`A1–A3`).
   - **Fee Crossover:** CAP-85 loses at `N = 5` (`179,771` warm vs `19,730` standalone), crosses over at `N = 46` warm / `N = 80` pre-funded cold, and projects `22×` savings at `N = 1,000`.
5. **Honest Limits (`LIMITS.md`):** Late-trigger (`H02`), mod-10 (`H07`), probabilistic (`H12`), off-chain SEP-55 verifier trust assumption, 3-of-5 guardian liveness risk, Testnet-only unaudited status.
6. **Links:** `RUBRIC.md`, `JUDGES.md`, `LIMITS.md`, `PROVENANCE.md`, `PROBLEM.md`, `AUDIT.md`, `DEMO.md`.
