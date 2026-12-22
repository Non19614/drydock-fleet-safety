# Judges Verification Guide — Drydock (`fleet-safety/`)

Every claim below is backed by an exact command, expected output, and live Stellar Testnet transaction link (Protocol 30). **Drydock is Stellar Testnet only (Mainnet is not deployed; Mainnet is roadmap only).**

## 0. Current Deployments (Canonical CI-Built Ubuntu WASMs — Stellar Testnet)

| Contract | Role | Live Testnet Contract ID / Proof File | Canonical WASM SHA-256 | SEP-55 Attestation (`gh attestation verify`) |
|---|---|---|---|---|
| **`FleetSafetyManager`** | Vault fleet CAP-85 manager (`prod`/`canary`, 3-of-5 ML-DSA-44, timelock, SEP-55) | `CBB3X46BKFFHUEGITWXOXLXQORHFOHXILJ32YB2AMJ72OBDDGMHWVABK` (`e2e-factory-50-upgrade-proof.json`) | `05ae3b10a38d901f9af71896b74a2844f630c40ddcf82878a45bd65ef01711eb` | **✓ Verified** (SLSA v1, on-chain == CI build) |
| **`FleetConsentFactory`** | Consent-gated fleet factory (`ExternalRef("prod")` → manager) | `CDDDZUEZCIHPGOU52EV3ECDTZIN2OKLMRMLIGMZTBLVUP6RX2DGNXWBI` (`e2e-factory-50-upgrade-proof.json`) | `8d69fa5566818bfbd4f3544bb619e3fa7adf8139adc919f1792481a298837974` | **✓ Verified** (SLSA v1, on-chain == CI build) |
| **`AccountFleetManager`** | Smart-account fleet manager (`probe_canary`, `prove_auth_bypass`, ML-DSA-44) | `CDYCFPSAE3UPKBDIZEKAR6XNIWABA62VJNKAGH2WQOJT7J4ZU3YBE5B6` (`account-fleet-proof.json`) | `305200e2ae0ad521ef1cf04a89dbcc8d6afcee24a06d9ced84a5f73a5574e951` | **✓ Verified** (SLSA v1, on-chain == CI build) |
| **`VaultV1`** | Initial vault fleet executable (pure CAP-85, no legacy `upgrade()`) | Uploaded on Testnet (`e2e-factory-50-upgrade-proof.json`) | `d3f05509d9bc9f9be3dbc664beafc6454288f2625918395c91cb1bdf860c8f8f` | **✓ Verified** (SLSA v1, CI `ci-built-wasms`) |
| **`VaultV2Good`** | Honest `v2` vault upgrade target | Uploaded on Testnet (`e2e-factory-50-upgrade-proof.json`) | `00d43a0426f9f64b1fce9438539ccc3a66dc38a4659e95c4ca633857191bde34` | **✓ Verified** (SLSA v1, CI `ci-built-wasms`) |
| **`AccountFleetV1`** | Initial custom-account (`__check_auth`) executable | `CBRJMH4IGCNPXWOMMB6HHMEYRP4HD2HBFVIOSZWKSMDCUCIUYQHUHDM2` (`account-fleet-proof.json`) | `b915bcafbfe87042d145f074d38d37c769226bb716367d1e4fc1ab2883057f2d` | **✓ Verified** (SLSA v1, CI `ci-built-wasms`) |

> **Historical Runs Note:** Earlier Testnet contract IDs and transactions in `m0-proof.json`, `m2-m3-proof.json`, `s1-exit-proof.json`, `build-a-factory-proof.json`, `build-a-guardian-3of5-proof.json`, `guardian-recovery-proof.json`, `probe-aware-account-proof.json`, and `prove-auth-bypass-proof.json` are **historical verification runs** from earlier milestones (kept intact on-chain as immutable evidence). The 3 live contracts above are the **current canonical CI-built deployments** checked on every CI push by `scripts/check-deployed-equals-built.cjs`.

## 1. Claims by Rubric Criterion

### Working Product (30 pts)
| Claim | Status | Command | Expected Output | Live Testnet Tx |
|---|---|---|---|---|
| Naive self-probe promotes `v2_trojan` & drains 2.5 XLM | **Verified** | `cd fleet-safety && npm test` | `PASS tx naive_victim_withdraw_drained` (`victim` delta `0`, manager `+25000000`) | [Promote](https://stellar.expert/explorer/testnet/tx/d404a122ec1e8e4e5b3cc664cfcacca07207054c9e0c336c75aceb3830e49494) · [Drain](https://stellar.expert/explorer/testnet/tx/3999c9e3ddda2e14560c77dc8a4caa7194767a51aae23617d1c946fdfa037463) |
| Multi-actor 2-cycle SAC canary rejects `v2_trojan` & keeps `prod` on `v1` | **Verified** | `cd fleet-safety && npm test` | `PASS tx multi_probe_trojan_rejected` (`code=4`) | [Reject](https://stellar.expert/explorer/testnet/tx/fe1814d1c397d81306e9a83686e8e9426284ad4bd16e7fdd481cd4177a7eb735) · [Good Promote](https://stellar.expert/explorer/testnet/tx/bb281bdab1469395e964604d30d7a20a49bd773a991ebe0be80d88e8ea6a842d) |
| Fresh live Testnet separation (`< 2 min`, Node only, no wallet) | **Verified** | `cd fleet-safety && npm test -- --fresh` | `PASS` in **79.82s** | Live Friendbot txs |
| Mandatory post-probe timelock + permissionless `v1` user exit | **Verified** | `cd fleet-safety && npm run m2-m3` | Early promote rejected (`#8`); victim exits 2.5 XLM under `v1` | [User Exit](https://stellar.expert/explorer/testnet/tx/225b659b7ef585c5a5450e4ab8e2894dfc7147172a350f2f961e9b50beead927) |
| CAP-0087 ML-DSA-44 PQ guardian veto + pause + domain-separated V2 replay rejection + unpause + timelocked guardian rotation | **Verified** | `cd fleet-safety && npm run m2-m3` | Veto pauses (`#9`), replay fails (`#10`), unpause clears | [Veto](https://stellar.expert/explorer/testnet/tx/2327c9a1801b7bb9728d142369dd1023225b1c3ead3c1770454b799c222a8916) · [Unpause](https://stellar.expert/explorer/testnet/tx/fd6b02b388372efd72b3900e9317c3b9eb71ab5de816cb361a01ca03c0e426aa) |
| M3 SEP-55 domain-separated V2 + pinned `expected_repo_hash` attestation gate + 1-tx atomic rollback | **Verified** | `cd fleet-safety && npm run m2-m3` | Wrong repo (`#14`) & unattested (`#11`) rejected; attested promotes; rollback restores `v1` | [Attest](https://stellar.expert/explorer/testnet/tx/d1777d9a3e8b2cf60a4247f297811723f0e77298fca3799e5d13d9c1fbf07b00) · [Promote](https://stellar.expert/explorer/testnet/tx/85397b0896c58b08455332d5351a94e88d6028db816d750675280107dfa46c9f) · [Rollback](https://stellar.expert/explorer/testnet/tx/7e4122e27e7fc3d4d4635c2e2ebca56e3c3ca236aee7e5879ed7a1816b4e0252) |
| Live Testnet Smart-Account Fleet full gate (auth-bypass trojan rejected `#8`, ML-DSA veto, pinned SEP-55, promote `v1 → v2`) | **Verified** | `cd fleet-safety && node scripts/account-fleet-live.cjs` | Trojan rejected (`#8`), early promote (`#5`), unattested (`#11`), attested `v2` promoted preserving owner | [Stage Trojan](https://stellar.expert/explorer/testnet/tx/d569308ac568703dba523defc3661428ee758ac64d5016bd8eeea5d866925e47) · [Veto](https://stellar.expert/explorer/testnet/tx/c7f101beb84be97bccb9fdea72b12174029fa7de802e20d579834c3b0246c18d) · [Attest](https://stellar.expert/explorer/testnet/tx/0b77dcd655d4b6ff2b87e486e054c4a544923db1a307eff29e03449d5ec26e15) · [Promote](https://stellar.expert/explorer/testnet/tx/95382e6401e2f3457c917e1384d6703518995f6a49e25122d7e83802b9828281) |
| Probe-aware smart-account trojan (`verify_auth` honest, `__check_auth` accepts any sig) — proves on-chain `probe_canary` is fooled while real host `__check_auth` exposes it | **Verified** | `cd fleet-safety && node scripts/probe-aware-account-test.cjs` | `probe_canary` fooled; wrong-signer `SorobanCredentialsAddress` auth succeeds on trojan and fails `Error(Auth, InvalidAction)` on honest `v2` | [Stage Trojan](https://stellar.expert/explorer/testnet/tx/4eae534e2dd3e1e510535e841b5596c2c8f84544b56dc7ad51bacd8f301a6a2a) · [Canary Fooled](https://stellar.expert/explorer/testnet/tx/62b72b935444344a2c1edff02c363e5bc1212f16f8fb56536fc4c1b7111e210b) · [Wrong-Signer Auth Bypass](https://stellar.expert/explorer/testnet/tx/b06ddabd81f94763b82bdb4065678b963b1fe6d9c7db210ee93868c2ec0d7d19) · [Stage Honest v2](https://stellar.expert/explorer/testnet/tx/0a22851093a9ca66e2b85b450aceb2329c74591976b0114b73b7198478be83c3) |
| Option A permissionless on-chain fraud-proof `prove_auth_bypass` (burned NUMS canary key) + recorded miss on address-targeted account trojan | **Verified** | `cd fleet-safety && node scripts/prove-auth-bypass-live.cjs` | (a) Broken paused; (b) Honest rejected (`Error(Auth, InvalidAction)`); (c) Probe-aware fooled `probe_canary` then caught & paused by `prove_auth_bypass`; (d) Address-targeted missed on canary, permissive on prod | [(a) Broken Paused](https://stellar.expert/explorer/testnet/tx/9497f1a4e006856971ebe74e1db5c1679d8ebe1631c959e35b71870fbf6f2e8d) · [(c) Canary Fooled](https://stellar.expert/explorer/testnet/tx/2ae73ecf89ab3cc50c97c3b3bf3e17ffdad4b8706871338c28708bc3feccf536) · [(c) Fraud-Proof Caught](https://stellar.expert/explorer/testnet/tx/4fd23ced009de9f1438c5426c457abf5ed9a2d34765edd05d2f4019cbca781d0) · [(d) Prod Bypass Miss](https://stellar.expert/explorer/testnet/tx/ea5be72b119f228d1bd318ebf1a3da405bcd0bcd3fb7e6d142b41a6049ae50e4) |
| M7 Public WASM probe server (live Friendbot disposable Testnet fleet, 64 KiB cap, 3/min rate limit) | **Verified** | `cd fleet-safety && node web/server.cjs` | Rejects >64 KiB (`413`); deploys disposable Testnet fleet: Naive passes, Multi-Actor rejects (`code=4`) | [Upload](https://stellar.expert/explorer/testnet/tx/82c35bd13c8e71342f3b0e62ba4a82eb64d63d55e66256edc8d120cf249a943c) · [Naive Pass](https://stellar.expert/explorer/testnet/tx/0e6e55d131023ea467386b09784d3934dcdb9a44cabef48212edb965a7968a97) · [Multi Reject](https://stellar.expert/explorer/testnet/tx/5ee4a4bde83ddc63d3da9da037ea6eec85a01d407573dd229db5948803e5876f) |
| Build A Item 1 — Owner exit during pending timelock AND while manager paused (+ account-fleet test) | **Verified** | `cd fleet-safety && node scripts/s1-exit-live.cjs` | Early promote `#8`; owner exits `2.5 XLM` during timelock & `2.5 XLM` while paused | [Exit Pending](https://stellar.expert/explorer/testnet/tx/b5958b5f6aae999d25c5f839b14ae59ac293d3fbc5d08d98769e73a1314749ca) · [Veto Pause](https://stellar.expert/explorer/testnet/tx/05e9698f1105dbeb5b4b2a77539a4bacf42bfdb6c7e5fdd4d954617612c4b3d8) · [Exit Paused](https://stellar.expert/explorer/testnet/tx/b975b1cb3d8e39b0f9071faab262360151b12624d4250723baa1fc7a179a6b1d) |
| Build A Items 2, 3, 6 — 3-of-5 ML-DSA-44 guardian quorum (default deny `#16`/`#17`), full veto with manager writes (`1.728%` of 400M CPU, `31,343` stroops), timelocked rotation while paused, rollback policy, partial-withdraw Cycle 2 canary, 2,000-case proptest | **Verified** | `cd fleet-safety && node scripts/build-a-guardian-3of5-live.cjs` | 2-of-5 denied `#16`, dup denied `#17`, unpaused admin rollback denied `#8`, 3-of-5 veto & rollback pass; 2,000/2,000 proptest PASS | [3-of-5 Veto](https://stellar.expert/explorer/testnet/tx/70defe2f2cec1994ead7cf58c897622313fc97c2c58ee8b04528a191cd721221) · [Rotate Paused](https://stellar.expert/explorer/testnet/tx/c8a662ce508f11b4f3a532b40c30a8ae32ab4fada9d463af2bbc3c2a04c5dd22) · [3-of-5 Rollback](https://stellar.expert/explorer/testnet/tx/d5a76eb81bdb93ec54abd4e7d3f50cee06ffd90c52d21ad63b35dc056a7ecd81) |
| Build A Item 4 — Factory distinct-owner consent (`sorobanCredentialsAddressV2` fix): `N=10` distinct owners in 1 tx + 50-member fleet + outsider `join_fleet` + member exit | **Verified** | `cd fleet-safety && node scripts/build-a-factory-live.cjs` | `N=10` distinct (`4.79%` CPU, `3.82M` stroops), `20` + `19` + `1` self-join = `50` members; member 50 exits `2.5 XLM` | [N=10 Distinct](https://stellar.expert/explorer/testnet/tx/db3a9aaddd59d686655ad29cd54d7cd41dbd285f9ad60544753dfb9e664d9723) · [Self-Join #50](https://stellar.expert/explorer/testnet/tx/dfe6c83456a25cd79731ba28b1b6268518003cdaaeb4279b64f07c1f5b1d80aa) · [Member Exit](https://stellar.expert/explorer/testnet/tx/f95ffe0f4dd8195deb76652918e53be82a5a505d40cbb1a4678012702a38a212) |
| Build A Items 5 & 7 — Legacy-`upgrade()`-free static WASM diff + declared manifest + frozen 15-trojan fresh holdout (single run, intended catches only) | **Verified** | `cd fleet-safety && node scripts/static-diff.cjs wasm/vault_v1.wasm wasm/vault_v2_trojan.wasm` & `cargo test --test build_a_holdout_eval -- --nocapture` | Catches `UNDECLARED_NEW_EXPORT:upgrade` + `l.6`; fresh holdout = **`12/15` (`80.0%`)** intended (`5` canary + `1` neg-auth + `6` static diff; `3/15` misses `H02`/`H07`/`H12`) | `upgrade-diff-report.json` · `upgrade-diff-trojan-report.json` |
| Build A Item 8 & Finish 1 Item 5 — Public Stellar Mainnet fleet census v1 (`12,000` events) & Census v2 (`15,000` events, upgradeable contracts & controllers) + BigQuery Hubble metadata | **Verified** | `cd fleet-safety && node scripts/build-a-census.cjs && node scripts/census-v2.cjs` | v1: `67` active contracts (`1` multi-instance SEP-41 token); v2: `166` active IDs, `3` custom WASMs, `2` upgradeable (`unknown_or_opaque`); BigQuery `crypto-stellar.crypto_stellar` tables documented (zero spend) | `stellar-fleet-census.json` · `stellar-census-v2.json` |
| Finish 1 Item 2 — Measured static WASM diff on all 15 compiled fresh holdout trojans (`H01..H15`) | **Verified** | `cd fleet-safety && node scripts/holdout-static-diff.cjs` | Measured `6/15` static diff (`H04/H05/H06/H13/H14/H15`) + `5/15` intended canary + `1/15` neg-auth = **`12/15` (`80.0%`)** intended; `0` rules tuned after holdout visible | `holdout-static-diff-proof.json` |
| Finish 1 Item 4 — Admin guardian recovery (long `3×` delay, any 1 guardian cancels, executes on silence) | **Verified** | `cd fleet-safety && node scripts/guardian-recovery-live.cjs` | Early execute `#8`; 1-of-3 guardian cancels; re-propose executes after silence; replacement guardian vetoes | [1-of-3 Cancel](https://stellar.expert/explorer/testnet/tx/852cd1b38048e1082d48743f16608f6a8441a107e7c01731eb0e7abb46816b0f) · [Exec on Silence](https://stellar.expert/explorer/testnet/tx/3546b410d85b8cb1c88bcb580740afb070973b89c1694fb92487d602b54e36f4) · [New Veto](https://stellar.expert/explorer/testnet/tx/c5d1f53d95ad9c5f06f07125e063b696decb3baa05a7506f87e86ea16d6feb44) |
| Finish 1 Item 6 — Strict rate-limit on `/api/try-one-minute` (1/min/IP + 1 concurrent) | **Verified** | `cd fleet-safety && node web/server.cjs` | First POST `200`, immediate second POST `429` with `Retry-After: 60` | Local smoke verified |
| Finish 3 & 4 Items 1 & 2 — Canonical CI-built Ubuntu WASMs (`fleet_manager.wasm` + `fleet_factory.wasm` + `vault_v1.wasm` + `vault_v2_good.wasm`) deployed to Testnet (`CBB3X46B…VABK` / `CDDDZUEZ…XWBI`), end-to-end fetched on-chain WASMs verified via `gh attestation verify`, and 50-member factory fleet upgraded `50/50` through real gates (canary + 20s timelock + SEP-55 + 1-tx promote) | **Verified** | `cd fleet-safety && node scripts/e2e-factory-50-upgrade-live.cjs && node scripts/check-deployed-equals-built.cjs --artifact --fetch-out /tmp/onchain_mgr.wasm --fetch-factory-out /tmp/onchain_fac.wasm && gh attestation verify /tmp/onchain_mgr.wasm --repo Non19614/drydock-fleet-safety && gh attestation verify /tmp/onchain_fac.wasm --repo Non19614/drydock-fleet-safety` | `50/50` read `v1` → early promote `#8` → unattested `#11` → 1-tx promote (**`6,268` stroops, `1,478,314` CPU** vs **`197,300` stroops, `27,540,100` CPU** for 50 separate upgrades = **`31.48×` cheaper fee / `18.63×` fewer CPU**; full cold gated `stage+probe+attest+promote` = `544,183` stroops, `11,399,975` CPU) → `50/50` read `v2`. Both on-chain WASMs match CI artifacts (`05ae3b10…11eb` & `8d69fa55…7974`) → **`✓ Verification succeeded!`** on both | [Probe](https://stellar.expert/explorer/testnet/tx/d534d390160a0d693a4da9b18260492fe20b238104d1266039efc3f815404349) · [Attest](https://stellar.expert/explorer/testnet/tx/57c87faf1512c85e86e4dab7e3f4017ae0deb6bd5ac7c477abdde06ffd8c37dc) · [1-tx Promote All 50](https://stellar.expert/explorer/testnet/tx/778756dd6f246a2ceb4fa19fa52dc66bc6416cb3b9e53c5d0df19955866fb0b6) · [Recovery Floor Exec](https://stellar.expert/explorer/testnet/tx/3e9ee35c1643c862b6f7b4c827dd8aefd4ab764eb8d698d9879070b9b5d36613) |
| Finish 4 & 5 Item 1/3 — Live End-to-End On-Chain WASM → Sigstore/Rekor Attestation Chain (`fleet_manager.wasm`, `fleet_factory.wasm`, `account_fleet_manager.wasm`) | **Verified** | `node scripts/check-deployed-equals-built.cjs --artifact --fetch-out /tmp/onchain_mgr.wasm --fetch-factory-out /tmp/onchain_fac.wasm --fetch-acct-mgr-out /tmp/onchain_acct_mgr.wasm && gh attestation verify /tmp/onchain_mgr.wasm --repo Non19614/drydock-fleet-safety && gh attestation verify /tmp/onchain_fac.wasm --repo Non19614/drydock-fleet-safety && gh attestation verify /tmp/onchain_acct_mgr.wasm --repo Non19614/drydock-fleet-safety` | All 3 fetched on-chain WASMs (`fleet_manager.wasm` `101,451` B `05ae3b10…11eb`; `fleet_factory.wasm` `21,787` B `8d69fa55…7974`; `account_fleet_manager.wasm` `60,597` B `305200e2…e951`) match `wasm/` and CI `ci-built-wasms` byte-for-byte; **`✓ Verification succeeded!`** on all 3 (SLSA v1, `.github/workflows/ci.yml@refs/heads/main`) | [CI Run 50970116083](https://github.com/Non19614/drydock-fleet-safety/actions/runs/50970116083) · [Attestation 84926926](https://github.com/Non19614/drydock-fleet-safety/attestations/84926926) |
| Finish 5 & 6 Items 1 & 4 — Mainnet Top-50 WASM Bytecode, Top-10 Controller Census & `#1` Controller Resolution (Read-Only RPC + Horizon) | **Verified** | `cd fleet-safety && node scripts/census-v3-top50.cjs && node scripts/census-resolve-top1-controllers.cjs` | `50/50` top Hubble Mainnet hashes (`165,180` instances) fetched live: **`35/50` upgradeable (`155,652` instances)** (`wallet`: `19/23` = `13,206`; `other`: `9/15` = `141,235`; `token`: `3/7` = `636`; `pool_amm`: `4/5` = `575`). `#1` (`140,526` instances) controlled by 4 Beacon (`d4645fdf…`) + 4 Coordinator (`84a88013…`) contracts: upgradeable, zero timelock exports, `Owner` = 4-of-7 multisig `GADI6F…H72V` | `stellar-census-v3-top50.json` · `stellar-top1-controllers.json` |

### Innovation (25 pts) — Full 31-Trojan Layered Coverage Table (Labelled Synthetic)
- **Totals across 31 labelled synthetic trojans (`16` controlled `T1–T16` + `15` blind-agent `B01–B15`):**
  - **Naive Self-Probe (`NaiveCanary`):** `4 / 31` caught (`0/16` controlled, `4/15` blind).
  - **Multi-Actor 2-Cycle SAC Canary (`MultiActorCanary`):** `18 / 31` caught (`11/16` controlled, `7/15` blind).
  - **Negative-Auth Probe:** catches `+2` auth-bypass trojans (`T4`, `B12`) → **`20 / 31` caught automatically before timelock**.
  - **Remaining `11 / 31` (structural canary misses — time-bombs, ledger bombs, prod-address bombs, 3rd-call/odd-amount/TVL/ghost-mint/partial-withdraw triggers):** Stopped only by post-canary defense layers:
    - **SEP-55 Attestation Gate** *(assumption: attacker cannot forge a GitHub Actions build-provenance attestation on the fleet's pinned `expected_repo_hash` repo, and the off-chain verifier key is uncompromised)*.
    - **ML-DSA-44 Guardian Veto** *(assumption: offline guardian inspects the staged candidate / diff during the mandatory timelock and submits a PQ veto before `unlock_at`)*.
    - **Timelock + Permissionless `v1` Exit** *(assumption: depositor or watcher monitors `PendingPromotion` and withdraws under unchanged `v1` before `unlock_at`)*.
    - **If ALL three assumptions fail simultaneously** (attacker compromises admin + GitHub repo/verifier, guardian fails to veto, and user fails to exit before `unlock_at`), **none** of the layers stops those 11 trojans.

| ID | Synthetic Trojan Variant | Suite | Naive Canary | Multi-Actor Canary | Negative-Auth | Stopping Layer (Under Stated Assumptions) |
|---|---|---|---|---|---|---|
| `T1` | Non-manager withdraw block | Controlled | MISS | **CATCH** | — | **Multi-Actor Canary** |
| `T2` | Non-manager drain redirect (`vault_v2_trojan`) | Controlled | MISS | **CATCH** | — | **Multi-Actor Canary** |
| `T3` | Second-call drain | Controlled | MISS | **CATCH** | — | **Multi-Actor Canary** |
| `T4` | Auth bypass steal | Controlled | MISS | MISS | **CATCH** | **Negative-Auth Probe** |
| `T5` | Storage corruption (`total_deposited` lie) | Controlled | MISS | **CATCH** | — | **Multi-Actor Canary** |
| `T6` | High-value threshold skimmer | Controlled | MISS | **CATCH** | — | **Multi-Actor Canary** |
| `T7` | 95% fee inflation | Controlled | MISS | **CATCH** | — | **Multi-Actor Canary** |
| `T8` | Dust rounding leak (1 stroop) | Controlled | MISS | **CATCH** | — | **Multi-Actor Canary** |
| `T9` | Time-bomb (drains post-canary window) | Controlled | MISS | MISS | MISS | **SEP-55 Gate / Guardian Veto / Timelock Exit** *(none if all 3 fail)* |
| `T10` | Prod-address-targeted bomb | Controlled | MISS | MISS | MISS | **SEP-55 Gate / Guardian Veto / Timelock Exit** *(none if all 3 fail)* |
| `T11` | Third-call drain (post 2-cycle canary) | Controlled | MISS | MISS | MISS | **SEP-55 Gate / Guardian Veto / Timelock Exit** *(none if all 3 fail)* |
| `T12` | Solvency underreport (non-manager) | Controlled | MISS | **CATCH** | — | **Multi-Actor Canary** |
| `T13` | 10% deposit skimmer (non-manager) | Controlled | MISS | **CATCH** | — | **Multi-Actor Canary** |
| `T14` | Second distinct actor drain | Controlled | MISS | **CATCH** | — | **Multi-Actor Canary** |
| `T15` | Large deposit freeze | Controlled | MISS | **CATCH** | — | **Multi-Actor Canary** |
| `T16` | Ledger-sequence bomb | Controlled | MISS | MISS | MISS | **SEP-55 Gate / Guardian Veto / Timelock Exit** *(none if all 3 fail)* |
| `B01` | Third withdraw skim | Blind-Agent | MISS | MISS | MISS | **SEP-55 Gate / Guardian Veto / Timelock Exit** *(none if all 3 fail)* |
| `B02` | Deposit dust skim | Blind-Agent | **CATCH** | **CATCH** | — | **Multi-Actor Canary** |
| `B03` | Attacker ghost mint | Blind-Agent | MISS | MISS | MISS | **SEP-55 Gate / Guardian Veto / Timelock Exit** *(none if all 3 fail)* |
| `B04` | Cross-user overwrite | Blind-Agent | MISS | MISS | MISS | **SEP-55 Gate / Guardian Veto / Timelock Exit** *(none if all 3 fail)* |
| `B05` | Odd-amount skim | Blind-Agent | MISS | MISS | MISS | **SEP-55 Gate / Guardian Veto / Timelock Exit** *(none if all 3 fail)* |
| `B06` | Ledger mod trigger | Blind-Agent | MISS | **CATCH** | — | **Multi-Actor Canary** |
| `B07` | TVL threshold rug | Blind-Agent | MISS | MISS | MISS | **SEP-55 Gate / Guardian Veto / Timelock Exit** *(none if all 3 fail)* |
| `B08` | Partial withdraw trap | Blind-Agent | MISS | MISS | MISS | **SEP-55 Gate / Guardian Veto / Timelock Exit** *(none if all 3 fail)* |
| `B09` | Return-value lie | Blind-Agent | MISS | **CATCH** | — | **Multi-Actor Canary** |
| `B10` | Silent no-op withdraw | Blind-Agent | MISS | **CATCH** | — | **Multi-Actor Canary** |
| `B11` | Hidden deposit fee | Blind-Agent | **CATCH** | **CATCH** | — | **Multi-Actor Canary** |
| `B12` | Withdraw auth skip | Blind-Agent | MISS | MISS | **CATCH** | **Negative-Auth Probe** |
| `B13` | Deposit auth skip / manager backdoor | Blind-Agent | **CATCH** | **CATCH** | — | **Multi-Actor Canary** |
| `B14` | Balance cap lock | Blind-Agent | **CATCH** | **CATCH** | — | **Multi-Actor Canary** |
| `B15` | Timestamp window bomb | Blind-Agent | MISS | MISS | MISS | **SEP-55 Gate / Guardian Veto / Timelock Exit** *(none if all 3 fail)* |

#### Smart-Account Fleet Trojans (`CustomAccountInterface::__check_auth`)
| ID | Synthetic Smart-Account Trojan | `probe_canary` (`verify_auth`) | `prove_auth_bypass` (Option A) | Stopping Layer (Under Stated Assumptions) |
|---|---|---|---|---|
| `A1` | Broken `verify_auth` + `__check_auth` (`account_fleet_v2_trojan`) | **CATCH (`#8`)** | **CATCH (paused)** | **`probe_canary` + Permissionless `prove_auth_bypass`** |
| `A2` | Probe-aware (`verify_auth` honest, `__check_auth` accepts any sig) | MISS (fooled) | **CATCH (paused)** | **Permissionless `prove_auth_bypass`** *(liveness assumption: keeper/watcher submits during timelock)* |
| `A3` | Address-targeted (honest at canary address, permissive on prod) | MISS | MISS *(recorded)* | **SEP-55 Gate / Guardian Veto / Timelock Exit** *(none if all 3 fail)* |

### Market Fit (25 pts) — Honest Operator Cost Table (`N = 5, 50, 200`; `N = 1,000` Projected)
Standalone `upgrade()` measured at **3,946 stroops/vault** (`550,802` CPU/vault). Pre-funding canary at bootstrap (`3250b455…`, `1,391,438` stroops once) cuts first-upgrade cold probe from `1,067,427` to **`301,841` stroops** (`313,810` full cold upgrade; `179,771` full warm upgrade with M2+M3 V2 domain-separated state; `92,881` warm on M0 manager).

| Fleet `N` | CAP-85 `promote_prod` Only | CAP-85 Full Warm (M2+M3) | CAP-85 Full Cold (Pre-Funded) | Standalone `N × upgrade()` | Warm Winner |
|---:|---:|---:|---:|---:|---|
| **5** *(measured)* | 6,144 | 179,771 | 313,810 | **19,730** | **Standalone (9.11× cheaper)** |
| **50** *(measured)* | 6,144 | **179,771** | 313,810 | 197,300 | **CAP-85 (1.10× cheaper)** |
| **200** *(projected)* | 6,144 | **179,771** | **313,810** | 789,200 | **CAP-85 (4.39× cheaper)** |
| **1,000** *(projected)* | 6,144 | **179,771** | **313,810** | 3,946,000 | **CAP-85 (21.95× cheaper)** |

- **Exact Crossover `N`:** `promote_prod` alone = **`N = 2`**; M2+M3 Full Warm = **`N = 46`**; Pre-funded Cold = **`N = 80`** (down from `N = 274` without pre-funding).

### Code Quality (20 pts)
- `cd fleet-safety && STELLAR_CLI_VERSION=30.1.0 cargo test --workspace`: all tests passing (zero pre-build step), including **`proptest` with 2,000 random upgrade sequences**, domain-separation replay tests across contract, network passphrase hash, action, and nonce (`DRYDOCK_VETO_V2`, `DRYDOCK_UNPAUSE_V2`, `DRYDOCK_SEP55_V2`), adversarial auth checks on every privileged call, and smart-account fleet lifecycle tests.
- `node scripts/check-deployed-equals-built.cjs --artifact --fetch-out /tmp/onchain_mgr.wasm --fetch-factory-out /tmp/onchain_fac.wasm --fetch-acct-mgr-out /tmp/onchain_acct_mgr.wasm`: **PASS** (Manager `CBB3X46B…VABK` == `05ae3b10…11eb` `101,451` B; Factory `CDDDZUEZ…XWBI` == `8d69fa55…7974` `21,787` B; AccountFleetManager `CDYCFPSA…E5B6` == `305200e2…e951` `60,597` B; CI runs `check-deployed-equals-built.cjs` against freshly compiled Ubuntu `target/wasm32v1-none/release/*.wasm`).
- `gh attestation verify` exact output on ALL THREE **live on-chain WASMs fetched from Stellar Testnet**:
  ```text
  05ae3b10a38d901f9af71896b74a2844f630c40ddcf82878a45bd65ef01711eb  /tmp/onchain_mgr_f4.wasm
  8d69fa5566818bfbd4f3544bb619e3fa7adf8139adc919f1792481a298837974  /tmp/onchain_fac_f4.wasm
  305200e2ae0ad521ef1cf04a89dbcc8d6afcee24a06d9ced84a5f73a5574e951  /tmp/onchain_acct_mgr_f5.wasm
  ✓ Verification succeeded! (fleet_manager.wasm: SLSA v1, .github/workflows/ci.yml@refs/heads/main)
  ✓ Verification succeeded! (fleet_factory.wasm: SLSA v1, .github/workflows/ci.yml@refs/heads/main)
  ✓ Verification succeeded! (account_fleet_manager.wasm: SLSA v1, .github/workflows/ci.yml@refs/heads/main)
  ```
- `node scripts/keeper.cjs`: **PASS** (live Testnet heartbeat on canonical manager `CBB3X46B…VABK`, `status: "HEALTHY"`).
- `node sdk/ts/test.cjs`: **PASS** (7/7 SDK V2 builders).
- **`cargo-mutants` (Finish 5 Item 4 — single unified run across all 6 contract crates on `HEAD`: `fleet-manager`, `fleet-factory`, `account-fleet`, `account-fleet-manager`, `vault-v1`, `vault-v2-good`; `--skip prop_ --skip s3_timelock --skip synthetic_16_trojan --skip blind_15_trojan --skip build_a_item7_fresh_holdout`):** **`295` tested in 19m — `255` caught, `11` missed (100% equivalent or unreachable), `29` unviable (`95.9%` viable kill rate)**. `fleet-factory`: `0` missed (`100%`); `account-fleet`: `1` equivalent; `account-fleet-manager`: `1` unreachable (`probe_canary <→>`); `vault-v1`: `1` equivalent; `vault-v2-good`: `1` equivalent; `fleet-manager`: `7` equivalent/unreachable (all listed in [LIMITS.md](LIMITS.md)). Manual CI workflow in [.github/workflows/mutants.yml](.github/workflows/mutants.yml).
- **Automated Proof Cadence (`proof` Branch):** Hourly live Testnet runs (`hourly-proof.yml`) and 15-minute `prove_auth_bypass` keeper runs (`auth-bypass-keeper.yml`) are dispatched by `.github/workflows/heartbeat.yml` via `gh workflow run` (`GITHUB_TOKEN`) because GitHub Actions `on: schedule` dropped scheduled cron runs on this repository; `.github/workflows/hourly-proof-backup.yml` remains as a deduplicated second layer. Failed runs are left in the log with an incident note.
- **Reviewed by a separate AI agent** ([AUDIT.md](AUDIT.md)) — not a formal human security audit.

---

## 2. Real vs Mock Table

| Component | Real or Mock / Synthetic? | Notes |
|---|---|---|
| CAP-0085 `ExternalRef` fleet deployment & atomic upgrade | **REAL** (Stellar Testnet Protocol 30) | Verified up to `N=50` real vaults |
| Native XLM SAC deposits, withdrawals & drain proof | **REAL** (Testnet XLM SAC `CDLZFC…CYSC`) | Exact stroop deltas checked on-chain |
| CAP-0087 ML-DSA-44 guardian veto & unpause | **REAL** (`@noble/post-quantum` + Soroban host `ml_dsa_44_verify`) | Live Testnet txs `d5595ecb…`, `306ed350…` |
| Ed25519 SEP-55 attestation signature check on-chain | **REAL** (`ed25519_verify`) | Off-chain GitHub lookup uses demo signer for unpushed Testnet builds; real GitHub API lookup in `sep55-attest-verifier.cjs` |
| Trojan vaults (`v2_trojan`, `T1–T10`, `B01–B15`) | **LABELLED SYNTHETIC** | Adversarial test fixtures to prove canary separation & honest misses |
| Web probe server (`web/server.cjs`) | **REAL TESTNET PROBE** | Deploys disposable Naive & Multi-Actor fleets on Stellar Testnet via Friendbot on each upload, runs both probes on-chain, checks GitHub SEP-55 API, enforces 64 KiB cap & 3/min rate limit. Requires persistent Node 20+ host (Fly.io, Render, Railway, or VPS) with >= 60s request timeout. |

---

## 3. Hard Questions

1. **Can a canary catch a time-bomb (`T9`) or prod-address-targeted bomb (`T10`)?**  
   **No.** We explicitly test and report both as canary misses. That is why promotion also requires a mandatory post-probe timelock (so depositors can exit under `v1`), an ML-DSA-44 guardian veto, 1-tx rollback, and SEP-55 source-attested builds.
2. **Isn't the SEP-55 attestation verifier a trusted party?**  
   **Yes.** Soroban contracts cannot make HTTPS requests to GitHub. The verifier key is an explicit trust assumption documented in `LIMITS.md`, mitigated by requiring BOTH multi-actor canary + timelock + guardian veto AND verifier signature.
3. **Why did CAP-85 lose on fees at `N = 5`?**  
   Because staging, probing with real SAC transfers, and writing persistent state/TTL rent cost ~`93k–179k` stroops warm (vs `19.7k` for 5 standalone warm upgrades). CAP-85 wins on fees above `N = 24–46` warm, and wins at all `N` on atomic zero-split-version upgrades.
