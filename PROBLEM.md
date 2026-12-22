# Problem Statement — Why Fleet Upgrades Need Multi-Layer Defense

## The New Blast Radius on Stellar (CAP-0085)
Protocol 28 (**CAP-0085**, *Externally managed contract executables*) lets a single manager contract upgrade an entire fleet of deployed Soroban contracts in **one atomic transaction** via `ContractExecutable::ExternalRef`. That eliminates split-version windows and scales fleet upgrades in $O(1)$ transactions, **but** concentrates the entire fleet's TVL behind a single executable pointer: one faulty or malicious upgrade immediately rewrites every vault or smart account pointing to that tag.

## Sourced Cross-Chain Faulty & Malicious Upgrade Incidents
Upgrade pathways have repeatedly produced catastrophic losses across smart-contract ecosystems:

1. **Nomad Bridge (August 2022, ~$190M):** A routine smart-contract upgrade misconfigured initialization so the zero root (`0x00...00`) was marked as trusted, causing every fraudulent withdrawal proof to validate and enabling hundreds of copycat wallets to drain the bridge.
2. **Munchables (March 2024, ~$62M):** A rogue developer inside the project manipulated upgradeable lock/staking contract logic to drain ~$62M on Blast (later recovered after key surrender).
3. **UPCX (April 2025, ~$70M):** An attacker compromised an administrative address, maliciously upgraded the `ProxyAdmin` contract, and invoked `withdrawByAdmin` to drain ~18.4M UPC (~$70M) from three management accounts.
4. **Wasabi Protocol (April 2026, ~$5M–$5.9M):** A compromised deployer EOA (`wasabideployer.eth`) with unchecked `ADMIN_ROLE` executed a UUPS proxy upgrade across Ethereum, Base, Berachain, and Blast vaults — with no multisig and no timelock — draining user pools without any underlying contract logic bug.
5. **Empirical Study of 37 Upgrade Attacks (*"The Dark Side of Upgrades: Uncovering Security Risks in Smart Contract Upgrades"*, arXiv):** An empirical study of 37 real-world upgrade-related smart contract attacks found that upgradeable proxies systematically target mature, high-TVL pools and create high-severity single points of failure when administrative upgrades lack independent verification and delay windows.

## Status on Stellar: **Preventive Control** & Public Mainnet Fleet Census
As of December 2026, **no public malicious smart-contract upgrade exploit has been documented on Stellar Mainnet** (past Soroban incidents such as CometDEX in August 2026 were application-logic bugs rather than malicious upgrades). Drydock is therefore a **preventive control** designed before CAP-0085 fleet deployments accumulate large mainnet TVL.

### Public Mainnet Fleet Census (`scripts/build-a-census.cjs`, `stellar-fleet-census.json`)
To test how large existing Soroban contract fleets are today, we scanned **12,000 recent Mainnet contract events** via public Soroban RPC (`https://rpc.lightsail.network`) and resolved each active contract's WASM bytecode hash:
- **67 distinct active contract IDs** observed (`55` SAC / native wrapped assets + `12` custom WASM instances across `11` distinct WASM hashes).
- **Grouped by pattern:** `SEP-41 Token` (`1` WASM hash, `2` instances — upgradeable token `f1107839…364f` exporting `upgrade`, `pause`, `unpause`), `AMM / Liquidity Pool` (`3` hashes, `3` instances), `Oracle / Price Feed` (`1` hash, `1` instance), `Other / Custom` (`6` hashes, `6` instances).
- **Honest assessment:** Active multi-instance custom-WASM fleets on Stellar Mainnet are **currently small** (`1` multi-instance WASM hash with `2` active instances in this window; largest observed fleet = `2`). Most active volume flows through native/SAC assets, and CAP-0085 (`ExternalRef`) only just arrived in Protocol 28/30.
- **Blind spots:** Active-event sampling misses dormant fleets with zero events in the 12,000-event window; public Stellar Expert's contract-index API returned HTTP 402 (paid), so full ledger-history enumeration requires a captive-core or BigQuery archive.

### Census v2 — Upgradeable Contracts & Controller Breakdown (`scripts/census-v2.cjs`, `stellar-census-v2.json`)
- Scanned **15,000 recent Mainnet contract events** via `https://rpc.lightsail.network` (`166` distinct active contract IDs: `163` SAC / non-custom-WASM, `3` custom WASM contracts resolved).
- **Upgrade-style functions found:** **`2`** of `3` resolved custom WASM contracts exposed upgrade-style functions (`upgrade` / `l.6` `update_current_contract_wasm`).
- **Grouped by controller:** `single_key`: `0`, `multisig`: `0`, `contract_or_timelock`: `0`, `unknown_or_opaque`: `2` (their admin key was not stored under a plain `admin`/`owner` key in instance storage).
- **BigQuery Hubble Full-History Mainnet Census (`scripts/hubble-census.sql`, `hubble-census-raw.json`):**
  - Queried public SDF Hubble current-state tables (`crypto-stellar.crypto_stellar_dbt.contract_data_current` + `contract_code_current`) via BigQuery sandbox (`--dry_run` upper bound: **`997,252,964` bytes / `0.93 GB`**, executed under hard cap `--maximum_bytes_billed=20000000000`).
  - **Full-history Stellar Mainnet live contracts:** **`180,189`** total live contracts — **`175,936`** custom WASM instances across **`4,788`** distinct WASM hashes, plus **`4,253`** SAC / non-WASM instances.
  - **Multi-instance fleets already exist at scale on Mainnet:** The **top 50 WASM hashes alone account for `165,180` of `175,936` custom WASM instances (`93.9%`)**. **`29`** distinct WASM hashes have `>= 100` live instances and all **`50`** top hashes have `>= 10` instances — led by `07097f83dae3…` (**`140,526`** instances), `ecd990f0b45c…` (**`4,623`**), `0a41411f7250…` (**`2,276`**), `1b5f4534a763…` (**`2,165`**), `5adc5d52c969…` (**`1,552`**), and `f340242d143b…` (**`1,513`**).
  - **Why this differs from the RPC window above:** The earlier 12,000–15,000-event RPC sample only saw recently invoked contracts and missed quiescent fleet instances.
  - **Disclosed blind spots:** `contract_code_current` stores metadata (`n_functions`, `n_exports`, `n_instructions`) rather than raw WASM bytecode, so upgrade-export and controller classification across all 4,788 hashes is not inferred from Hubble alone; CAP-0085 `ExternalRef` fleets are newly introduced in Protocol 28/30.
